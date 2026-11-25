import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { DataSource } from 'typeorm';
import { configureApp } from '../../src/app.setup.js';
import { buildDataSourceOptions } from '../../src/common/database/data-source-options.js';

export const POSTGRES_IMAGE = 'postgres:17-alpine';

/** A throwaway PostgreSQL 17, same image as docker-compose. */
export function startPostgres(): Promise<StartedPostgreSqlContainer> {
  return new PostgreSqlContainer(POSTGRES_IMAGE).start();
}

/** Boots the real AppModule with the production HTTP setup against `databaseUrl`. */
export async function createTestApp(
  databaseUrl: string,
): Promise<NestExpressApplication> {
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'silent';
  process.env.DATABASE_URL = databaseUrl;

  // ConfigModule.forRoot() validates the environment when app.module is first
  // imported, so it must be imported only after the variables above are set.
  const { AppModule } = await import('../../src/app.module.js');
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bufferLogs: true,
  });
  configureApp(app);
  await app.init();
  return app;
}

/** Applies migrations the way the release step does: outside the app, via a DataSource. */
export async function runMigrations(databaseUrl: string): Promise<void> {
  const dataSource = new DataSource(buildDataSourceOptions(databaseUrl));
  await dataSource.initialize();
  try {
    await dataSource.runMigrations({ transaction: 'each' });
  } finally {
    await dataSource.destroy();
  }
}
