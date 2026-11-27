import { z } from 'zod';
import { isValidTimeZone } from '../common/clock/business-date.js';

const commaSeparatedList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

/**
 * Every environment variable the app reads, validated at boot.
 * A missing or malformed variable stops the process before it serves traffic.
 */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
    .default('info'),
  CORS_ORIGINS: commaSeparatedList,

  // HS256 needs a key of at least 256 bits: `openssl rand -base64 32`.
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),

  // Requests per minute and per IP: global, and stricter on /v1/auth.
  THROTTLE_LIMIT: z.coerce.number().int().positive().default(100),
  THROTTLE_AUTH_LIMIT: z.coerce.number().int().positive().default(10),

  // Business calendar: due dates and "today" are computed in this zone.
  BUSINESS_TIMEZONE: z
    .string()
    .default('America/Caracas')
    .refine(isValidTimeZone, 'must be an IANA time zone'),

  // Installment plans offered to customers.
  ALLOWED_INSTALLMENT_COUNTS: z
    .string()
    .default('3,6')
    .transform((value, ctx) => {
      const counts = value.split(',').map((item) => Number(item.trim()));
      if (counts.some((n) => !Number.isInteger(n) || n < 1 || n > 24)) {
        ctx.addIssue({ code: 'custom', message: 'must be integers 1-24' });
        return z.NEVER;
      }
      return counts;
    }),
  INSTALLMENT_INTERVAL_DAYS: z.coerce.number().int().min(1).max(60).default(14),
  /** Down payment collected at checkout, in basis points of the total (2500 = 25 %). */
  DOWN_PAYMENT_BPS: z.coerce.number().int().min(0).max(9999).default(2500),

  // Idempotency-Key: how long a key is remembered, and how long a request may
  // hold it before a retry may take it over.
  IDEMPOTENCY_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  IDEMPOTENCY_LEASE_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(600)
    .default(30),

  // Payments: attempts against the processor and the retry worker.
  PAYMENT_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  PAYMENT_RETRY_BASE_MS: z.coerce.number().int().positive().default(1000),
  PAYMENT_RETRY_MAX_DELAY_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(60_000),
  /** An attempt with no outcome after this is presumed dead and retried. */
  PAYMENT_ATTEMPT_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(30_000),
  PAYMENT_WORKER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  PAYMENT_WORKER_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
  PAYMENT_WORKER_BATCH_SIZE: z.coerce
    .number()
    .int()
    .min(1)
    .max(500)
    .default(20),

  // Delinquency: grace days before blocking, the late fee, and the job.
  BLOCK_AFTER_DAYS: z.coerce.number().int().min(0).max(60).default(3),
  LATE_FEE_CENTS: z.coerce.number().int().min(1).default(500),
  DELINQUENCY_JOB_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  DELINQUENCY_JOB_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(3_600_000),

  // Domain events: the outbox, Kafka (Redpanda locally) and the example consumer.
  // No brokers: events are still written to the outbox, and wait there.
  KAFKA_BROKERS: commaSeparatedList,
  KAFKA_CLIENT_ID: z.string().min(1).default('bnpl-core-api'),
  OUTBOX_PUBLISHER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  OUTBOX_PUBLISH_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
  KAFKA_CONSUMER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),

  // Reconciliation against the processor: reconciles yesterday once it is over.
  RECONCILIATION_JOB_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  RECONCILIATION_JOB_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(3_600_000),

  // Bearer token Prometheus must send to GET /metrics. Empty: open (local only).
  METRICS_TOKEN: z
    .string()
    .default('')
    .refine((v) => v === '' || v.length >= 16, 'at least 16 characters'),

  // Simulated processor: latency and the odds of each failure mode.
  PROCESSOR_LATENCY_MS: z.coerce.number().int().min(0).default(150),
  PROCESSOR_DECLINE_RATE: z.coerce.number().min(0).max(1).default(0.05),
  PROCESSOR_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0.1),
  PROCESSOR_AMBIGUOUS_TIMEOUT_RATE: z.coerce
    .number()
    .min(0)
    .max(1)
    .default(0.05),
});

export type Env = z.infer<typeof envSchema>;
