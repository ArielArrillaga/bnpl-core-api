# ADR 0012 — Payments: processor calls, retries and failure states

- Status: accepted
- Date: 2026-11-26

## Context

Customers pay installments through an external processor. It answers in
four ways: approved, declined (definitive), unavailable (transient: nothing
was charged) and, the dangerous one, a **timeout after charging**, where the
money moved but we never heard back. Retrying blindly charges twice; not
retrying loses a payment the customer already made. Mobile top-up providers
behave the same way.

## Decision

### Never hold a transaction across the network

Each attempt has three steps:

1. **Claim** (short transaction): `CREATED | REQUIRES_RETRY | expired
   PROCESSING -> PROCESSING`, `attempts + 1`, and a lease in
   `next_attempt_at` (30 s). It is one conditional UPDATE, so of a request
   and a worker racing for the same payment only one gets the attempt.
2. **Call the processor**, holding no locks, with **our payment id as the
   processor-side idempotency key**. The processor deduplicates it, so
   repeating a charge returns the first result and moves money once.
3. **Record the outcome** (second transaction), only if this attempt still
   owns the payment: `status = PROCESSING AND attempts = <ours>`. `attempts`
   is the fencing token. A slow attempt that lost its lease records nothing,
   and the newer attempt gets the same answer from the processor.

A crash at any point leaves the payment `PROCESSING` with a lease that
expires, and the worker attempts it again. Ambiguous timeouts are handled the
same way as crashes: retry with the same reference.

### State machine ([`payment-status.ts`](../../src/modules/payments/domain/payment-status.ts))

```
CREATED -> PROCESSING -> SUCCEEDED -> REVERSED
                      -> FAILED            (declined, or retries exhausted)
                      -> REQUIRES_RETRY -> PROCESSING ...
                      -> PROCESSING        (lease expired: crash recovery)
```

A pure function validates transitions; a test covers all 36 pairs. CHECK
constraints tie the status to its data: only in-flight payments have a
`next_attempt_at`, and only succeeded ones have `succeeded_at` and a
`processor_reference`.

### Retries

- **Exponential backoff with equal jitter**: retry *n* waits between half
  and all of `min(60 s, 1 s × 2^(n-1))`. The jitter keeps payments that
  failed together from retrying in lockstep.
- **Five attempts** at most, then `FAILED` with `RETRIES_EXHAUSTED`. Stage 7
  turns this into a `PaymentFailed` event for alerting.
- A worker polls every 2 s and claims due payments with
  `SELECT ... FOR UPDATE SKIP LOCKED`. Every replica can run it, and no
  payment is attempted by two workers at once (tested with three concurrent
  workers). It claims in one short transaction and calls the processor
  afterwards, so row locks are never held during network calls.
- Unknown processor errors are treated as transient. Retrying is safe, and
  the attempt budget bounds it.

### Applying a payment

On success, in one transaction, in the global lock order (credit line,
installments, purchases, payment):

- **Waterfall** ([`waterfall.ts`](../../src/modules/payments/domain/waterfall.ts)):
  late fees first (Stage 6), then installments by due date. Overdue
  installments always fall due before upcoming ones, so a single ordering by
  due date covers "oldest overdue, then nearest upcoming". Partial payments
  leave an installment `PARTIALLY_PAID`. The allocations are stored.
- **Credit is released** by the principal paid (installments 1..n). The down
  payment never reserved credit, so it releases none.
- **Purchase status**: down payment paid -> `ACTIVE`, which creates the
  **merchant settlement** (`net = total - commission`, guaranteed whatever
  the customer does next); everything paid -> `PAID_OFF`.
- **Ledger**: `DEBIT CASH_CLEARING / CREDIT CUSTOMER_RECEIVABLE`.

### Overpayment

A payment above what is owed is rejected (`422 PAYMENT_EXCEEDS_BALANCE`)
before anything is charged. The check runs under the credit line lock and
subtracts payments **still in flight**, so two concurrent payments cannot
add up to more than the debt. Without that, the second payment would be
charged and then have nothing to apply to.

### HTTP

`POST /v1/payments` requires an `Idempotency-Key` and makes the first
attempt inline. It answers `201` if that attempt succeeded, and `202` with
`Location: /v1/payments/:id` if a retry is pending; the client polls. A
declined or failed payment answers `422 PAYMENT_DECLINED`, carrying the
`paymentId`. The idempotent response stored for a `202` stays a `202`:
current state is read from `GET /v1/payments/:id`. The payments table also
has `UNIQUE (customer_id, idempotency_key)`. If a request crashes and its
key is taken over by a retry, the retry finds the payment it already
created instead of creating a second one.

### Settlements

Paying a merchant is an admin action here (`POST /v1/admin/settlements/:id/pay`;
the bank transfer is simulated). It is one conditional UPDATE `PENDING ->
PAID` plus `DEBIT MERCHANT_PAYABLE / CREDIT CASH_CLEARING`. `CASH_CLEARING`
can go negative when a merchant is paid before the customer finishes paying:
that is the business funding the guarantee. A real system would have a
separate funding account.

## Consequences

- A customer is charged at most once per payment, whatever fails. Tests
  cover declines, transient failures, ambiguous timeouts (charge count
  stays 1), exhausted retries, crashed attempts and concurrent workers.
- Payments in flight block that amount from other payments until they
  settle or fail.
- The simulated processor lives in its own module behind the
  `PaymentProcessor` port. Its `processor_transactions` table is "their"
  truth, which Stage 7 reconciles against our payments.
- Not yet: expiring purchases whose down payment never arrives (R2), and
  reversals or refunds of payments. The `REVERSED` status and the ledger's
  reversal postings are in place for them.

## Alternatives considered

- **Calling the processor inside the business transaction** — holds row
  locks and a connection for the duration of a network call, and a commit
  failure after a successful charge loses the payment anyway.
- **Treating timeouts as failures** — loses money the customer paid. Asking
  the processor for the status first only helps if it supports lookups;
  retrying with the same idempotency key works with any idempotent processor.
- **A message queue for retries** — another moving part. The payments table
  is already the durable queue, and `SKIP LOCKED` makes it safe to consume
  concurrently.
