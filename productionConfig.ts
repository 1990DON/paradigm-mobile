import { assertConnectionStringDoesNotOverrideTls } from './postgresTls';

export type ProductionConfig = {
  databaseUrl: string;
  nodeAdminDatabaseUrl: string;
  supabaseUrl: string;
  adminToken: string;
  port: number;
};

export type ProductionEnvironment = Readonly<Record<string, string | undefined>>;

function readPostgresUrl(
  envName: string,
  env: ProductionEnvironment,
): string {
  const databaseUrl = env[envName]?.trim();
  if (!databaseUrl) throw new Error(`${envName} is required.`);
  let parsedDatabaseUrl: URL;
  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new Error(`${envName} must be a PostgreSQL connection URL.`);
  }
  if (!['postgres:', 'postgresql:'].includes(parsedDatabaseUrl.protocol)) {
    throw new Error(`${envName} must use the PostgreSQL protocol.`);
  }
  if (!parsedDatabaseUrl.username) {
    throw new Error(`${envName} must identify a dedicated PostgreSQL role.`);
  }
  assertConnectionStringDoesNotOverrideTls(databaseUrl);
  return databaseUrl;
}

function databaseRole(databaseUrl: string): string {
  return decodeURIComponent(new URL(databaseUrl).username);
}

export function readDatabaseUrl(env: ProductionEnvironment = process.env): string {
  return readPostgresUrl('DATABASE_URL', env);
}

export function readMigrationDatabaseUrl(
  env: ProductionEnvironment = process.env,
): string {
  const migrationUrl = readPostgresUrl('MIGRATION_DATABASE_URL', env);
  if (databaseRole(migrationUrl) === databaseRole(readDatabaseUrl(env))) {
    throw new Error('MIGRATION_DATABASE_URL must use a separate PostgreSQL role from DATABASE_URL.');
  }
  const nodeAdminUrl = readPostgresUrl('NODE_ADMIN_DATABASE_URL', env);
  if (databaseRole(migrationUrl) === databaseRole(nodeAdminUrl)) {
    throw new Error('MIGRATION_DATABASE_URL must use a separate PostgreSQL role from NODE_ADMIN_DATABASE_URL.');
  }
  return migrationUrl;
}

export function readProductionConfig(
  env: ProductionEnvironment = process.env,
): ProductionConfig {
  const databaseUrl = readDatabaseUrl(env);
  const nodeAdminDatabaseUrl = readPostgresUrl('NODE_ADMIN_DATABASE_URL', env);
  if (databaseRole(databaseUrl) === databaseRole(nodeAdminDatabaseUrl)) {
    throw new Error('NODE_ADMIN_DATABASE_URL must use a separate PostgreSQL role from DATABASE_URL.');
  }

  const supabaseUrl = env.SUPABASE_URL?.trim();
  if (!supabaseUrl) throw new Error('SUPABASE_URL is required in production.');
  const adminToken = env.PARADIGM_ADMIN_TOKEN?.trim();
  if (!adminToken || adminToken.length < 32) {
    throw new Error('PARADIGM_ADMIN_TOKEN must contain at least 32 characters.');
  }
  const port = Number(env.PORT ?? '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a valid TCP port.');
  }
  return { databaseUrl, nodeAdminDatabaseUrl, supabaseUrl, adminToken, port };
}
