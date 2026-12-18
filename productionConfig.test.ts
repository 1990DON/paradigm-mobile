import { readProductionConfig } from './productionConfig';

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
  DATABASE_URL: 'postgresql://db.example.test:5432/paradigm',
  SUPABASE_URL: 'https://project.supabase.co',
  PARADIGM_ADMIN_TOKEN: 'a'.repeat(32),
  PORT: '10000',
};

const config = readProductionConfig(validEnvironment);
assert(config.port === 10000, 'Render port must be validated and retained.');
assert(config.databaseUrl === validEnvironment.DATABASE_URL, 'Production database URL must be configured explicitly.');
expectFailure(
  () => readProductionConfig({ ...validEnvironment, DATABASE_URL: '' }),
  'Production configuration must not fall back to a local database.',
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
