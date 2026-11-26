# ADR 0009 — Purchase flow: pessimistic locking on the credit line

- Status: accepted
- Date: 2026-11-25

## Context

A customer can fire several purchases at once (double taps, retries, several
devices), and the service runs on several replicas. Together they must never
use more than the available credit. Node has no `synchronized`, and an
in-memory lock would only protect one replica, so the coordination has to
happen in the database.

## Decision

A purchase runs in one transaction with READ COMMITTED (PostgreSQL's default):

1. Outside the transaction: load the merchant (must be `ACTIVE`) and build the
   plan. This step is pure and holds no locks.
2. `SELECT ... FOR UPDATE` on the customer's `credit_lines` row. Concurrent
   purchases of the same customer queue here; other customers are unaffected.
3. Re-read the customer's status under that lock. Whatever blocks a customer
   (the Stage 6 delinquency job) takes the same lock first, so a purchase
   cannot slip through just after a block.
4. Reserve the **financed** amount (total − down payment), then insert the
   purchase and its installments. Commit.

**Lock order**: every flow that moves credit locks the credit line first,
before purchases or installments. With one global order, two transactions can
never wait on each other in a cycle, so there are no deadlocks.

**Defence in depth**: CHECK constraints (`0 <= available <= limit`) reject an
impossible state even if a code path forgets the lock, and `@VersionColumn`
turns a lost update into a failure.

**Plan rules**: the down payment (default 25 %) is installment 0, due on the
purchase date; financed installments follow every 14 days. Dates are calendar
dates in `America/Caracas`, so a purchase at 22:30 in Caracas (02:30 UTC the
next day) is dated the day the customer actually bought. The merchant's
commission is copied onto the purchase (snapshot), so renegotiating the rate
never rewrites past sales.

The test fires 20 simultaneous purchases against credit for exactly five:
exactly 5 succeed, 15 get `INSUFFICIENT_CREDIT`, and available credit ends at
0.

## Consequences

- Purchases of one customer are serialized. That is the desired behaviour,
  and the lock is held for a few milliseconds.
- No retry loop is needed, unlike with SERIALIZABLE, where serialization
  failures must be retried.

## Alternatives considered

- **SERIALIZABLE isolation** — correct, but every conflicting transaction
  aborts and has to be retried, and the cost applies to every query. It is
  worth it for complex invariants across many rows; this one lives in a single
  row.
- **Optimistic locking only** (`version` check + retry) — fine under low
  contention. Under a burst like the test above, most attempts fail and retry.
- **Conditional UPDATE** (`SET available = available - x WHERE available >= x`)
  — lock-free and correct for the balance alone, but the customer status
  re-check and future ledger writes need the row held for the whole
  transaction anyway.
