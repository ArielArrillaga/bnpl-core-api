# ADR 0008 — Money as integer cents, half-even rounding, exact allocation

- Status: accepted
- Date: 2026-11-25

## Context

Binary floating point cannot represent most decimal fractions
(`0.1 + 0.2 !== 0.3`). Over thousands of installments, commissions and
payments, float errors accumulate into ledger differences. Splitting an
amount into installments also has to put every cent somewhere.

## Decision

- **Storage**: `bigint` columns holding minor units (`*_cents`), plus a
  `currency char(3)` column. `pg` returns `bigint` as a string; a TypeORM
  transformer converts it to `number` and fails loudly outside the safe
  integer range (2^53 − 1 cents ≈ USD 90 trillion).
- **Money value object** (`src/common/money`): immutable `{ cents, currency }`.
  Every operation between amounts checks the currency. No arithmetic on money
  happens outside it.
- **Rates in basis points** (integers: 350 bps = 3.50 %). `percentageBps`
  multiplies in `BigInt`, so `amount × bps` is exact even past 2^53, and rounds
  **half-even** (banker's rounding): exact ties go to the even cent, so rounding
  errors cancel out instead of always going up.
- **Allocation**: `allocate(n)` returns `n` amounts that sum exactly to the
  original and differ by at most one cent. Leftover cents go to the **last**
  parts (`1000 / 3 = 333, 333, 334`), so a customer's first installments are
  never larger than the later ones.
- **Property-based tests** (fast-check) check over thousands of random inputs
  that allocation never loses or creates a cent, and that `divideHalfEven`
  always returns the nearest integer.

## Consequences

- Multi-currency (USD/VES) needs no schema change: the column is already
  there, and the value object refuses to mix currencies. Converting between
  currencies is a separate concern (exchange rate snapshots).
- Values in JSON are integers (`"totalCents": 10000`); clients format them.

## Alternatives considered

- **`numeric` + a decimal library** — exact as well, but heavier, and amounts
  arrive as strings everywhere.
- **Floats with rounding at the edges** — the classic source of one-cent
  reconciliation differences.
