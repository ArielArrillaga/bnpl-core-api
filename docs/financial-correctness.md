# Financial correctness

## Reconciliation

Once a day is over, every processor record of that day and every payment we booked as succeeded are matched by reference (each looked up on the other side whatever its date, so 23:59 vs 00:01 still matches). The processor is the truth about money: **"charged, but we recorded FAILED"** (a lost response, then exhausted retries) is **applied automatically**, in one transaction with the item that records it: waterfall, ledger posting, event. Missing on either side, different amounts and contradicting statuses are recorded for review; a charge whose debt the customer has paid since is left for a refund decision. One run per day at a time (partial unique index).

**Test: force a timeout after charging plus four 503s → FAILED; reconciliation finds it, applies it, and the next run finds both sides agreeing** ([ADR 0015](adr/0015-reconciliation.md)).

## Transactional outbox

Saving a change and publishing it to Kafka cannot be atomic (dual write), so each event is a row **inserted in the same transaction as the change**; a rolled-back purchase leaves no event. A publisher ships pending rows in order with `acks = all`, **one publisher across replicas** (advisory lock: `SKIP LOCKED` would let events of one purchase overtake each other), and retries a failed batch whole after a backoff. Delivery is at-least-once, so **consumers deduplicate**: the example consumer records `(consumer, event_id)` in the same transaction as its side effect. The request's `X-Request-Id` travels into the event and its Kafka headers.

**Tests: rollback → no event; broker outage → events wait in order; 4 concurrent publishers → each event once; against a real Redpanda: right topic, key and headers, a re-published event consumed once** ([ADR 0014](adr/0014-transactional-outbox-and-kafka.md)).

## Idempotent delinquency job

Running it twice, hourly, or on three replicas at once changes nothing the second time: only PENDING installments are marked, only ACTIVE customers are blocked (re-checked under the credit line lock), and the late fee is protected by a **partial unique index** (`UNIQUE (customer_id) WHERE status = 'PENDING'`) and booked only if its INSERT happened. One customer per transaction, credit line first. **Tests "travel in time" with a fixed clock: day 3 vs day 4, three concurrent runs → one fee** ([ADR 0013](adr/0013-delinquency-job-and-late-fees.md)).

## Payments and retries

The processor is called **outside any database transaction**: claim the attempt (short transaction, lease), call the processor, record the outcome only if the attempt still owns the payment (`attempts` as fencing token). Our payment id is the **idempotency key sent to the processor**, so retrying after an ambiguous timeout never charges twice. Transient failures retry with **exponential backoff and jitter** (1 s, 2 s, 4 s… capped at 60 s, 5 attempts); a worker claims due payments with **`FOR UPDATE SKIP LOCKED`**, so replicas never take the same one. Crashed attempts are recovered when their lease expires.

**Tests: ambiguous timeout → retried, charged exactly once; 3 concurrent workers → each payment attempted once** ([ADR 0012](adr/0012-payments-retries-and-processor.md)).

## Double-entry ledger

Each purchase is one `ledger_transaction` whose debits equal its credits (`DEBIT CUSTOMER_RECEIVABLE 100.00 / CREDIT MERCHANT_PAYABLE 96.50 / CREDIT COMMISSION_REVENUE 3.50`), written in the purchase transaction. Checked three times: in the domain before writing, by a **deferred constraint trigger at COMMIT** (even hand-written SQL cannot leave an unbalanced transaction), and by property tests. **Append-only**: triggers reject UPDATE, DELETE and TRUNCATE, and corrections are reversal postings. No stored balances, so posting never locks a shared row.

**Test: after a burst of concurrent purchases the ledger sums to exactly 0, and each receivable equals the customer's unpaid installments** ([ADR 0011](adr/0011-double-entry-ledger.md)).

## Retries (idempotency)

`POST /v1/purchases` requires an `Idempotency-Key`. The first request claims the key with `INSERT ... ON CONFLICT DO NOTHING`; a retry with the same request replays the stored response (`Idempotent-Replayed: true`), the same key with another body gets `422`, and a retry while the first is still running gets `409` with `Retry-After`. **The stored response commits in the same transaction as the purchase**, so a crash can never leave one without the other. Business rejections are replayed; validation errors and 5xx release the key.

**Test: 10 concurrent requests with one key → exactly 1 purchase** ([ADR 0010](adr/0010-idempotency-keys.md)).

## Money

An immutable `Money` value object over integer cents. Rates are basis points multiplied in `BigInt` and rounded half-even, and `allocate(n)` never loses a cent. Property-based tests (fast-check) check this over thousands of random amounts ([ADR 0008](adr/0008-money-as-integer-cents.md)).

## Concurrent purchases

One transaction: `SELECT ... FOR UPDATE` on the credit line, re-check the customer under the lock, reserve the financed amount, insert purchase + installments. One global lock order (credit line first) rules out deadlocks.

**Test: 20 simultaneous purchases against credit for exactly 5 → exactly 5 succeed, 15 get `INSUFFICIENT_CREDIT`, available ends at 0** ([ADR 0009](adr/0009-purchase-flow-and-credit-locking.md)).

## Invariants in the database

CHECK constraints keep `0 <= available <= limit`, `financed = total − down payment`, `0 <= paid <= amount` on installments, `PAID` exactly when fully paid, the commission between 0 and 10000 bps and required once a merchant is active, and the customer status consistent with `blocked_at`. They hold even for writes that bypass the code.

## Concurrency on credit

Limit changes run under `SELECT ... FOR UPDATE` on the credit line, with `@VersionColumn` as a second defence. A test fires concurrent changes and checks the amount in use is never lost.

## Race-free uniqueness

Email, document number and tax id are enforced by named unique constraints. The code inserts and maps the violation to a 409 instead of "check, then insert" (a test races 5 identical sign-ups: exactly one wins).

## Atomic multi-table writes

Registration creates user, profile and credit line in one transaction, passing the `EntityManager` explicitly ([ADR 0005](adr/0005-explicit-transaction-propagation.md)).

## Conditional state transitions

Merchant approval is one `UPDATE ... WHERE status = 'PENDING_APPROVAL'`: two concurrent approvals cannot both win.
