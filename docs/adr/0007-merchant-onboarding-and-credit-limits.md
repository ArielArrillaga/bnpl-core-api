# ADR 0007 — Merchant onboarding with approval; credit limits never drop below use

- Status: accepted
- Date: 2026-11-25

## Context

Merchants pay the company a commission (merchant discount rate) on every sale
in exchange for promotion and guaranteed payment. That rate is a commercial
agreement, not something the merchant picks. Separately, an admin can change a
customer's credit limit at any time, including while credit is in use.

## Decision

**Merchants** sign up themselves (`POST /v1/auth/register/merchant`) and start
as `PENDING_APPROVAL` with no commission. An admin approves them with the
negotiated `commissionBps` (`POST /v1/admin/merchants/:id/approve`), which
moves them to `ACTIVE`. The database enforces this:
`status = 'PENDING_APPROVAL' OR (commission_bps IS NOT NULL AND approved_at IS NOT NULL)`.
Approval is one conditional `UPDATE ... WHERE status = 'PENDING_APPROVAL'`, so
two concurrent approvals cannot both win.

**Credit limits**: `used` is never stored; it is always `limit - available`.
Changing the limit keeps `used` constant (`available = newLimit - used`). A
new limit below the amount in use is **rejected** with
`422 CREDIT_LIMIT_BELOW_USED`. Clamping `available` to 0 would break
`used = limit - available` and lose track of the debt. The change runs under
`SELECT ... FOR UPDATE`, and CHECK constraints keep
`0 <= available <= limit` even for writes that bypass the code.

## Consequences

- No merchant can sell without an agreed commission; purchases (Stage 2) will
  copy the commission onto each purchase as a snapshot.
- To reduce a customer's exposure below current use, an admin has to wait for
  repayments, or a future "freeze line" feature is needed. Both are explicit
  decisions rather than silent data changes.

## Alternatives considered

- **Admin-only merchant creation** — simpler, but less realistic for a
  partner network that grows through sign-ups.
- **Clamp available to 0 when lowering the limit** — never fails, but
  corrupts the derived `used` amount.
