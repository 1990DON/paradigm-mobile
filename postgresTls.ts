import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ConnectionOptions } from 'node:tls';
import type { PoolConfig } from 'pg';

const tlsQueryParameters = ['ssl', 'sslmode', 'sslrootcert', 'sslcert', 'sslkey'];

export function assertConnectionStringDoesNotOverrideTls(connectionString: string): void {
  const plainTlsOverride = /(?:^|[?&\s])(?:ssl|sslmode|sslrootcert|sslcert|sslkey)=/i
    .test(connectionString);
  if (plainTlsOverride) {
    throw new Error('DATABASE_URL must not include TLS query parameters; PostgreSQL TLS is configured by the service.');
  }
  if (!connectionString.includes('://')) return;
  const url = new URL(connectionString);
  if ([...url.searchParams.keys()].some((parameter) => tlsQueryParameters.includes(parameter.toLowerCase()))) {
    throw new Error('DATABASE_URL must not include TLS query parameters; PostgreSQL TLS is configured by the service.');
  }
}

export function createSecurePostgresSslOptions(
  existing?: PoolConfig['ssl'],
): ConnectionOptions {
  const existingOptions = typeof existing === 'object' && existing !== null ? existing : {};
  const ca = readFileSync(
    resolve(__dirname, 'certs/supabase-prod-ca-2021.crt'),
    'utf8',
  );
  return { ...existingOptions, ca, rejectUnauthorized: true };
}
