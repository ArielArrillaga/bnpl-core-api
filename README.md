# bnpl-core-api

Buy Now, Pay Later core API: credit lines, installment purchases, payments with
retries, double-entry ledger and reconciliation. Built with NestJS, TypeScript
and PostgreSQL.

[![CI](https://github.com/ArielArrillaga/bnpl-core-api/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ArielArrillaga/bnpl-core-api/actions/workflows/ci.yml)
![E2E line coverage](https://img.shields.io/badge/e2e_line_coverage-%E2%89%A590%25-brightgreen)
![Node](https://img.shields.io/badge/node-24_LTS-339933?logo=node.js&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Kafka](https://img.shields.io/badge/Kafka-Redpanda-231F20?logo=apachekafka&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue)

> **Status: Stage 8 — production-ready.** Customers finance
> purchases at approved merchants and pay them off through a simulated
> processor that declines, fails and times out: payments are retried with
> backoff and never charged twice, and a daily reconciliation catches the
> charges we never heard back about. Late customers are blocked and charged a
> late fee, and unblocked as soon as they catch up. Everything is booked in an
> append-only double-entry ledger, and domain events reach Kafka through a
> transactional outbox. It ships as a non-root container with Prometheus
> metrics and a graceful shutdown, ready for Cloud Run or Kubernetes (see
> [Production](#production)).

## Why this project

Services that move money must stay correct under retries, concurrency and
partial failures. This project models a BNPL business end to end and focuses
on financial correctness: idempotency, a double-entry ledger, safe concurrency,
retries with failure states, and reconciliation.

## Business rules (so far)

- Every customer has a **pre-approved credit line**. It starts at 0 and an admin
  assigns the limit (credit scoring is out of scope).
- `used` is always derived as `limit - available`. Changing the limit keeps the
  amount in use; **a limit below what is already in use is rejected**
  ([ADR 0007](docs/adr/0007-merchant-onboarding-and-credit-limits.md)).
- **Merchants** sign up themselves and stay `PENDING_APPROVAL` until an admin
  approves them with their negotiated **commission** in basis points
  (350 bps = 3.50 %).
- **Purchases**: a customer finances a purchase at an `ACTIVE` merchant in **3 or
  6 installments every 14 days**, after a **25 % down payment** (installment 0,
  due on the purchase date). Only the **financed** amount (total − down
  payment) is taken from the credit line. No interest is charged to the
  customer; the business earns the merchant's commission.
- The **commission is a snapshot**: `round_half_even(total × bps / 10000)`,
  copied onto the purchase, so renegotiated rates never rewrite past sales.
  The merchant is owed `total − commission`, guaranteed even if the customer
  defaults.
- **Delinquency**: an installment is overdue the day after its due date. When
  the oldest one is overdue **more than 3 days** (day 4), the customer is
  **blocked** (`409 CUSTOMER_BLOCKED` on purchases) and charged **one USD 5
  late fee** per block. Paying the fee and everything overdue **unblocks the
  account automatically**
  ([ADR 0013](docs/adr/0013-delinquency-job-and-late-fees.md)).
- Blocked or closed customers cannot buy (`409 CUSTOMER_BLOCKED`).
- Due dates are calendar dates in **America/Caracas**: a purchase at 22:30
  local time (02:30 UTC next day) is dated the day the customer bought.
- **Payments** are applied by a waterfall: late fees, then the oldest overdue
  installments, then the nearest upcoming ones. Each installment paid gives
  its **principal back to the credit line** (revolving credit). Paying the
  down payment activates the purchase; paying everything marks it
  `PAID_OFF`. A payment larger than what is owed (counting payments still in
  flight) is rejected before anything is charged.
- When a purchase becomes `ACTIVE`, the merchant is owed a **settlement** of
  `total − commission`, paid whether or not the customer pays the rest.
- Every purchase is **booked in the ledger**: the customer owes the total
  (down payment included, since it is installment 0), the merchant is owed the
  total minus commission, and the commission is revenue
  ([ADR 0011](docs/adr/0011-double-entry-ledger.md)).
- **Reconciliation**: every day is checked against the processor's records.
  A charge the processor made but we recorded as failed (its response was
  lost and the retries gave up) is **applied automatically**; anything else
  that does not add up is reported for review
  ([ADR 0015](docs/adr/0015-reconciliation.md)).
- **Domain events** (`PurchaseCreated`, `PaymentSucceeded`, `PaymentFailed`,
  `CustomerBlocked`, `CustomerUnblocked`) are published to Kafka topics
  `bnpl.purchases`, `bnpl.payments` and `bnpl.customers`, keyed by the
  aggregate ([ADR 0014](docs/adr/0014-transactional-outbox-and-kafka.md)).
- Amounts are integer **cents** (`bigint`), never floating point; leftover
  cents of a split go to the last installments (`1000 / 3 = 333, 333, 334`).

## Financial correctness (so far)

| Concern | How |
| --- | --- |
| Reconciliation | Once a day is over, every processor record of that day and every payment we booked as succeeded are matched by reference (each looked up on the other side whatever its date, so 23:59 vs 00:01 still matches). The processor is the truth about money: **"charged, but we recorded FAILED"** (a lost response, then exhausted retries) is **applied automatically**, in one transaction with the item that records it: waterfall, ledger posting, event. Missing on either side, different amounts and contradicting statuses are recorded for review; a charge whose debt the customer has paid since is left for a refund decision. One run per day at a time (partial unique index). **Test: force a timeout after charging plus four 503s → FAILED; reconciliation finds it, applies it, and the next run finds both sides agreeing** ([ADR 0015](docs/adr/0015-reconciliation.md)). |
| Transactional outbox | Saving a change and publishing it to Kafka cannot be atomic (dual write), so each event is a row **inserted in the same transaction as the change**; a rolled-back purchase leaves no event. A publisher ships pending rows in order with `acks = all`, **one publisher across replicas** (advisory lock: `SKIP LOCKED` would let events of one purchase overtake each other), and retries a failed batch whole after a backoff. Delivery is at-least-once, so **consumers deduplicate**: the example consumer records `(consumer, event_id)` in the same transaction as its side effect. The request's `X-Request-Id` travels into the event and its Kafka headers. **Tests: rollback → no event; broker outage → events wait in order; 4 concurrent publishers → each event once; against a real Redpanda: right topic, key and headers, a re-published event consumed once** ([ADR 0014](docs/adr/0014-transactional-outbox-and-kafka.md)). |
| Idempotent delinquency job | Running it twice, hourly, or on three replicas at once changes nothing the second time: only PENDING installments are marked, only ACTIVE customers are blocked (re-checked under the credit line lock), and the late fee is protected by a **partial unique index** (`UNIQUE (customer_id) WHERE status = 'PENDING'`) and booked only if its INSERT happened. One customer per transaction, credit line first. **Tests "travel in time" with a fixed clock: day 3 vs day 4, three concurrent runs → one fee** ([ADR 0013](docs/adr/0013-delinquency-job-and-late-fees.md)). |
| Payments and retries | The processor is called **outside any database transaction**: claim the attempt (short transaction, lease), call the processor, record the outcome only if the attempt still owns the payment (`attempts` as fencing token). Our payment id is the **idempotency key sent to the processor**, so retrying after an ambiguous timeout never charges twice. Transient failures retry with **exponential backoff and jitter** (1 s, 2 s, 4 s… capped at 60 s, 5 attempts); a worker claims due payments with **`FOR UPDATE SKIP LOCKED`**, so replicas never take the same one. Crashed attempts are recovered when their lease expires. **Tests: ambiguous timeout → retried, charged exactly once; 3 concurrent workers → each payment attempted once** ([ADR 0012](docs/adr/0012-payments-retries-and-processor.md)). |
| Double-entry ledger | Each purchase is one `ledger_transaction` whose debits equal its credits (`DEBIT CUSTOMER_RECEIVABLE 100.00 / CREDIT MERCHANT_PAYABLE 96.50 / CREDIT COMMISSION_REVENUE 3.50`), written in the purchase transaction. Checked three times: in the domain before writing, by a **deferred constraint trigger at COMMIT** (even hand-written SQL cannot leave an unbalanced transaction), and by property tests. **Append-only**: triggers reject UPDATE, DELETE and TRUNCATE, and corrections are reversal postings. No stored balances, so posting never locks a shared row. **Test: after a burst of concurrent purchases the ledger sums to exactly 0, and each receivable equals the customer's unpaid installments** ([ADR 0011](docs/adr/0011-double-entry-ledger.md)). |
| Retries (idempotency) | `POST /v1/purchases` requires an `Idempotency-Key`. The first request claims the key with `INSERT ... ON CONFLICT DO NOTHING`; a retry with the same request replays the stored response (`Idempotent-Replayed: true`), the same key with another body gets `422`, and a retry while the first is still running gets `409` with `Retry-After`. **The stored response commits in the same transaction as the purchase**, so a crash can never leave one without the other. Business rejections are replayed; validation errors and 5xx release the key. **Test: 10 concurrent requests with one key → exactly 1 purchase** ([ADR 0010](docs/adr/0010-idempotency-keys.md)). |
| Money | An immutable `Money` value object over integer cents. Rates are basis points multiplied in `BigInt` and rounded half-even, and `allocate(n)` never loses a cent. Property-based tests (fast-check) check this over thousands of random amounts ([ADR 0008](docs/adr/0008-money-as-integer-cents.md)). |
| Concurrent purchases | One transaction: `SELECT ... FOR UPDATE` on the credit line, re-check the customer under the lock, reserve the financed amount, insert purchase + installments. One global lock order (credit line first) rules out deadlocks. **Test: 20 simultaneous purchases against credit for exactly 5 → exactly 5 succeed, 15 get `INSUFFICIENT_CREDIT`, available ends at 0** ([ADR 0009](docs/adr/0009-purchase-flow-and-credit-locking.md)). |
| Invariants in the database | CHECK constraints keep `0 <= available <= limit`, `financed = total − down payment`, `0 <= paid <= amount` on installments, `PAID` exactly when fully paid, the commission between 0 and 10000 bps and required once a merchant is active, and the customer status consistent with `blocked_at`. They hold even for writes that bypass the code. |
| Concurrency on credit | Limit changes run under `SELECT ... FOR UPDATE` on the credit line, with `@VersionColumn` as a second defence. A test fires concurrent changes and checks the amount in use is never lost. |
| Race-free uniqueness | Email, document number and tax id are enforced by named unique constraints. The code inserts and maps the violation to a 409 instead of "check, then insert" (a test races 5 identical sign-ups: exactly one wins). |
| Atomic multi-table writes | Registration creates user, profile and credit line in one transaction, passing the `EntityManager` explicitly ([ADR 0005](docs/adr/0005-explicit-transaction-propagation.md)). |
| Conditional state transitions | Merchant approval is one `UPDATE ... WHERE status = 'PENDING_APPROVAL'`: two concurrent approvals cannot both win. |

## Security

- **Secure by default**: a global guard requires a valid access token on every
  route; public routes opt out with `@Public()`. Roles are checked by a second
  global guard (`@Roles('ADMIN')`).
- **Access tokens**: HS256 JWT, 15 minutes, with `iss`/`aud` verified. The user
  is loaded on every request, so a role change or deleted account takes effect
  immediately.
- **Refresh tokens**: opaque, single use, stored as SHA-256 hashes, rotated on
  every refresh. **Reuse of a spent token revokes the whole token family**
  ([ADR 0006](docs/adr/0006-jwt-access-and-rotating-refresh-tokens.md)).
- **Passwords**: argon2id. Login performs the same work for unknown emails and
  answers identically, so it does not reveal which accounts exist.
- Rate limiting per IP (100/min, and 10/min on `/v1/auth/*`), helmet, CORS
  allow-list, strict DTO whitelisting, secrets redacted from logs.

## API

Swagger UI: <http://localhost:3000/docs>. A complete walkthrough to click
through lives in [`requests.http`](requests.http) (VS Code REST Client).

| Method & path | Who | What |
| --- | --- | --- |
| `POST /v1/auth/register/customer` | public | Sign up as a customer |
| `POST /v1/auth/register/merchant` | public | Sign up as a merchant (pending approval) |
| `POST /v1/auth/login` | public | Email + password → access & refresh token |
| `POST /v1/auth/refresh` | public | Rotate the refresh token |
| `POST /v1/auth/logout` | public | Revoke the refresh token family |
| `GET /v1/me` | any user | Profile, status and credit line / merchant data |
| `GET /v1/me/credit-line` | customer | Own credit line |
| `POST /v1/purchases` | customer | Finance a purchase (down payment + installment plan). Requires `Idempotency-Key` |
| `GET /v1/purchases/:id` | owner customer, merchant, admin | One purchase (404 for anyone else) |
| `GET /v1/me/purchases?limit=&cursor=` | customer | Own purchases, newest first, cursor-paginated |
| `GET /v1/me/installments?status=` | customer | Own installment calendar |
| `GET /v1/merchants/me/purchases` | merchant | Own sales with commission and net amount |
| `POST /v1/payments` | customer | Pay installments (waterfall). Requires `Idempotency-Key`. 201 succeeded, 202 retrying |
| `GET /v1/payments/:id` | owner customer, admin | One payment with its allocations |
| `GET /v1/me/payments` | customer | Own payments, newest first |
| `GET /v1/me/late-fees` | customer | Own late fees |
| `GET /v1/merchants/me/settlements` | merchant | What the merchant is owed and has been paid |
| `GET /v1/admin/customers?email=` | admin | Find a customer |
| `PUT /v1/admin/customers/:id/credit-line` | admin | Assign or change the limit |
| `GET /v1/admin/merchants?status=` | admin | List merchants (e.g. approval queue) |
| `POST /v1/admin/merchants/:id/approve` | admin | Approve with a commission |
| `GET /v1/admin/ledger/balances?prefix=` | admin | Balance per account + whole-ledger totals |
| `GET /v1/admin/ledger/transactions?referenceId=` | admin | Postings of one purchase, payment or settlement |
| `GET /v1/admin/settlements?status=` | admin | Settlements, e.g. the PENDING payout queue |
| `POST /v1/admin/settlements/:id/pay` | admin | Pay a merchant (simulated transfer) and book it |
| `POST /v1/admin/jobs/delinquency/run` | admin | Run the delinquency job now (it also runs hourly) |
| `POST /v1/admin/jobs/reconciliation/run` | admin | Reconcile a business day now (`{ businessDate }`, default yesterday) |
| `GET /v1/admin/reconciliation/runs` | admin | Latest reconciliation runs with their counts |
| `GET /v1/admin/reconciliation/runs/:id/items` | admin | What a run found, and what it fixed |
| `GET /health/live`, `GET /health/ready` | public | Probes (readiness: database, migrations, not shutting down) |
| `GET /metrics` | `METRICS_TOKEN` if set | Prometheus metrics |

### Errors

Every error is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)
`application/problem+json` body with a stable `code` and the request id:

```json
{
  "type": "urn:bnpl:problem:credit-limit-below-used",
  "title": "Unprocessable Entity",
  "status": 422,
  "detail": "The new limit is below the 30000 cents already in use.",
  "instance": "/v1/admin/customers/0193.../credit-line",
  "code": "CREDIT_LIMIT_BELOW_USED",
  "requestId": "3f0c2b8e-1d7a-4c51-9a57-0d1e3c2f9b11",
  "usedCents": 30000,
  "requestedLimitCents": 29999
}
```

Clients branch on `code`, never on `title` or `detail`. Each code has exactly
one HTTP status, enforced at compile time
([`error-code.ts`](src/common/errors/error-code.ts)):

| Code | Status |
| --- | --- |
| `VALIDATION_ERROR`, `IDEMPOTENCY_KEY_MISSING` | 400 |
| `UNAUTHORIZED`, `INVALID_CREDENTIALS` | 401 |
| `FORBIDDEN` | 403 |
| `NOT_FOUND` | 404 |
| `EMAIL_ALREADY_REGISTERED`, `DOCUMENT_ALREADY_REGISTERED`, `TAX_ID_ALREADY_REGISTERED`, `INVALID_STATE_TRANSITION`, `CUSTOMER_BLOCKED`, `REQUEST_IN_PROGRESS`, `RECONCILIATION_IN_PROGRESS` | 409 |
| `CREDIT_LIMIT_BELOW_USED`, `INSUFFICIENT_CREDIT`, `INVALID_PLAN`, `MERCHANT_NOT_ACTIVE`, `IDEMPOTENCY_KEY_REUSED`, `PAYMENT_DECLINED`, `PAYMENT_EXCEEDS_BALANCE` | 422 |
| `RATE_LIMITED` | 429 |
| `INTERNAL_ERROR` | 500 |

## Architecture

A modular monolith with lightweight hexagonal modules
([ADR 0001](docs/adr/0001-modular-monolith.md)). Inside a module, `domain/`
holds pure rules with no framework imports, `application/` the use cases,
`infrastructure/` the TypeORM entities and adapters, and `api/` the
controllers and DTOs.

```
src/
  main.ts · app.module.ts · app.setup.ts (HTTP surface shared with e2e tests)
  config/               environment schema (zod)
  common/
    auth/               roles, @Public/@Roles/@CurrentUser, global guards
    clock/              injectable Clock, business dates and day ranges in America/Caracas
    context/            request context (AsyncLocalStorage): the correlation id
    retry/              exponential backoff with jitter
    money/              Money value object (cents, half-even, allocate)
    database/           DataSource options, bigint transformer, pg error mapping
    errors/             error codes → status, AppError, RFC 9457 filter
    idempotency/        @Idempotent(), interceptor, idempotency_keys
    logging/ · rate-limit/ · validation/
  modules/
    auth/               login, refresh rotation, registration, /me
    purchases/          purchase plan (pure domain), purchases, installments
    ledger/             chart of accounts, postings (pure domain), balances
    payments/           state machine, waterfall (pure domain), retry worker
    payment-processor-sim/  the "external" processor: latency, failures, its own records
    settlements/        what merchants are owed and paid
    delinquency/        overdue/block rules (pure domain), late fees, the job
    outbox/             domain events, the outbox, the publisher, the Kafka adapter
    notifications/      example Kafka consumer, deduplicated by event id
    reconciliation/     matching rules (pure domain), runs and items, the daily job
    metrics/            Prometheus registry, HTTP histogram, gauges read from the database
    users/ · customers/ · merchants/ · credit/ · health/
  migrations/           TypeORM migrations (reviewed SQL)
  scripts/migrate.ts    the release step, run as a job with the same image
  seeds/                idempotent demo data
test/
  e2e/                  supertest against the real app and PostgreSQL
  helpers/              shared container, per-file database, fixtures
docs/adr/               architecture decision records
docs/deploy/            Cloud Run + Cloud SQL setup and tear-down
deploy/k8s/             Kubernetes manifests (Deployment, probes, HPA, PDB, migration Job)
Dockerfile              multi-stage, non-root, tini
```

```mermaid
erDiagram
  users ||--o| customers : "has profile"
  users ||--o| merchants : "has profile"
  users ||--o{ refresh_tokens : "signs in"
  users ||--o{ idempotency_keys : retries
  customers ||--|| credit_lines : owns
  customers ||--o{ purchases : makes
  merchants ||--o{ purchases : sells
  purchases ||--|{ installments : "paid in"
  users { uuid id PK; varchar email UK; varchar role }
  purchases { uuid id PK; bigint total_cents; bigint down_payment_cents; bigint financed_cents; int commission_bps; bigint commission_cents; varchar status }
  installments { uuid id PK; uuid purchase_id FK; smallint number; bigint amount_cents; bigint paid_cents; date due_date; varchar status }
  customers { uuid id PK; uuid user_id UK; varchar document_number UK; varchar status }
  merchants { uuid id PK; uuid user_id UK; varchar tax_id UK; int commission_bps; varchar status }
  credit_lines { uuid id PK; uuid customer_id UK; bigint limit_cents; bigint available_cents; int version }
  refresh_tokens { uuid id PK; uuid family_id; char token_hash UK; timestamptz revoked_at }
  ledger_transactions ||--|{ ledger_entries : "debits = credits"
  ledger_accounts ||--o{ ledger_entries : "posted to"
  ledger_transactions { uuid id PK; varchar kind; uuid reference_id; varchar description }
  ledger_entries { uuid id PK; uuid transaction_id FK; uuid account_id FK; varchar direction; bigint amount_cents }
  ledger_accounts { uuid id PK; varchar code UK; varchar type }
  customers ||--o{ payments : pays
  payments ||--o{ payment_allocations : "applied to"
  installments ||--o{ payment_allocations : receives
  purchases ||--o| merchant_settlements : "owes merchant"
  payments { uuid id PK; bigint amount_cents; varchar status; int attempts; timestamptz next_attempt_at; varchar processor_reference UK; varchar idempotency_key }
  payment_allocations { uuid id PK; uuid payment_id FK; varchar target_type; uuid target_id; bigint amount_cents }
  merchant_settlements { uuid id PK; uuid purchase_id UK; bigint gross_cents; bigint commission_cents; bigint net_cents; varchar status }
  processor_transactions { uuid id PK; varchar reference UK; bigint amount_cents; varchar status }
  customers ||--o{ late_fees : "charged when blocked"
  late_fees { uuid id PK; uuid customer_id "UK where PENDING"; bigint amount_cents; bigint paid_cents; varchar status; date charged_on }
  idempotency_keys { uuid id PK; uuid user_id; varchar scope; varchar key; char request_hash; varchar status; jsonb response_body; uuid lease_id }
  outbox_events { uuid id PK; varchar event_type; varchar topic; uuid aggregate_id; jsonb payload; varchar correlation_id; timestamptz published_at "pending: partial index" }
  processed_events { varchar consumer PK; uuid event_id PK }
  reconciliation_runs ||--o{ reconciliation_items : finds
  reconciliation_runs { uuid id PK; date business_date "UK where RUNNING"; varchar status; int matched; int discrepancies; int auto_resolved }
  reconciliation_items { uuid id PK; uuid run_id FK; varchar type; uuid payment_id; varchar reference; jsonb details; boolean resolved; varchar resolution }
```

### Payment lifecycle

```mermaid
stateDiagram-v2
  [*] --> CREATED
  CREATED --> PROCESSING: attempt claimed (lease)
  PROCESSING --> SUCCEEDED: approved → applied, booked
  PROCESSING --> FAILED: declined / retries exhausted
  PROCESSING --> REQUIRES_RETRY: 503 or ambiguous timeout
  REQUIRES_RETRY --> PROCESSING: backoff elapsed (worker)
  PROCESSING --> PROCESSING: lease expired (crash recovery)
  FAILED --> SUCCEEDED: reconciliation finds the charge
  SUCCEEDED --> REVERSED: explicit reversal
```

```mermaid
sequenceDiagram
  participant C as Customer app
  participant A as API
  participant DB as PostgreSQL
  participant P as Processor
  participant W as Retry worker
  C->>A: POST /v1/payments (Idempotency-Key)
  A->>DB: lock credit line, check balance, INSERT payment CREATED
  A->>DB: claim attempt 1 → PROCESSING (lease)
  A->>P: charge(reference = payment.id)
  P--xA: timeout (but it charged)
  A->>DB: REQUIRES_RETRY, next_attempt_at = now + backoff
  A-->>C: 202 Accepted, Location: /v1/payments/:id
  W->>DB: SELECT ... FOR UPDATE SKIP LOCKED → claim attempt 2
  W->>P: charge(reference = payment.id)
  P-->>W: already charged → same result (no second charge)
  W->>DB: one transaction: waterfall, credit released, ledger, SUCCEEDED, outbox event
```

### Events

```mermaid
sequenceDiagram
  participant A as API
  participant DB as PostgreSQL
  participant O as Outbox publisher
  participant K as Kafka (Redpanda)
  participant N as Notifications consumer
  A->>DB: one transaction: purchase + installments + ledger + outbox row
  O->>DB: advisory lock, SELECT pending ORDER BY id
  O->>K: send batch (key = aggregate id, acks = all)
  O->>DB: published_at = now (same transaction)
  K-->>N: PurchaseCreated (at least once)
  N->>DB: INSERT processed_events (consumer, event_id) ON CONFLICT DO NOTHING
  Note over N,DB: duplicate: skipped. New: side effect, same transaction
```

## Tech stack

Node.js 24 LTS · TypeScript (strict) · NestJS 12 on Express · PostgreSQL 17 ·
TypeORM · Passport JWT · argon2id · zod · class-validator · pino · Terminus ·
Kafka (Redpanda) with kafkajs · Swagger · Vitest · fast-check · Testcontainers ·
Docker Compose · GitHub Actions.
Tooling decisions: [ADR 0002](docs/adr/0002-nestjs-12-esm-vitest-oxlint.md).

## Getting started

Requirements: Node.js 24 (`.nvmrc`), pnpm (via `corepack enable`), Docker.

```bash
pnpm install
cp .env.example .env          # then set JWT_ACCESS_SECRET (openssl rand -base64 32)
docker compose up -d --wait   # PostgreSQL 17 on localhost:5433
pnpm migration:run            # release step: apply migrations
pnpm seed                     # demo users (idempotent)
pnpm start:dev                # http://localhost:3000
```

Domain events need a broker. Redpanda (Kafka compatible) and its console run
in an optional compose profile:

```bash
docker compose --profile events up -d --wait   # Kafka API on localhost:9092
# UI with topics and messages: http://localhost:8080
```

With `KAFKA_BROKERS` empty the app works the same, and events wait in the
outbox until a broker is configured.

Demo accounts created by `pnpm seed` (local only; the seed refuses to run with
`NODE_ENV=production`):

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@bnpl.local` | `admin-demo-password` |
| Customer (USD 1,000 limit) | `customer@bnpl.local` | `customer-demo-password` |
| Merchant (active, 350 bps) | `merchant@bnpl.local` | `merchant-demo-password` |
| Customer with a purchase 20 days overdue | `late@bnpl.local` | `late-demo-password` |
| Customer with a payment charged but recorded as failed (reconcile today to fix it) | `ghost@bnpl.local` | `ghost-demo-password` |

### Scripts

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

### Environment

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

## Production

**Image.** `docker build -t bnpl-core-api .`: a multi-stage build that ends
in `node:24-alpine` with only `dist/` and production dependencies (269 MB).
It runs as the unprivileged `node` user with `tini` as PID 1, and works on a
read-only root filesystem. The same image runs the migrations as a separate
job: `node dist/scripts/migrate.js`. To run it locally the way it runs in the
cloud (the migration job first, then the app on <http://localhost:8081>):

```bash
JWT_ACCESS_SECRET=$(openssl rand -base64 32) docker compose --profile app up -d --build
```

**Graceful shutdown.** On SIGTERM, readiness turns `503` for 2 s while
requests are still served, so the load balancer stops routing first. Then the
workers finish their current pass, the HTTP server closes after in-flight
requests, and finally the Kafka clients and the database pool close.

**Metrics** (`GET /metrics`, Prometheus):

| Metric | What it tells |
| --- | --- |
| `bnpl_http_request_duration_seconds` | Latency by method, route template (`/v1/payments/:paymentId`, never raw URLs) and status |
| `bnpl_payment_attempts_total{outcome}` | Processor attempts: `SUCCEEDED`, `DECLINED`, `PROCESSOR_TIMEOUT`, `PROCESSOR_UNAVAILABLE`... |
| `bnpl_payments_in_flight{status}` | Payments still being attempted (from the database) |
| `bnpl_outbox_pending_events`, `bnpl_outbox_oldest_pending_age_seconds` | Events not yet published, and for how long: grows while the broker is down |
| `bnpl_outbox_events_published_total`, `bnpl_outbox_publish_failures_total` | The publisher's throughput and failures |
| `bnpl_customers_blocked`, `bnpl_reconciliation_unresolved_items` | Business state worth an alert |
| `process_*`, `nodejs_*` | Event loop lag, heap, GC, CPU |

Gauges are read from the database at scrape time, so they agree whichever
replica answers.

**Cloud Run + Cloud SQL.** A manual GitHub Actions workflow
([`deploy.yml`](.github/workflows/deploy.yml)) builds and pushes the image,
runs the migrations as a Cloud Run Job (and stops if they fail), deploys,
and smoke-tests readiness. It authenticates with Workload Identity
Federation, so no keys are stored, and reads secrets from Secret Manager.
Step-by-step setup and tear-down:
[`docs/deploy/cloud-run.md`](docs/deploy/cloud-run.md). **Kubernetes**
manifests live in [`deploy/k8s`](deploy/k8s): probes, resources, a
restricted security context, HPA, PDB and the migration Job. Decisions:
[ADR 0016](docs/adr/0016-production-runtime.md).

## Testing

- **Unit** (`src/**/*.spec.ts`): `Money` (half-even rounding tables,
  BigInt-exact products, allocation), the purchase plan generator, business
  dates across time zones and leap years, business-day ranges across DST, the
  reconciliation matching rules, domain rules (credit reservation,
  limit changes, merchant approval), password hashing, role guard, error
  rendering, validation, configuration, request fingerprints, the chart of
  accounts, and postings (balanced for any total and commission rate,
  reversals mirror the original). **Property-based tests** (fast-check)
  check that allocation and installment plans always sum exactly to the
  total, for any amount.
- **E2E** (`test/e2e`): the real `AppModule` and HTTP setup against
  PostgreSQL 17. One container is shared by the whole run and each test file
  gets its own database. Covers registration (including races), login
  without account enumeration, refresh rotation and reuse detection, logout,
  role checks, credit limit changes under concurrency, database CHECK
  constraints, merchant approval races, and readiness with pending migrations.
  Purchases are tested with a fixed clock: plan and due dates, Caracas vs UTC
  dates, insufficient credit, blocked customers, inactive merchants, the
  commission snapshot, 404s on other people's purchases, cursor pagination,
  and **20 concurrent purchases against credit for 5**. Idempotency: replay,
  key reuse with another body, **10 concurrent requests with one key → 1
  purchase**, keys per caller, stored business rejections, released
  validation errors, a forced failure at commit time (no purchase and no key
  left behind), lease takeover after a crash, and expiry after 24 h. Ledger:
  the purchase posting, receivables equal to unpaid installments, nothing
  booked for rejected or replayed purchases, **the whole ledger sums to 0
  after concurrent purchases**, the deferred trigger rejecting a hand-written
  unbalanced transaction at COMMIT, UPDATE/DELETE/TRUNCATE rejected, and
  reversals (once only, never of a reversal). Payments (fixed clock and a
  scripted processor): down payment activating the purchase and creating the
  settlement, the waterfall across purchases, credit released by principal,
  pay-off, overpayment counting payments in flight, declines, transient
  failures retried after the backoff, **ambiguous timeouts charged exactly
  once**, exhausted retries, recovery of a crashed attempt, **three concurrent
  workers attempting each payment once**, ten concurrent requests with one key,
  settlement payout (once) and the ledger balanced throughout. Unit tests
  cover every state-machine transition, backoff bounds and the waterfall
  (property-based). Delinquency, travelling in time with the fixed clock:
  overdue the day after, **day 3 grace vs day 4 blocked**, **a second run and
  three concurrent runs charge one fee**, the partial unique index rejecting a
  second pending fee, unblocking in one payment or step by step, a new block
  after unblocking, and every receivable equal to installments plus fees owed.
  Outbox: the event written in the purchase transaction with the request id,
  **a rolled-back change leaves no event**, every event of a customer's
  journey in order, publishing in commit order, **a broker outage keeping
  events pending and in order**, **four concurrent publishers sending each
  event once**, and a redelivered event handled once. Kafka, against a real
  **Redpanda in Testcontainers**: topic, key and headers of a published
  purchase, the in-app consumer handling it, and a re-published event
  delivered again and skipped. Reconciliation, with **forced ambiguous
  timeouts**: the charge we never heard of found and applied (with its
  posting and event, then matching on the next run), a charge with nowhere to
  go left for review, the four kinds of discrepancy needing a person,
  payments in flight left alone, other days empty, the admin API and one run
  per day. Operations: Prometheus output, latency labelled by route template
  (no ids, no unknown paths), attempts by outcome, gauges from the database,
  and **readiness answering 503 after SIGTERM while requests are still
  served**.

## Roadmap

- [x] Stage 0 — Project foundation
- [x] Stage 1 — Auth (JWT + rotating refresh tokens), customers, merchants, admin credit lines
- [x] Stage 2 — Money value object, purchases, installment plans, pessimistic locking
- [x] Stage 3 — Idempotency keys
- [x] Stage 4 — Double-entry ledger
- [x] Stage 5 — Payments, simulated processor, retries with backoff, merchant settlements
- [x] Stage 6 — Delinquency: overdue installments, account blocking, late fee
- [x] Stage 7 — Transactional outbox → Kafka (Redpanda), reconciliation
- [x] Stage 8 — Production: Docker image, metrics, graceful shutdown, Cloud Run and Kubernetes manifests
- [ ] Stage 9 — Polish: final README, diagrams, recorded demo

## Disclaimer

Personal learning project. Not affiliated with any company.

## License

[MIT](LICENSE)
