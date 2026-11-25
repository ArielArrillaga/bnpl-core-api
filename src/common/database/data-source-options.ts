import { join } from 'node:path';
import type { DataSourceOptions } from 'typeorm';

export const MIGRATIONS_TABLE = 'typeorm_migrations';

// Compiled code loads dist/**/*.js; tests run straight from src/**/*.ts.
const ext = import.meta.filename.endsWith('.ts') ? 'ts' : 'js';
const srcRoot = join(import.meta.dirname, '..', '..');

/**
 * Shared by the Nest app and the TypeORM CLI (data-source.ts), so migrations
 * always run with exactly the settings the app uses.
 *
 * Schema changes only through migrations: `synchronize` is off everywhere, and
 * migrations are a release step, never run implicitly at boot.
 */
export function buildDataSourceOptions(databaseUrl: string): DataSourceOptions {
  return {
    type: 'postgres',
    url: databaseUrl,
    entities: [join(srcRoot, 'modules', '**', `*.entity.${ext}`)],
    migrations: [join(srcRoot, 'migrations', `*.${ext}`)],
    migrationsTableName: MIGRATIONS_TABLE,
    migrationsRun: false,
    synchronize: false,
  };
}
