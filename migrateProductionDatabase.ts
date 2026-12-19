import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool, PoolClient } from 'pg';
import { readMigrationDatabaseUrl } from './productionConfig';
import { createSecurePostgresSslOptions } from './postgresTls';

async function migrate(): Promise<void> {
  const databaseUrl = readMigrationDatabaseUrl();
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: createSecurePostgresSslOptions(),
    max: 1,
  });
  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
    const migration = await readFile(
      resolve(process.cwd(), 'migrations/001_production.sql'),
      'utf8',
    );
    await client.query('BEGIN');
    await client.query(migration);
    await client.query('COMMIT');
    process.stdout.write('Production database schema migration 001 applied.\n');
  } catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'Database migration and rollback both failed.',
        );
      }
    }
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
}

void migrate().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
