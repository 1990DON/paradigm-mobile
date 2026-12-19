import {
  readMigrationDatabaseUrl,
  readProductionConfig,
} from './productionConfig';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function expectFailure(work: () => unknown, message: string): void {
  let failed = false;
  try {
    work();
  } catch {
    failed = true;
  }
  assert(failed, message);
}

const validEnvironment = {
  DATABASE_URL: 'postgresql://paradigm_runtime@db.example.test:5432/paradigm',
  NODE_ADMIN_DATABASE_URL: 'postgresql://paradigm_node_admin@db.example.test:5432/paradigm',
  MIGRATION_DATABASE_URL: 'postgresql://paradigm_migrator@db.example.test:5432/paradigm',
  SUPABASE_URL: 'https://project.supabase.co',
  PARADIGM_ADMIN_TOKEN: 'a'.repeat(32),
  PORT: '10000',
};

const config = readProductionConfig(validEnvironment);
assert(config.port === 10000, 'Render port must be validated and retained.');
assert(config.databaseUrl === validEnvironment.DATABASE_URL, 'Production database URL must be configured explicitly.');
assert(
  config.nodeAdminDatabaseUrl === validEnvironment.NODE_ADMIN_DATABASE_URL,
  'Node registry administration must use a separate database role.',
);
assert(
  readMigrationDatabaseUrl(validEnvironment) === validEnvironment.MIGRATION_DATABASE_URL,
  'Migrations must use a separate database role.',
);
expectFailure(
  () => readProductionConfig({ ...validEnvironment, DATABASE_URL: '' }),
  'Production configuration must not fall back to a local database.',
);
expectFailure(
  () => readProductionConfig({
    ...validEnvironment,
    NODE_ADMIN_DATABASE_URL: validEnvironment.DATABASE_URL,
  }),
  'Node registry administration must not reuse the runtime role.',
);
expectFailure(
  () => readMigrationDatabaseUrl({
    ...validEnvironment,
    MIGRATION_DATABASE_URL: validEnvironment.DATABASE_URL,
  }),
  'Migrations must not reuse the runtime role.',
);
expectFailure(
  () => readMigrationDatabaseUrl({
    ...validEnvironment,
    MIGRATION_DATABASE_URL: validEnvironment.NODE_ADMIN_DATABASE_URL,
  }),
  'Migrations must not reuse the node administration role.',
);
expectFailure(
  () => readMigrationDatabaseUrl({
    ...validEnvironment,
    MIGRATION_DATABASE_URL: 'postgresql://paradigm_migrator@db.example.test/paradigm?sslmode=disable',
  }),
  'Migration connections must preserve strict database TLS.',
);
expectFailure(
  () => readProductionConfig({ ...validEnvironment, DATABASE_URL: 'sqlite:.data/dev.sqlite' }),
  'Production must reject non-PostgreSQL storage.',
);
expectFailure(
  () => readProductionConfig({
    ...validEnvironment,
    DATABASE_URL: 'postgresql://db.example.test/paradigm?sslmode=disable',
  }),
  'Production must reject URL parameters that override strict database TLS.',
);
expectFailure(
  () => readProductionConfig({
    ...validEnvironment,
    DATABASE_URL: 'postgresql://db.example.test/paradigm?sslmode=no-verify',
  }),
  'Production must reject URL parameters that disable certificate verification.',
);
expectFailure(
  () => readProductionConfig({ ...validEnvironment, PARADIGM_ADMIN_TOKEN: 'short' }),
  'Production administrator credential must meet the minimum length.',
);
process.stdout.write('Production configuration tests: PASS\n');
