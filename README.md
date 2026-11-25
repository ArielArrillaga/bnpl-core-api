# bnpl-core-api

Buy Now, Pay Later core API: credit lines, installment purchases, payments with
retries, double-entry ledger and reconciliation. Built with NestJS, TypeScript
and PostgreSQL.

![Node](https://img.shields.io/badge/node-24_LTS-339933?logo=node.js&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue)

> **Status: Stage 0 — project foundation.** The service boots, validates its
> configuration, connects to PostgreSQL, exposes health checks and OpenAPI docs,
> and answers every error in one consistent format. Business modules come next
> (see [Roadmap](#roadmap)).

## Why this project

Services that move money must stay correct under retries, concurrency and
partial failures. This project models a BNPL business end to end and focuses
on financial correctness: idempotency, a double-entry ledger, safe concurrency,
retries with failure states, and reconciliation.

## What is in place (Stage 0)

| Concern | Implementation |
| --- | --- |
| Configuration | `@nestjs/config` + zod schema: the app refuses to boot with missing or invalid variables |
| Persistence | TypeORM on PostgreSQL 17, `synchronize` off, migrations as a release step ([ADR 0003](docs/adr/0003-migrations-as-release-step.md)) |
| Health | `GET /health/live` (process) and `GET /health/ready` (database reachable **and** no pending migrations) |
| Errors | Every error is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) `application/problem+json` body with a stable `code` and the `requestId` |
| Validation | Global `ValidationPipe`: whitelist + `forbidNonWhitelisted` (no mass assignment); per-field error list |
| Logging | Structured JSON logs (pino); `X-Request-Id` correlation id accepted, generated and echoed; secrets redacted |
| HTTP | URI versioning (`/v1/...`), helmet security headers, CORS allow-list, graceful shutdown |
| API docs | OpenAPI 3 / Swagger UI at `/docs` |
| Quality | oxlint (type-aware), Prettier, Conventional Commits (commitlint), pre-commit hooks (husky + lint-staged) |
| Tests | Vitest unit tests; e2e tests against a real PostgreSQL with Testcontainers |
| CI | GitHub Actions: lint, format check, build, unit (coverage), e2e |

### Error format

```json
{
  "type": "urn:bnpl:problem:not-found",
  "title": "Not Found",
  "status": 404,
  "detail": "Cannot GET /v1/does-not-exist",
  "instance": "/v1/does-not-exist",
  "code": "NOT_FOUND",
  "requestId": "3f0c2b8e-1d7a-4c51-9a57-0d1e3c2f9b11"
}
```

Clients branch on `code`, never on `title` or `detail`. The full catalog lives
in [`src/common/errors/error-code.ts`](src/common/errors/error-code.ts).

## Architecture

A modular monolith with lightweight hexagonal modules
([ADR 0001](docs/adr/0001-modular-monolith.md)):

```
src/
  main.ts               bootstrap
  app.module.ts         root module
  app.setup.ts          HTTP surface shared by main.ts and e2e tests
  config/               environment schema (zod)
  common/
    database/           DataSource options (app + CLI), TypeORM module
    errors/             error codes, AppError, RFC 9457 filter
    logging/            pino, request id
    validation/         global ValidationPipe
  modules/
    health/             liveness & readiness probes
  migrations/           TypeORM migrations
test/
  e2e/                  app-level tests (supertest + Testcontainers)
  helpers/              test app & database bootstrap
docs/adr/               architecture decision records
```

## Tech stack

Node.js 24 LTS · TypeScript (strict) · NestJS 12 on Express · PostgreSQL 17 ·
TypeORM · zod · class-validator · pino · Terminus · Swagger · Vitest ·
Testcontainers · Docker Compose · GitHub Actions.
Tooling decisions: [ADR 0002](docs/adr/0002-nestjs-12-esm-vitest-oxlint.md).

## Getting started

Requirements: Node.js 24 (`.nvmrc`), pnpm (via `corepack enable`), Docker.

```bash
pnpm install
cp .env.example .env
docker compose up -d --wait   # PostgreSQL 17 on localhost:5433
pnpm migration:run            # release step: apply migrations
pnpm start:dev                # http://localhost:3000
```

- Swagger UI: <http://localhost:3000/docs>
- Liveness: <http://localhost:3000/health/live>
- Readiness: <http://localhost:3000/health/ready>

### Scripts

| Script | What it does |
| --- | --- |
| `pnpm start:dev` | Run with watch mode |
| `pnpm build` / `pnpm start:prod` | Compile to `dist/` / run the compiled app |
| `pnpm lint` / `pnpm format` | oxlint / Prettier |
| `pnpm test` / `pnpm test:cov` | Unit tests / with coverage |
| `pnpm test:e2e` | E2E tests (needs Docker; starts a throwaway PostgreSQL) |
| `pnpm migration:generate src/migrations/<Name>` | Generate a migration from entity changes |
| `pnpm migration:create src/migrations/<Name>` | Create an empty migration |
| `pnpm migration:run` / `pnpm migration:revert` | Apply / roll back the last migration |

### Environment

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development` \| `test` \| `production` |
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | — (required) | `postgres://user:pass@host:port/db` |
| `LOG_LEVEL` | `info` | pino level, or `silent` |
| `CORS_ORIGINS` | empty (CORS off) | Comma-separated allowed origins |

## Testing

- **Unit** (`src/**/*.spec.ts`): configuration schema, error rendering,
  validation, request id handling.
- **E2E** (`test/e2e`): boots the real `AppModule` with the production HTTP
  setup against PostgreSQL 17 in a container. It checks that readiness is 503
  while migrations are pending and 200 once they are applied, and it also checks
  the problem-details format, request id propagation, security headers and the
  OpenAPI document.

## Roadmap

- [x] Stage 0 — Project foundation
- [ ] Stage 1 — Auth (JWT), customers, merchants, admin credit lines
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
