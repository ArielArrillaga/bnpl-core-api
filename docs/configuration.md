# Configuration

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm start:dev` | Run with watch mode |
| `pnpm build` / `pnpm start:prod` | Compile to `dist/` / run the compiled app |
| `pnpm lint` / `pnpm format` | oxlint / Prettier |
| `pnpm test` / `pnpm test:cov` | Unit tests / with coverage |
| `pnpm test:e2e` | E2E tests (needs Docker) |
| `pnpm migration:generate src/migrations/<Name>` | Generate a migration from entity changes |
| `pnpm migration:run` / `pnpm migration:revert` | Apply / roll back the last migration |
| `pnpm migrate:prod` | Apply migrations from `dist/` without the TypeORM CLI (what the image's job runs) |
| `pnpm seed` | Create the demo accounts |
| `pnpm demo` | Guided tour of the guarantees, on its own database (needs Docker) |

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development` \| `test` \| `production` |
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | — (required) | `postgres://user:pass@host:port/db` |
| `LOG_LEVEL` | `info` | pino level, or `silent` |
| `CORS_ORIGINS` | empty (CORS off) | Comma-separated allowed origins |
| `JWT_ACCESS_SECRET` | — (required, ≥ 32 chars) | HS256 signing key |
| `JWT_ACCESS_TTL_SECONDS` | `900` | Access token lifetime |
| `REFRESH_TOKEN_TTL_DAYS` | `30` | Refresh token lifetime |
| `THROTTLE_LIMIT` / `THROTTLE_AUTH_LIMIT` | `100` / `10` | Requests per minute per IP (global / auth) |
| `BUSINESS_TIMEZONE` | `America/Caracas` | Time zone of the business calendar (due dates) |
| `ALLOWED_INSTALLMENT_COUNTS` | `3,6` | Installment plans on offer |
| `INSTALLMENT_INTERVAL_DAYS` | `14` | Days between installments |
| `DOWN_PAYMENT_BPS` | `2500` | Down payment as basis points of the total (25 %) |
| `IDEMPOTENCY_TTL_HOURS` | `24` | How long an `Idempotency-Key` is remembered |
| `IDEMPOTENCY_LEASE_SECONDS` | `30` | After this, a key whose request crashed may be taken over by a retry |
| `PAYMENT_MAX_ATTEMPTS` | `5` | Attempts against the processor before a payment fails |
| `PAYMENT_RETRY_BASE_MS` / `PAYMENT_RETRY_MAX_DELAY_MS` | `1000` / `60000` | Exponential backoff base and cap (with jitter) |
| `PAYMENT_ATTEMPT_TIMEOUT_MS` | `30000` | Lease of an attempt; after it, a crashed attempt is retried |
| `PAYMENT_WORKER_ENABLED` / `PAYMENT_WORKER_INTERVAL_MS` / `PAYMENT_WORKER_BATCH_SIZE` | `true` / `2000` / `20` | The retry worker |
| `BLOCK_AFTER_DAYS` | `3` | Grace days: blocked when overdue more than this |
| `LATE_FEE_CENTS` | `500` | Late fee charged once per block |
| `DELINQUENCY_JOB_ENABLED` / `DELINQUENCY_JOB_INTERVAL_MS` | `true` / `3600000` | The (idempotent) delinquency job: at boot, then hourly |
| `KAFKA_BROKERS` | empty (no broker) | Comma-separated brokers, e.g. `localhost:9092`. Empty: events stay in the outbox |
| `KAFKA_CLIENT_ID` | `bnpl-core-api` | Kafka client id |
| `OUTBOX_PUBLISHER_ENABLED` / `OUTBOX_PUBLISH_INTERVAL_MS` / `OUTBOX_BATCH_SIZE` | `true` / `1000` / `100` | The outbox publisher (runs only with brokers) |
| `KAFKA_CONSUMER_ENABLED` | `true` | The example notifications consumer |
| `RECONCILIATION_JOB_ENABLED` / `RECONCILIATION_JOB_INTERVAL_MS` | `true` / `3600000` | Checks hourly (and at boot) that yesterday was reconciled |
| `METRICS_TOKEN` | empty (open) | Bearer token required on `GET /metrics` (≥ 16 chars) |
| `PROCESSOR_LATENCY_MS` | `150` | Simulated processor latency |
| `PROCESSOR_DECLINE_RATE` / `PROCESSOR_FAILURE_RATE` / `PROCESSOR_AMBIGUOUS_TIMEOUT_RATE` | `0.05` / `0.1` / `0.05` | Odds of a decline, a 503, and a timeout after charging |
