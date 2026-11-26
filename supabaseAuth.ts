import {
  createRemoteJWKSet,
  errors,
  JWTVerifyGetKey,
  jwtVerify,
} from 'jose';
import { parseUserId, UserId } from './canonicalDomain';

const SUPABASE_TOKEN_ALGORITHMS = [
  'ES256',
  'ES384',
  'RS256',
  'RS384',
  'EdDSA',
] as const;

export type SupabaseAuthConfig = {
  supabaseUrl: string;
  nodeEnvironment: string;
  getKey?: JWTVerifyGetKey;
};

function issuerFromUrl(value: string, nodeEnvironment: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('SUPABASE_URL must be a valid URL.');
  }
  const isLocalDevelopment =
    nodeEnvironment !== 'production' &&
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (url.protocol !== 'https:' && !isLocalDevelopment) {
    throw new Error('SUPABASE_URL must use HTTPS outside local development.');
  }
  if (url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error('SUPABASE_URL must be an origin without credentials, path, query, or fragment.');
  }
  return `${url.origin}/auth/v1`;
}

function isInvalidTokenError(error: unknown): boolean {
  return error instanceof errors.JWTClaimValidationFailed ||
    error instanceof errors.JWTExpired ||
    error instanceof errors.JWTInvalid ||
    error instanceof errors.JWSInvalid ||
    error instanceof errors.JWSSignatureVerificationFailed ||
    error instanceof errors.JOSEAlgNotAllowed ||
    error instanceof errors.JWKSNoMatchingKey;
}

export function createSupabaseAccessTokenVerifier(config: SupabaseAuthConfig) {
  const issuer = issuerFromUrl(config.supabaseUrl, config.nodeEnvironment);
  const getKey = config.getKey ?? createRemoteJWKSet(
    new URL(`${issuer}/.well-known/jwks.json`),
  );

  return async (token: string): Promise<UserId | null> => {
    try {
      const { payload } = await jwtVerify(token, getKey, {
        issuer,
        audience: 'authenticated',
        requiredClaims: ['exp', 'iat', 'sub'],
        algorithms: [...SUPABASE_TOKEN_ALGORITHMS],
      });
      if (payload.role !== 'authenticated' || typeof payload.sub !== 'string') {
        return null;
      }
      return parseUserId(payload.sub);
    } catch (error) {
      if (isInvalidTokenError(error)) return null;
      throw error;
    }
  };
}
