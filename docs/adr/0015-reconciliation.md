# ADR 0015 — Daily reconciliation against the processor

- Status: accepted
- Date: 2026-11-26

## Context

Retries with the same reference (ADR 0012) settle most ambiguous timeouts:
the processor deduplicates the charge and the retry learns the result. But
not all of them. If the processor charges, the response is lost, and every
retry then finds it unavailable, we give up and record the payment as
`FAILED`, while the customer's money did move. Our books and the
processor's disagree, and nothing in the request path can notice.

The processor's records are the source of truth about money that moved.

## Decision

A job compares one business day of the processor's records with ours
([`ReconciliationService`](../../src/modules/reconciliation/application/reconciliation.service.ts)).

**What is compared.** Every processor record created that day (the "daily
report", `PaymentProcessor.listTransactions`) and every payment we booked as
`SUCCEEDED` that day. Each reference is then looked up on the other side
whatever its date, so a charge at 23:59 booked at 00:01 still matches. The
day is a calendar day in `America/Caracas`, turned into `[from, to)` instants
(`businessDayRange`, which also handles DST for other zones).

**What it finds** ([`reconcile`](../../src/modules/reconciliation/domain/reconciliation.ts), a pure function):

| Processor | Ours | Result |
| --- | --- | --- |
| charged | `SUCCEEDED` | match |
| declined | `FAILED` | match |
| charged | `FAILED` | `MISSING_IN_LEDGER`, **fixed automatically** |
| charged | no payment with that reference | `MISSING_IN_LEDGER`, for review |
| nothing | `SUCCEEDED` | `MISSING_IN_PROCESSOR`, for review |
| different amount or currency | any | `AMOUNT_MISMATCH`, for review |
| declined | `SUCCEEDED` | `STATUS_MISMATCH`, for review |
| anything | still in flight | skipped: the retry worker settles it |

**The automatic fix.** For "charged but we gave up", the payment is applied
as if the processor had answered: waterfall, installments, late fees,
credit released, settlement, ledger posting, unblocking, and a
`PaymentSucceeded` event with `source: RECONCILIATION`. `FAILED →
SUCCEEDED` is a transition only reconciliation makes. It runs in one
transaction, together with the item that records it, under the usual locks
(credit line first, then the payment row). An item marked resolved
therefore always means the payment was applied. The ledger's
`UNIQUE (kind, reference_id)` makes applying it twice impossible.

If the customer has paid the debt since (believing the payment failed), the
charge has nowhere to go: the waterfall refuses to overpay, and the item is
left unresolved with a note. A refund is a person's decision.

**Runs.** `reconciliation_runs` keeps the counts of each run, and
`reconciliation_items` each discrepancy with its details and resolution. A
partial unique index allows one `RUNNING` run per day, so two replicas
cannot race to fix the same payments (the second gets
`409 RECONCILIATION_IN_PROGRESS`). A run can be repeated: what an earlier
run fixed matches the next time, and what needs a person is reported again
until someone deals with it.

**Schedule.** At boot and hourly, it checks whether yesterday has a
completed run and starts one if not. Admins can run any day:
`POST /v1/admin/jobs/reconciliation/run`, then
`GET /v1/admin/reconciliation/runs` and `/runs/:id/items`.

**The simulator** now decides failures per call, retries included, as a real
processor would: a reference charged once returns its recorded result, but
the call can still time out or find the processor unavailable. That is what
makes "charged but we gave up" possible, and testable.

## Consequences

- E2E force the worst case (timeout after charging, then four 503s, five
  attempts): reconciliation finds it, applies it with its ledger posting and
  event, and the next run finds the books agreeing. Also: the charge with
  nowhere to go, the four manual kinds, payments in flight left alone, other
  days empty, the admin API, one run per day.
- A seeded demo customer (`ghost@bnpl.local`) has such a payment, so the fix
  can be watched through the API.
- Not done: resolving items by hand through the API (and refunds), and
  fetching the report from a real processor (a file download or an API with
  pagination, behind the same port).

## Alternatives considered

- **Ask the processor about every FAILED payment right away** (a status
  query) — useful as a complement, and the port could add it, but it fails
  for the same reason the retries did while the processor is down. The
  daily comparison also catches what a status query cannot: amounts that
  differ, charges we never issued.
- **Never give up on ambiguous payments** (retry forever) — keeps the
  customer's balance "in flight" indefinitely and still needs a backstop.
