# ADR 0011 — Double-entry ledger

- Status: accepted
- Date: 2026-11-26

## Context

Balances held in mutable columns (`available_cents`, `paid_cents`) say where
money is now, but not how it got there. Finance needs to know what is owed to
whom, what has been earned, and an audit trail that cannot be quietly edited.
Single-entry bookkeeping, one signed amount per event, cannot catch a posting
that moves money out of one place without moving it into another.

## Decision

Every business event that changes who owes what is booked as one
`ledger_transaction` with at least two `ledger_entries`. **Debits equal credits
in every transaction**, so the whole ledger always sums to zero.

**Chart of accounts** ([`chart-of-accounts.ts`](../../src/modules/ledger/domain/chart-of-accounts.ts)):

| Account | Type | Meaning |
| --- | --- | --- |
| `CUSTOMER_RECEIVABLE:<customerId>` | asset | What the customer owes us |
| `MERCHANT_PAYABLE:<merchantId>` | liability | What we owe the merchant |
| `CASH_CLEARING` | asset | Collected and not yet paid out (Stage 5) |
| `COMMISSION_REVENUE` | revenue | Our commission |
| `LATE_FEE_REVENUE` | revenue | Late fees (Stage 6) |
| `BAD_DEBT_EXPENSE` | expense | Written-off receivables (Stage 6) |

Per-party accounts carry the party id in the code, so one account's balance
answers "how much does this customer owe?". Accounts are created on first use
with `INSERT ... ON CONFLICT DO NOTHING`, in sorted code order so two
first-time postings cannot deadlock.

**Purchase posting.** USD 100.00 at 3.50 %:

```
DEBIT  CUSTOMER_RECEIVABLE:c   100.00
CREDIT MERCHANT_PAYABLE:m       96.50
CREDIT COMMISSION_REVENUE        3.50
```

The customer owes the **whole total**, not total minus down payment. In this
system the down payment is installment 0, still to be collected when the
purchase is created (`PENDING_DOWN_PAYMENT`). Debiting cash at purchase time,
as the project brief sketches it, would book money that has not arrived. When
the down payment is collected (Stage 5) it is an ordinary payment:
`DEBIT CASH_CLEARING / CREDIT CUSTOMER_RECEIVABLE`. With this rule a
receivable always equals the customer's unpaid installments, and a test checks
it.

The posting is written **inside the purchase transaction** (ADR 0005), after
the credit-line lock. A rejected purchase books nothing, and an idempotent
replay books nothing again.

**Three layers enforce the invariant:**

1. The domain (`assertBalanced`) checks every posting before writing: at least
   two lines, positive amounts, one currency, known accounts, debits equal to
   credits. A property test runs it over random totals and commission rates.
2. A **deferred constraint trigger** (`DEFERRABLE INITIALLY DEFERRED`) checks
   each transaction **at COMMIT**, so even a hand-written `INSERT` cannot leave
   an unbalanced transaction behind. Deferral lets the entries be inserted one
   by one within the transaction.
3. **Append-only**: triggers reject `UPDATE`, `DELETE` and `TRUNCATE` on all
   ledger tables. Mistakes are corrected with a **reversal**, the mirror
   posting (`REVERSAL`, referencing the original). `UNIQUE (kind,
   reference_id)` means a purchase is posted once and a transaction is
   reversed at most once.

**No stored balances.** Balances are `SUM`s over entries. Posting only
inserts, so a busy account like `COMMISSION_REVENUE` is never a row every
purchase has to lock.

## Consequences

- `GET /v1/admin/ledger/balances` reports each account in its natural sign
  (positive receivables, positive revenue) plus whole-ledger totals, which are
  always equal. `GET /v1/admin/ledger/transactions?referenceId=` shows the
  postings of one purchase.
- Balance queries scan entries. Fine at this scale. At volume, add periodic
  balance snapshots (closing balances per account and day) and sum only the
  entries since the last snapshot.
- Triggers block `UPDATE`/`DELETE` for everyone, including the application's
  own role. In production, the app would additionally run as a role without
  `UPDATE`/`DELETE` grants on ledger tables, with migrations run by the owner.
- One currency per transaction for now (USD). Multi-currency postings would
  need FX accounts.

## Alternatives considered

- **Running balance column on `ledger_accounts`** — O(1) reads, but every
  purchase would `UPDATE` the same `COMMISSION_REVENUE` row: a global hot spot
  serializing all purchases.
- **Signed amounts instead of debit/credit** — equivalent mathematically, but
  debit/credit with natural-sign balances is what finance reads and reconciles.
- **Immediate (non-deferred) checks** — would reject a transaction as soon as
  its first entry is inserted.
