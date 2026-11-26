# bnpl-core-api

Buy Now, Pay Later core API: credit lines, installment purchases, payments with
retries, double-entry ledger and reconciliation. Built with NestJS, TypeScript
and PostgreSQL.

![Node](https://img.shields.io/badge/node-24_LTS-339933?logo=node.js&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue)

> **Status: Stage 1 — identity and credit lines.** Customers and merchants sign
> up, authenticate with short-lived JWTs and rotating refresh tokens, and
> admins assign credit limits and approve merchants. Purchases come next (see
> [Roadmap](#roadmap)).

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
- Amounts are integer **cents** (`bigint`), never floating point.

## Financial correctness (so far)

| Concern | How |
| --- | --- |
| Invariants in the database | CHECK constraints keep `0 <= available <= limit`, the commission between 0 and 10000 bps and required once a merchant is active, and the customer status consistent with `blocked_at`. They hold even for writes that bypass the code. |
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
| `GET /v1/admin/customers?email=` | admin | Find a customer |
| `PUT /v1/admin/customers/:id/credit-line` | admin | Assign or change the limit |
| `GET /v1/admin/merchants?status=` | admin | List merchants (e.g. approval queue) |
| `POST /v1/admin/merchants/:id/approve` | admin | Approve with a commission |
| `GET /health/live`, `GET /health/ready` | public | Probes |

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
| `VALIDATION_ERROR` | 400 |
| `UNAUTHORIZED`, `INVALID_CREDENTIALS` | 401 |
| `FORBIDDEN` | 403 |
| `NOT_FOUND` | 404 |
| `EMAIL_ALREADY_REGISTERED`, `DOCUMENT_ALREADY_REGISTERED`, `TAX_ID_ALREADY_REGISTERED`, `INVALID_STATE_TRANSITION` | 409 |
| `CREDIT_LIMIT_BELOW_USED` | 422 |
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
    clock/              injectable Clock (tests control time)
    database/           DataSource options, bigint transformer, pg error mapping
    errors/             error codes → status, AppError, RFC 9457 filter
    logging/ · rate-limit/ · validation/
  modules/
    auth/               login, refresh rotation, registration, /me
    users/ · customers/ · merchants/ · credit/ · health/
  migrations/           TypeORM migrations (reviewed SQL)
  seeds/                idempotent demo data
test/
  e2e/                  supertest against the real app and PostgreSQL
  helpers/              shared container, per-file database, fixtures
docs/adr/               architecture decision records
```

```mermaid
erDiagram
  users ||--o| customers : "has profile"
  users ||--o| merchants : "has profile"
  users ||--o{ refresh_tokens : "signs in"
  customers ||--|| credit_lines : owns
  users { uuid id PK; varchar email UK; varchar role }
  customers { uuid id PK; uuid user_id UK; varchar document_number UK; varchar status }
  merchants { uuid id PK; uuid user_id UK; varchar tax_id UK; int commission_bps; varchar status }
  credit_lines { uuid id PK; uuid customer_id UK; bigint limit_cents; bigint available_cents; int version }
  refresh_tokens { uuid id PK; uuid family_id; char token_hash UK; timestamptz revoked_at }
```

## Tech stack

Node.js 24 LTS · TypeScript (strict) · NestJS 12 on Express · PostgreSQL 17 ·
TypeORM · Passport JWT · argon2id · zod · class-validator · pino · Terminus ·
Swagger · Vitest · Testcontainers · Docker Compose · GitHub Actions.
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

Demo accounts created by `pnpm seed` (local only; the seed refuses to run with
`NODE_ENV=production`):

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@bnpl.local` | `admin-demo-password` |
| Customer (USD 1,000 limit) | `customer@bnpl.local` | `customer-demo-password` |
| Merchant (active, 350 bps) | `merchant@bnpl.local` | `merchant-demo-password` |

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

## Testing

- **Unit** (`src/**/*.spec.ts`): domain rules (credit limit reassignment,
  merchant approval), password hashing, role guard, error rendering,
  validation, configuration, bigint conversion.
- **E2E** (`test/e2e`): the real `AppModule` and HTTP setup against
  PostgreSQL 17. One container is shared by the whole run and each test file
  gets its own database. Covers registration (including races), login
  without account enumeration, refresh rotation and reuse detection, logout,
  role checks, credit limit changes under concurrency, database CHECK
  constraints, merchant approval races, and readiness with pending migrations.

## Roadmap

- [x] Stage 0 — Project foundation
- [x] Stage 1 — Auth (JWT + rotating refresh tokens), customers, merchants, admin credit lines
- [ ] Stage 2 — Money value object, purchases, installment plans, pessimistic locking
- [ ] Stage 3 — Idempotency keys
- [ ] Stage 4 — Double-entry ledger
- [ ] Stage 5 — Payments, simulated processor, retries with backoff, merchant settlements
- [ ] Stage 6 — Delinquency: overdue installments, account blocking, late fee
- [ ] Stage 7 — Transactional outbox → Kafka (Redpanda), reconciliation
- [ ] Stage 8 — Production: Docker image, metrics, deploy to Cloud Run

## Disclaimer

Personal learning project. Not affiliated with any company.

## License

[MIT](LICENSE)
