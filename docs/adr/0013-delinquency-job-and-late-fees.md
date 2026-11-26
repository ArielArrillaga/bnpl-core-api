# ADR 0013 — Delinquency: an idempotent job, late fees and automatic unblocking

- Status: accepted
- Date: 2026-11-26

## Context

A customer who stops paying must stop getting credit, pay a late fee, and
get their account back as soon as they catch up. The job that detects this
runs unattended, can run late, twice, or on two replicas at once, and must
never charge a fee twice. "Late" is a matter of calendar days in Caracas,
not hours in UTC.

## Decision

### Rules ([`delinquency.ts`](../../src/modules/delinquency/domain/delinquency.ts))

- An installment is **overdue the day after its due date** (the business
  date in `America/Caracas`).
- The customer is **blocked when the oldest overdue installment is overdue
  more than 3 days**: due on 11-25, day 3 (11-28) is grace, day 4 (11-29)
  blocks. Configurable with `BLOCK_AFTER_DAYS`.
- Blocking charges **one USD 5.00 late fee** (`LATE_FEE_CENTS`), booked as
  `DEBIT CUSTOMER_RECEIVABLE / CREDIT LATE_FEE_REVENUE`. One fee per block:
  staying blocked for weeks does not add more.
- **Automatic unblock**: when a payment leaves nothing due before today
  unpaid and no late fee pending, the account returns to `ACTIVE` in the
  same transaction as the payment. Only blocks with reason `DELINQUENCY`
  are lifted this way; any other kind of block would need an admin.
- Payments pay the fee first (waterfall, ADR 0012), then the oldest overdue
  installments.

### Idempotent by construction

Running the job twice the same day finds nothing to do. Three concurrent
runs charge one fee (tested):

1. **Marking overdue** only touches `PENDING` / `PARTIALLY_PAID`
   installments due before today. A second run matches no rows.
2. **Blocking** re-reads the customer under the credit line lock and only
   blocks an `ACTIVE` customer.
3. **The fee** is inserted with `ON CONFLICT DO NOTHING` against a **partial
   unique index**: `UNIQUE (customer_id) WHERE status = 'PENDING'`. It is
   booked in the ledger only if the INSERT actually happened. Even a
   hand-written INSERT cannot create a second pending fee (tested).

The job works **one customer per transaction**, in the global lock order
(credit line first, ADR 0009). That keeps transactions short, means one
failing customer does not roll back the others, and rules out deadlocks
with payments for the same customer.

### Scheduling

It runs at boot and then hourly (`DELINQUENCY_JOB_INTERVAL_MS`), not once a
day at a fixed time. Because it is idempotent, frequent runs cost one cheap
query when there is nothing to do, and the first run after midnight in
Caracas catches the new overdue installments, even after downtime. The
candidate query uses the `(status, due_date)` index. Admins can also run it
on demand: `POST /v1/admin/jobs/delinquency/run`. That is how demos and
tests "travel in time", together with the injectable `Clock`.

## Consequences

- A test suite with a fixed clock covers day 3 vs day 4, a second run, three
  concurrent runs, the partial unique index, unblocking in one payment or
  in steps (fee paid but installment still overdue: still blocked), and a
  second delinquency after unblocking (a new block and a new fee).
- Customer receivables now equal unpaid installments plus pending fees; a
  test checks it for every customer.
- Not yet: write-offs after N days (R5: `DEBIT BAD_DEBT_EXPENSE / CREDIT
  CUSTOMER_RECEIVABLE`), waiving fees (`WAIVED` is already a valid status),
  and expiring purchases whose down payment never arrives (R2).

## Alternatives considered

- **A cron at 00:05** — a missed run (deploy, crash) waits a whole day, and
  "00:05 in which time zone" becomes a recurring bug. An idempotent job on a
  short interval has neither problem.
- **One transaction for the whole run** — holds locks on every delinquent
  customer at once, and one failure undoes everything.
- **Advisory lock so only one replica runs** — not needed for correctness
  here, since the per-customer lock and the unique index already make
  concurrent runs safe. It would only save some duplicate work.
