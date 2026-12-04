# Architecture

A modular monolith with lightweight hexagonal modules
([ADR 0001](adr/0001-modular-monolith.md)). Inside a module, `domain/`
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

## Data model

### Accounts, credit and purchases

```mermaid
erDiagram
  users ||--o| customers : "has profile"
  users ||--o| merchants : "has profile"
  users ||--o{ refresh_tokens : "signs in"
  customers ||--|| credit_lines : owns
  customers ||--o{ purchases : makes
  merchants ||--o{ purchases : sells
  purchases ||--|{ installments : "paid in"
  users {
    uuid id PK
    varchar email UK
    varchar role
  }
  purchases {
    uuid id PK
    bigint total_cents
    bigint down_payment_cents
    bigint financed_cents
    int commission_bps
    bigint commission_cents
    varchar status
  }
  installments {
    uuid id PK
    uuid purchase_id FK
    smallint number
    bigint amount_cents
    bigint paid_cents
    date due_date
    varchar status
  }
  customers {
    uuid id PK
    uuid user_id UK
    varchar document_number UK
    varchar status
  }
  merchants {
    uuid id PK
    uuid user_id UK
    varchar tax_id UK
    int commission_bps
    varchar status
  }
  credit_lines {
    uuid id PK
    uuid customer_id UK
    bigint limit_cents
    bigint available_cents
    int version
  }
  refresh_tokens {
    uuid id PK
    uuid family_id
    char token_hash UK
    timestamptz revoked_at
  }
```

### Payments, settlements and late fees

```mermaid
erDiagram
  customers ||--o{ payments : pays
  payments ||--o{ payment_allocations : "applied to"
  installments ||--o{ payment_allocations : receives
  purchases ||--o| merchant_settlements : "owes merchant"
  payments {
    uuid id PK
    bigint amount_cents
    varchar status
    int attempts
    timestamptz next_attempt_at
    varchar processor_reference UK
    varchar idempotency_key
  }
  payment_allocations {
    uuid id PK
    uuid payment_id FK
    varchar target_type
    uuid target_id
    bigint amount_cents
  }
  merchant_settlements {
    uuid id PK
    uuid purchase_id UK
    bigint gross_cents
    bigint commission_cents
    bigint net_cents
    varchar status
  }
  processor_transactions {
    uuid id PK
    varchar reference UK
    bigint amount_cents
    varchar status
  }
  customers ||--o{ late_fees : "charged when blocked"
  late_fees {
    uuid id PK
    uuid customer_id "UK where PENDING"
    bigint amount_cents
    bigint paid_cents
    varchar status
    date charged_on
  }
```

### Ledger

```mermaid
erDiagram
  ledger_transactions ||--|{ ledger_entries : "debits = credits"
  ledger_accounts ||--o{ ledger_entries : "posted to"
  ledger_transactions {
    uuid id PK
    varchar kind
    uuid reference_id
    varchar description
  }
  ledger_entries {
    uuid id PK
    uuid transaction_id FK
    uuid account_id FK
    varchar direction
    bigint amount_cents
  }
  ledger_accounts {
    uuid id PK
    varchar code UK
    varchar type
  }
```

### Idempotency, events and reconciliation

```mermaid
erDiagram
  users ||--o{ idempotency_keys : retries
  idempotency_keys {
    uuid id PK
    uuid user_id
    varchar scope
    varchar key
    char request_hash
    varchar status
    jsonb response_body
    uuid lease_id
  }
  outbox_events {
    uuid id PK
    varchar event_type
    varchar topic
    uuid aggregate_id
    jsonb payload
    varchar correlation_id
    timestamptz published_at "pending: partial index"
  }
  processed_events {
    varchar consumer PK
    uuid event_id PK
  }
  reconciliation_runs ||--o{ reconciliation_items : finds
  reconciliation_runs {
    uuid id PK
    date business_date "UK where RUNNING"
    varchar status
    int matched
    int discrepancies
    int auto_resolved
  }
  reconciliation_items {
    uuid id PK
    uuid run_id FK
    varchar type
    uuid payment_id
    varchar reference
    jsonb details
    boolean resolved
    varchar resolution
  }
```

## Payment lifecycle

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

## Events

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
