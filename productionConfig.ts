export type ProductionConfig = {
  databaseUrl: string;
  supabaseUrl: string;
  adminToken: string;
  port: number;
};

export type ProductionEnvironment = Readonly<Record<string, string | undefined>>;

export function readDatabaseUrl(env: ProductionEnvironment = process.env): string {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error('DATABASE_URL is required in production.');
  let parsedDatabaseUrl: URL;
  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL must be a PostgreSQL connection URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(parsedDatabaseUrl.protocol)) {
    throw new Error('DATABASE_URL must use the PostgreSQL protocol.');
  }
  if (parsedDatabaseUrl.searchParams.get('sslmode') === 'disable') {
    throw new Error('Production PostgreSQL connections must use TLS.');
  }
  return databaseUrl;
}

export function readProductionConfig(
  env: ProductionEnvironment = process.env,
): ProductionConfig {
  const databaseUrl = readDatabaseUrl(env);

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
  return { databaseUrl, supabaseUrl, adminToken, port };
}
