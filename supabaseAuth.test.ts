import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createSupabaseAccessTokenVerifier } from './supabaseAuth';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function runSupabaseAuthTests(): Promise<void> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  const getKey = createLocalJWKSet({
    keys: [{ ...jwk, kid: 'test-key', alg: 'RS256', use: 'sig' }],
  });
  const verify = createSupabaseAccessTokenVerifier({
    supabaseUrl: 'https://project.supabase.co',
    nodeEnvironment: 'test',
    getKey,
  });
  const issuer = 'https://project.supabase.co/auth/v1';
  const token = (
    claims: Record<string, unknown> = {},
    subject: string | null = 'auth-user-42',
  ) => {
    const jwt = new SignJWT({ role: 'authenticated', ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(issuer)
      .setAudience('authenticated')
      .setIssuedAt()
      .setExpirationTime('5m');
    if (subject !== null) jwt.setSubject(subject);
    return jwt.sign(privateKey);
  };

  assert(await verify(await token()) === 'auth-user-42', 'Valid Supabase identity must be derived from signed subject.');
  assert(await verify(await token({ role: 'service_role' })) === null, 'Service-role tokens must not authenticate app users.');
  assert(await verify(await token({}, '')) === null, 'Tokens without a usable subject must fail closed.');
  assert(await verify(`${await token()}x`) === null, 'Invalid signatures must fail closed.');

  let insecureUrlRejected = false;
  try {
    createSupabaseAccessTokenVerifier({
      supabaseUrl: 'http://project.example',
      nodeEnvironment: 'production',
    });
  } catch {
    insecureUrlRejected = true;
  }
  assert(insecureUrlRejected, 'Production JWT issuer configuration must require HTTPS.');
  process.stdout.write('Supabase authentication boundary tests: PASS\n');
}

void runSupabaseAuthTests().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
