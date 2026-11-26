# ADR 0005 — Explicit transaction propagation with EntityManager

- Status: accepted
- Date: 2026-11-25

## Context

NestJS has no `@Transactional`. Registering a customer writes to three tables
owned by three modules (users, customers, credit) and must be atomic.
TypeORM's injected repositories do not take part in a transaction opened
elsewhere: they use another pooled connection.

## Decision

The use case opens the transaction (`dataSource.transaction(async (manager) => ...)`)
and passes the `EntityManager` explicitly to every service method that must
join it (`users.create(manager, ...)`, `customers.create(manager, ...)`).
Methods that require a caller's transaction take `manager` as their first
parameter, so the signature shows it.

## Consequences

- What runs inside a transaction is visible in the code, and easy to review
  in a codebase where money moves.
- A forgotten `manager` cannot silently commit outside the transaction: the
  method does not compile without it.
- Slightly more verbose signatures.
- Slow work (password hashing, HTTP calls) is done before the transaction
  opens, so transactions stay short and do not hold pooled connections or
  locks.

## Alternatives considered

- **`typeorm-transactional` / `nestjs-cls` (AsyncLocalStorage)** — gives a
  `@Transactional()` decorator like Spring's, but propagation becomes implicit.
  A good option once the team wants it; revisit if signatures get noisy.
- **One repository per transaction via `QueryRunner`** — more manual
  connection handling for no benefit here.
