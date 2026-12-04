# bnpl-core-api

A Buy Now, Pay Later backend that stays correct when requests are retried,
customers buy at the same time, and the payment processor times out after
charging. Built with NestJS, TypeScript, PostgreSQL and Kafka.

[![CI](https://github.com/ArielArrillaga/bnpl-core-api/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ArielArrillaga/bnpl-core-api/actions/workflows/ci.yml)
![E2E line coverage](https://img.shields.io/badge/e2e_line_coverage-%E2%89%A590%25-brightgreen)
![Node](https://img.shields.io/badge/node-24_LTS-339933?logo=node.js&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Kafka](https://img.shields.io/badge/Kafka-Redpanda-231F20?logo=apachekafka&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue)

Customers finance purchases at approved merchants in 3 or 6 installments. The
API handles credit lines, payments with retries, merchant settlements, late
fees, a double-entry ledger and daily reconciliation.

![Terminal demo: duplicate requests create one purchase, 20 simultaneous purchases respect the credit limit, a lost response is charged once, reconciliation recovers a payment, and the ledger balances](docs/demo.gif)

## What it guarantees

Each guarantee has an end-to-end test against a real PostgreSQL, and a decision
record explaining the design.

| Guarantee | Test | Decision |
| --- | --- | --- |
| If the processor charges but its response is lost, the retry **does not charge again** | [payments](test/e2e/payments.e2e-spec.ts) | [ADR 0012](docs/adr/0012-payments-retries-and-processor.md) |
| 20 simultaneous purchases with credit for 5: **exactly 5 succeed** | [purchases](test/e2e/purchases.e2e-spec.ts) | [ADR 0009](docs/adr/0009-purchase-flow-and-credit-locking.md) |
| 10 concurrent requests with one `Idempotency-Key` create **one purchase** | [idempotency](test/e2e/idempotency.e2e-spec.ts) | [ADR 0010](docs/adr/0010-idempotency-keys.md) |
| Debits always equal credits: PostgreSQL **rejects an unbalanced transaction at COMMIT**, even from hand-written SQL | [ledger](test/e2e/ledger.e2e-spec.ts) | [ADR 0011](docs/adr/0011-double-entry-ledger.md) |
| A charge we recorded as failed is **found and applied** by the reconciliation | [reconciliation](test/e2e/reconciliation.e2e-spec.ts) | [ADR 0015](docs/adr/0015-reconciliation.md) |
| A rolled-back change publishes no event, and a broker outage **loses none** | [outbox](test/e2e/outbox.e2e-spec.ts) | [ADR 0014](docs/adr/0014-transactional-outbox-and-kafka.md) |

More in [Financial correctness](docs/financial-correctness.md).

## Architecture

A modular monolith: one NestJS process serves the API and runs the background
workers. Several replicas can run at once, because the workers coordinate
through PostgreSQL.

```mermaid
flowchart LR
  clients["Customers, merchants, admins"] -->|"REST + JWT"| api
  subgraph app["bnpl-core-api (NestJS)"]
    api["HTTP API"]
    workers["Workers: payment retries, delinquency, reconciliation"]
    publisher["Outbox publisher"]
    consumer["Notifications consumer"]
  end
  api --> db[("PostgreSQL")]
  workers --> db
  publisher -->|"reads pending events"| db
  api -->|charge| processor["Payment processor (simulated)"]
  workers -->|"retry, reconcile"| processor
  publisher --> kafka[["Kafka (Redpanda)"]]
  kafka --> consumer
  consumer --> db
```

### A payment whose response is lost

The hardest case: the customer was charged, but the API never heard back.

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

Folder layout, data model, payment states and event flow:
[Architecture](docs/architecture.md).

## Run it

You need Node.js 24, pnpm (`corepack enable`) and Docker.

```bash
pnpm install
cp .env.example .env          # then set JWT_ACCESS_SECRET (openssl rand -base64 32)
docker compose up -d --wait   # PostgreSQL 17 on localhost:5433
pnpm migration:run
pnpm seed                     # demo accounts
pnpm start:dev                # http://localhost:3000/docs (Swagger)
```

To run the demo above yourself, use `pnpm demo`. It creates its own database.

To explore the API yourself, follow [`requests.http`](requests.http), a full
walkthrough for the VS Code REST Client. The demo accounts are for local use only:

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@bnpl.local` | `admin-demo-password` |
| Customer (USD 1,000 limit) | `customer@bnpl.local` | `customer-demo-password` |
| Merchant (active, 350 bps) | `merchant@bnpl.local` | `merchant-demo-password` |
| Customer with a purchase 20 days overdue | `late@bnpl.local` | `late-demo-password` |
| Customer with a payment charged but recorded as failed (reconcile today to fix it) | `ghost@bnpl.local` | `ghost-demo-password` |

Kafka is optional. Without it, events wait in the outbox. To run it, with a
console at <http://localhost:8080>:

```bash
docker compose --profile events up -d --wait
```

## Where to start reading the code

- [`money.ts`](src/common/money/money.ts): amounts as integer cents, with rounding that never loses one.
- [`purchases.service.ts`](src/modules/purchases/application/purchases.service.ts): the purchase transaction and its credit lock.
- [`payments.service.ts`](src/modules/payments/application/payments.service.ts): calling the processor outside any database transaction.
- [`posting.ts`](src/modules/ledger/domain/posting.ts): the double-entry rules, with no framework code.

## Documentation

| Document | Contents |
| --- | --- |
| [Business rules](docs/business-rules.md) | Credit, installments, commissions, late fees |
| [Financial correctness](docs/financial-correctness.md) | How each money-related risk is handled |
| [Architecture](docs/architecture.md) | Modules, data model, payment states, events |
| [API](docs/api.md) | Endpoints and error codes |
| [Security](docs/security.md) | Authentication, tokens, passwords, rate limits |
| [Testing](docs/testing.md) | What each suite covers |
| [Configuration](docs/configuration.md) | Scripts and environment variables |
| [Operations](docs/operations.md) | Docker image, shutdown, metrics, deployment |
| [Decision records](docs/adr) | 16 ADRs with the alternatives considered |

The Cloud Run and Kubernetes setups are written but have not been deployed: this
is a personal learning project, not affiliated with any company.

## License

[MIT](LICENSE)
