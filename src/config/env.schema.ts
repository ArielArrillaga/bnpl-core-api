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
});

export type Env = z.infer<typeof envSchema>;
