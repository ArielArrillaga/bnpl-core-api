import { join } from 'node:path';
import pg from 'pg';
import type { DataSourceOptions } from 'typeorm';

export const MIGRATIONS_TABLE = 'typeorm_migrations';

// By default `pg` turns a DATE into a JS Date at *local* midnight, which shifts
// due dates by a day depending on the server's time zone. A calendar date is
// not an instant: keep it as the 'YYYY-MM-DD' string PostgreSQL sends.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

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
    entities: [
      join(srcRoot, 'modules', '**', `*.entity.${ext}`),
      join(srcRoot, 'common', '**', `*.entity.${ext}`),
    ],
    migrations: [join(srcRoot, 'migrations', `*.${ext}`)],
    migrationsTableName: MIGRATIONS_TABLE,
    migrationsRun: false,
    synchronize: false,
  };
}
