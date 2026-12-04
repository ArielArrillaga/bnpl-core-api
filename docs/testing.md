# Testing

```bash
pnpm test       # unit tests
pnpm test:e2e   # e2e tests (needs Docker)
```

CI runs both with coverage and fails if the e2e line coverage drops below 90 %.

## Unit tests (`src/**/*.spec.ts`)

The pure domain, with no database:

- **Money**: half-even rounding tables, BigInt-exact products, allocation.
- **Dates**: business dates across time zones and leap years, business-day
  ranges across DST.
- **Purchases and credit**: the purchase plan generator, credit reservation,
  limit changes, merchant approval.
- **Payments**: every state-machine transition, backoff bounds, the waterfall.
- **Ledger**: the chart of accounts; postings balanced for any total and
  commission rate; reversals that mirror the original.
- **Reconciliation**: the matching rules.
- **Platform**: password hashing, role guard, error rendering, validation,
  configuration, request fingerprints.

**Property-based tests** (fast-check) check that allocation and installment
plans always sum exactly to the total, for any amount.

## E2E tests (`test/e2e`)

The real `AppModule` and HTTP setup against PostgreSQL 17 in Testcontainers.
One container is shared by the whole run and each test file gets its own
database. Time-dependent tests use a fixed clock.

| Suite | What it covers |
| --- | --- |
| [auth](../test/e2e/auth.e2e-spec.ts) | Registration (including races), login without account enumeration, refresh rotation and reuse detection, logout |
| [authorization](../test/e2e/authorization.e2e-spec.ts) | Role checks, credit limit changes under concurrency, database CHECK constraints, merchant approval races |
| [purchases](../test/e2e/purchases.e2e-spec.ts) | Plan and due dates, Caracas vs UTC dates, insufficient credit, blocked customers, inactive merchants, the commission snapshot, 404s on other people's purchases, cursor pagination, **20 concurrent purchases against credit for 5** |
| [idempotency](../test/e2e/idempotency.e2e-spec.ts) | Replay, key reuse with another body, **10 concurrent requests with one key → 1 purchase**, keys per caller, stored business rejections, released validation errors, a forced failure at commit time (no purchase and no key left behind), lease takeover after a crash, expiry after 24 h |
| [ledger](../test/e2e/ledger.e2e-spec.ts) | The purchase posting, receivables equal to unpaid installments, nothing booked for rejected or replayed purchases, **the whole ledger summing to 0 after concurrent purchases**, a hand-written unbalanced transaction rejected at COMMIT, UPDATE/DELETE/TRUNCATE rejected, reversals (once only, never of a reversal) |
| [payments](../test/e2e/payments.e2e-spec.ts) | The down payment activating the purchase and creating the settlement, the waterfall across purchases, credit released by principal, pay-off, overpayment counting payments in flight, declines, retries after the backoff, **ambiguous timeouts charged exactly once**, exhausted retries, crash recovery, **three concurrent workers attempting each payment once**, settlement payout (once) |
| [delinquency](../test/e2e/delinquency.e2e-spec.ts) | Overdue the day after, **day 3 grace vs day 4 blocked**, **a second run and three concurrent runs charging one fee**, the partial unique index rejecting a second pending fee, unblocking in one payment or step by step, a new block after unblocking, every receivable equal to installments plus fees owed |
| [outbox](../test/e2e/outbox.e2e-spec.ts) | The event written in the purchase transaction with the request id, **a rolled-back change leaving no event**, events in commit order, **a broker outage keeping events pending and in order**, **four concurrent publishers sending each event once**, a redelivered event handled once |
| [kafka](../test/e2e/kafka.e2e-spec.ts) | Against a real Redpanda: topic, key and headers of a published purchase, the in-app consumer handling it, a re-published event delivered again and skipped |
| [reconciliation](../test/e2e/reconciliation.e2e-spec.ts) | With forced ambiguous timeouts: **the charge we never heard of found and applied** (with its posting and event, then matching on the next run), a charge with nowhere to go left for review, the discrepancies that need a person, payments in flight left alone, one run per day |
| [operations](../test/e2e/operations.e2e-spec.ts) | Prometheus output, latency labelled by route template (no ids, no unknown paths), attempts by outcome, gauges from the database, **readiness answering 503 after SIGTERM while requests are still served** |
| [health](../test/e2e/health.e2e-spec.ts) | Liveness, and readiness with pending migrations |
