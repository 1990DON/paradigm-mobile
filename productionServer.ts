import { createProductionBackend } from './backendApi';
import { readProductionConfig } from './productionConfig';

async function start(): Promise<void> {
  if (process.env.NODE_ENV !== 'production') {
    throw new Error('Production backend requires NODE_ENV=production.');
  }
  const config = readProductionConfig();
  const backend = await createProductionBackend(
    config.databaseUrl,
    config.nodeAdminDatabaseUrl,
    config.supabaseUrl,
  );
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    backend.server.close(async (error) => {
      try {
        await backend.persistence.close();
      } catch (closeError) {
        process.stderr.write(
          `PostgreSQL shutdown failed: ${closeError instanceof Error ? closeError.message : String(closeError)}\n`,
        );
        process.exitCode = 1;
      }
      if (error) {
        process.stderr.write(`HTTP shutdown failed: ${error.message}\n`);
        process.exitCode = 1;
      }
    });
  };
  backend.server.once('error', (error) => {
    process.stderr.write(`Production HTTP server failed: ${error.message}\n`);
    process.exitCode = 1;
    void Promise.resolve(backend.persistence.close()).catch((closeError: unknown) => {
      process.stderr.write(
        `PostgreSQL shutdown failed: ${closeError instanceof Error ? closeError.message : String(closeError)}\n`,
      );
    });
  });
  backend.server.listen(config.port, '0.0.0.0', () => {
    process.stdout.write(`Paradigm production API listening on port ${config.port}\n`);
  });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

void start().catch((error) => {
  process.stderr.write(
    `Production backend startup failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
