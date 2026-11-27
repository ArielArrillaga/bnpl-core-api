import { envSchema } from './env.schema.js';

const validEnv = {
  DATABASE_URL: 'postgres://user:pass@localhost:5433/db',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
};

describe('envSchema', () => {
  it('applies defaults when optional variables are missing', () => {
    const env = envSchema.parse(validEnv);

    expect(env).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      DATABASE_URL: validEnv.DATABASE_URL,
      LOG_LEVEL: 'info',
      CORS_ORIGINS: [],
      JWT_ACCESS_SECRET: validEnv.JWT_ACCESS_SECRET,
      JWT_ACCESS_TTL_SECONDS: 900,
      REFRESH_TOKEN_TTL_DAYS: 30,
      THROTTLE_LIMIT: 100,
      THROTTLE_AUTH_LIMIT: 10,
      BUSINESS_TIMEZONE: 'America/Caracas',
      ALLOWED_INSTALLMENT_COUNTS: [3, 6],
      INSTALLMENT_INTERVAL_DAYS: 14,
      DOWN_PAYMENT_BPS: 2500,
      IDEMPOTENCY_TTL_HOURS: 24,
      IDEMPOTENCY_LEASE_SECONDS: 30,
      PAYMENT_MAX_ATTEMPTS: 5,
      PAYMENT_RETRY_BASE_MS: 1000,
      PAYMENT_RETRY_MAX_DELAY_MS: 60_000,
      PAYMENT_ATTEMPT_TIMEOUT_MS: 30_000,
      PAYMENT_WORKER_ENABLED: true,
      PAYMENT_WORKER_INTERVAL_MS: 2000,
      PAYMENT_WORKER_BATCH_SIZE: 20,
      BLOCK_AFTER_DAYS: 3,
      LATE_FEE_CENTS: 500,
      DELINQUENCY_JOB_ENABLED: true,
      DELINQUENCY_JOB_INTERVAL_MS: 3_600_000,
      METRICS_TOKEN: '',
      KAFKA_BROKERS: [],
      KAFKA_CLIENT_ID: 'bnpl-core-api',
      OUTBOX_PUBLISHER_ENABLED: true,
      OUTBOX_PUBLISH_INTERVAL_MS: 1000,
      OUTBOX_BATCH_SIZE: 100,
      KAFKA_CONSUMER_ENABLED: true,
      RECONCILIATION_JOB_ENABLED: true,
      RECONCILIATION_JOB_INTERVAL_MS: 3_600_000,
      PROCESSOR_LATENCY_MS: 150,
      PROCESSOR_DECLINE_RATE: 0.05,
      PROCESSOR_FAILURE_RATE: 0.1,
      PROCESSOR_AMBIGUOUS_TIMEOUT_RATE: 0.05,
    });
  });

  it('parses the allowed installment counts and rejects nonsense', () => {
    expect(
      envSchema.parse({ ...validEnv, ALLOWED_INSTALLMENT_COUNTS: '2, 4,12' })
        .ALLOWED_INSTALLMENT_COUNTS,
    ).toEqual([2, 4, 12]);
    expect(
      envSchema.safeParse({ ...validEnv, ALLOWED_INSTALLMENT_COUNTS: '3,x' })
        .success,
    ).toBe(false);
  });

  it('rejects an unknown business time zone', () => {
    expect(
      envSchema.safeParse({ ...validEnv, BUSINESS_TIMEZONE: 'Nowhere/City' })
        .success,
    ).toBe(false);
  });

  it('coerces PORT from string', () => {
    expect(envSchema.parse({ ...validEnv, PORT: '8080' }).PORT).toBe(8080);
  });

  it('parses CORS_ORIGINS as a trimmed comma-separated list', () => {
    const env = envSchema.parse({
      ...validEnv,
      CORS_ORIGINS: 'http://a.test, http://b.test ,',
    });

    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'http://b.test']);
  });

  it('rejects a missing DATABASE_URL', () => {
    const { DATABASE_URL: _, ...rest } = validEnv;
    expect(envSchema.safeParse(rest).success).toBe(false);
  });

  it('rejects a DATABASE_URL that is not PostgreSQL', () => {
    const result = envSchema.safeParse({
      ...validEnv,
      DATABASE_URL: 'mysql://user:pass@localhost/db',
    });

    expect(result.success).toBe(false);
  });

  it('rejects an invalid PORT', () => {
    expect(envSchema.safeParse({ ...validEnv, PORT: '70000' }).success).toBe(
      false,
    );
  });

  it('rejects a JWT secret shorter than 32 characters', () => {
    const result = envSchema.safeParse({
      ...validEnv,
      JWT_ACCESS_SECRET: 'short-secret',
    });

    expect(result.success).toBe(false);
  });
});
