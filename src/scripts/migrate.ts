import { DataSource } from 'typeorm';
import { buildDataSourceOptions } from '../common/database/data-source-options.js';
import { envSchema } from '../config/env.schema.js';

/**
 * The release step: applies pending migrations and exits (Spring: Flyway as
 * a separate job). Run once per deploy, before the new version takes traffic
 * (a Cloud Run Job or a Kubernetes Job), never by every replica at boot:
 * replicas racing to migrate, or serving while one migrates, is how outages
 * start (ADR 0003).
 *
 * Needs only DATABASE_URL. Each migration runs in its own transaction.
 */
const { DATABASE_URL } = envSchema
  .pick({ DATABASE_URL: true })
  .parse(process.env);

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level: 'info', msg, ...extra }));

const dataSource = new DataSource({
  ...buildDataSourceOptions(DATABASE_URL),
  // Migrations are plain SQL: no entity metadata needed.
  entities: [],
});

try {
  await dataSource.initialize();
  const applied = await dataSource.runMigrations({ transaction: 'each' });
  log(applied.length > 0 ? 'Migrations applied' : 'No migrations pending', {
    applied: applied.map((m) => m.name),
  });
} catch (error) {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'Migration failed',
      err: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
} finally {
  if (dataSource.isInitialized) await dataSource.destroy();
}
