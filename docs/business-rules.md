# Business rules

- Every customer has a **pre-approved credit line**. It starts at 0 and an admin
  assigns the limit (credit scoring is out of scope).
- `used` is always derived as `limit - available`. Changing the limit keeps the
  amount in use; **a limit below what is already in use is rejected**
  ([ADR 0007](adr/0007-merchant-onboarding-and-credit-limits.md)).
- **Merchants** sign up themselves and stay `PENDING_APPROVAL` until an admin
  approves them with their negotiated **commission** in basis points
  (350 bps = 3.50 %).
- **Purchases**: a customer finances a purchase at an `ACTIVE` merchant in **3 or
  6 installments every 14 days**, after a **25 % down payment** (installment 0,
  due on the purchase date). Only the **financed** amount (total − down
  payment) is taken from the credit line. No interest is charged to the
  customer; the business earns the merchant's commission.
- The **commission is a snapshot**: `round_half_even(total × bps / 10000)`,
  copied onto the purchase, so renegotiated rates never rewrite past sales.
  The merchant is owed `total − commission`, guaranteed even if the customer
  defaults.
- **Delinquency**: an installment is overdue the day after its due date. When
  the oldest one is overdue **more than 3 days** (day 4), the customer is
  **blocked** (`409 CUSTOMER_BLOCKED` on purchases) and charged **one USD 5
  late fee** per block. Paying the fee and everything overdue **unblocks the
  account automatically**
  ([ADR 0013](adr/0013-delinquency-job-and-late-fees.md)).
- Blocked or closed customers cannot buy (`409 CUSTOMER_BLOCKED`).
- Due dates are calendar dates in **America/Caracas**: a purchase at 22:30
  local time (02:30 UTC next day) is dated the day the customer bought.
- **Payments** are applied by a waterfall: late fees, then the oldest overdue
  installments, then the nearest upcoming ones. Each installment paid gives
  its **principal back to the credit line** (revolving credit). Paying the
  down payment activates the purchase; paying everything marks it
  `PAID_OFF`. A payment larger than what is owed (counting payments still in
  flight) is rejected before anything is charged.
- When a purchase becomes `ACTIVE`, the merchant is owed a **settlement** of
  `total − commission`, paid whether or not the customer pays the rest.
- Every purchase is **booked in the ledger**: the customer owes the total
  (down payment included, since it is installment 0), the merchant is owed the
  total minus commission, and the commission is revenue
  ([ADR 0011](adr/0011-double-entry-ledger.md)).
- **Reconciliation**: every day is checked against the processor's records.
  A charge the processor made but we recorded as failed (its response was
  lost and the retries gave up) is **applied automatically**; anything else
  that does not add up is reported for review
  ([ADR 0015](adr/0015-reconciliation.md)).
- **Domain events** (`PurchaseCreated`, `PaymentSucceeded`, `PaymentFailed`,
  `CustomerBlocked`, `CustomerUnblocked`) are published to Kafka topics
  `bnpl.purchases`, `bnpl.payments` and `bnpl.customers`, keyed by the
  aggregate ([ADR 0014](adr/0014-transactional-outbox-and-kafka.md)).
- Amounts are integer **cents** (`bigint`), never floating point; leftover
  cents of a split go to the last installments (`1000 / 3 = 333, 333, 334`).
