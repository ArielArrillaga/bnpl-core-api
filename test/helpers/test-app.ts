import { randomBytes } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { inject } from 'vitest';
import { configureApp } from '../../src/app.setup.js';
import { Clock } from '../../src/common/clock/clock.js';
import { buildDataSourceOptions } from '../../src/common/database/data-source-options.js';
import {
  OutcomePolicy,
  ScriptedOutcomePolicy,
} from '../../src/modules/payment-processor-sim/outcome-policy.js';

export interface TestAppOptions {
  /** Replaces the system clock, e.g. a FixedClock to control "today". */
  clock?: Clock;
  /**
   * Decides the simulated processor's outcomes. Defaults to approving every
   * charge, so no suite depends on the random failure rates.
   */
  processorOutcomes?: OutcomePolicy;
  /**
   * Real brokers (a Redpanda container) for the Kafka suite. Without them the
   * app keeps events in the outbox and tests publish to memory.
   */
  kafkaBrokers?: string;
}

/** A fresh, empty database in the shared container, isolated from other test files. */
export async function createTestDatabase(): Promise<string> {
  const adminUri = inject('postgresAdminUri');
  const name = `test_${randomBytes(6).toString('hex')}`;

  const client = new pg.Client({ connectionString: adminUri });
  await client.connect();
  try {
    await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }

  const url = new URL(adminUri);
  url.pathname = `/${name}`;
  return url.toString();
}

/** Applies migrations the way the release step does: outside the app, via a DataSource. */
export async function runMigrations(databaseUrl: string): Promise<void> {
  // No entities: migrations are plain SQL, and Node's native TypeScript loader
  // (used for files TypeORM imports itself) cannot parse entity decorators.
  const dataSource = new DataSource({
    ...buildDataSourceOptions(databaseUrl),
    entities: [],
  });
  await dataSource.initialize();
  try {
    await dataSource.runMigrations({ transaction: 'each' });
  } finally {
    await dataSource.destroy();
  }
}

/** Boots the real AppModule with the production HTTP setup against `databaseUrl`. */
export async function createTestApp(
  databaseUrl: string,
  options: TestAppOptions = {},
): Promise<NestExpressApplication> {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: databaseUrl,
    JWT_ACCESS_SECRET: randomBytes(32).toString('base64'),
    // Suites log in many times per minute: keep the limits out of the way.
    THROTTLE_LIMIT: '10000',
    THROTTLE_AUTH_LIMIT: '10000',
    // Tests drive retries explicitly with PaymentRetryWorker.runOnce().
    PAYMENT_WORKER_ENABLED: 'false',
    DELINQUENCY_JOB_ENABLED: 'false',
    RECONCILIATION_JOB_ENABLED: 'false',
    // Always set: process.env outlives a test file, and the next must not inherit it.
    KAFKA_BROKERS: options.kafkaBrokers ?? '',
    OUTBOX_PUBLISH_INTERVAL_MS: '100',
    METRICS_TOKEN: '',
    PROCESSOR_LATENCY_MS: '0',
  });

  // ConfigModule.forRoot() validates the environment when app.module is first
  // imported, so it must be imported only after the variables above are set.
  const { AppModule } = await import('../../src/app.module.js');
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (options.clock) {
    builder = builder.overrideProvider(Clock).useValue(options.clock);
  }
  builder = builder
    .overrideProvider(OutcomePolicy)
    .useValue(options.processorOutcomes ?? new ScriptedOutcomePolicy());
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bufferLogs: true,
  });
  configureApp(app);
  await app.init();
  return app;
}

/** Fresh database + migrations + app: the usual starting point of a suite. */
export async function createMigratedTestApp(
  options: TestAppOptions = {},
): Promise<NestExpressApplication> {
  const databaseUrl = await createTestDatabase();
  await runMigrations(databaseUrl);
  return createTestApp(databaseUrl, options);
}

export async function login(
  app: NestExpressApplication,
  email: string,
  password: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  const res = await request(app.getHttpServer())
    .post('/v1/auth/login')
    .send({ email, password })
    .expect(200);
  return res.body;
}
