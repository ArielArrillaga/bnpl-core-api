# ADR 0001 — Modular monolith with lightweight hexagonal modules

- Status: accepted
- Date: 2026-11-25

## Context

The system covers credit lines, purchases, installments, payments, merchant
settlements, a ledger and reconciliation. These areas share transactions:
a purchase reserves credit, creates installments and writes ledger entries
atomically. The team (one developer) and the load are small.

## Decision

One deployable NestJS service, split into modules with explicit boundaries
(`src/modules/*`). Inside each module, a lightweight hexagonal layout:

- `domain/` — pure rules and value objects, no Nest or TypeORM imports
- `application/` — use cases that orchestrate the domain
- `infrastructure/` — TypeORM entities and repositories, external clients
- `api/` — controllers and DTOs

Modules talk through exported providers, never through another module's tables.

## Consequences

- Cross-module invariants (credit + installments + ledger) stay in a single
  local PostgreSQL transaction: no sagas or distributed consistency needed.
- One build, one deploy, one place to debug.
- Boundaries are enforced by convention and review, not by the network. A
  module can be extracted later; domain events already go through an outbox,
  which is the seam an extraction would use.

## Alternatives considered

- **Microservices per area** — independent scaling and deploys, at the cost of
  distributed transactions (sagas/outbox everywhere), network failure modes and
  much more operational work. Not justified at this size.
- **Layered monolith without module boundaries** — simpler at first, but money
  rules leak across features and become hard to reason about.
