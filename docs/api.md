# API

Swagger UI: <http://localhost:3000/docs>. A complete walkthrough to click
through lives in [`requests.http`](../requests.http) (VS Code REST Client).

| Method & path | Who | What |
| --- | --- | --- |
| `POST /v1/auth/register/customer` | public | Sign up as a customer |
| `POST /v1/auth/register/merchant` | public | Sign up as a merchant (pending approval) |
| `POST /v1/auth/login` | public | Email + password → access & refresh token |
| `POST /v1/auth/refresh` | public | Rotate the refresh token |
| `POST /v1/auth/logout` | public | Revoke the refresh token family |
| `GET /v1/me` | any user | Profile, status and credit line / merchant data |
| `GET /v1/me/credit-line` | customer | Own credit line |
| `POST /v1/purchases` | customer | Finance a purchase (down payment + installment plan). Requires `Idempotency-Key` |
| `GET /v1/purchases/:id` | owner customer, merchant, admin | One purchase (404 for anyone else) |
| `GET /v1/me/purchases?limit=&cursor=` | customer | Own purchases, newest first, cursor-paginated |
| `GET /v1/me/installments?status=` | customer | Own installment calendar |
| `GET /v1/merchants/me/purchases` | merchant | Own sales with commission and net amount |
| `POST /v1/payments` | customer | Pay installments (waterfall). Requires `Idempotency-Key`. 201 succeeded, 202 retrying |
| `GET /v1/payments/:id` | owner customer, admin | One payment with its allocations |
| `GET /v1/me/payments` | customer | Own payments, newest first |
| `GET /v1/me/late-fees` | customer | Own late fees |
| `GET /v1/merchants/me/settlements` | merchant | What the merchant is owed and has been paid |
| `GET /v1/admin/customers?email=` | admin | Find a customer |
| `PUT /v1/admin/customers/:id/credit-line` | admin | Assign or change the limit |
| `GET /v1/admin/merchants?status=` | admin | List merchants (e.g. approval queue) |
| `POST /v1/admin/merchants/:id/approve` | admin | Approve with a commission |
| `GET /v1/admin/ledger/balances?prefix=` | admin | Balance per account + whole-ledger totals |
| `GET /v1/admin/ledger/transactions?referenceId=` | admin | Postings of one purchase, payment or settlement |
| `GET /v1/admin/settlements?status=` | admin | Settlements, e.g. the PENDING payout queue |
| `POST /v1/admin/settlements/:id/pay` | admin | Pay a merchant (simulated transfer) and book it |
| `POST /v1/admin/jobs/delinquency/run` | admin | Run the delinquency job now (it also runs hourly) |
| `POST /v1/admin/jobs/reconciliation/run` | admin | Reconcile a business day now (`{ businessDate }`, default yesterday) |
| `GET /v1/admin/reconciliation/runs` | admin | Latest reconciliation runs with their counts |
| `GET /v1/admin/reconciliation/runs/:id/items` | admin | What a run found, and what it fixed |
| `GET /health/live`, `GET /health/ready` | public | Probes (readiness: database, migrations, not shutting down) |
| `GET /metrics` | `METRICS_TOKEN` if set | Prometheus metrics |

## Errors

Every error is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)
`application/problem+json` body with a stable `code` and the request id:

```json
{
  "type": "urn:bnpl:problem:credit-limit-below-used",
  "title": "Unprocessable Entity",
  "status": 422,
  "detail": "The new limit is below the 30000 cents already in use.",
  "instance": "/v1/admin/customers/0193.../credit-line",
  "code": "CREDIT_LIMIT_BELOW_USED",
  "requestId": "3f0c2b8e-1d7a-4c51-9a57-0d1e3c2f9b11",
  "usedCents": 30000,
  "requestedLimitCents": 29999
}
```

Clients branch on `code`, never on `title` or `detail`. Each code has exactly
one HTTP status, enforced at compile time
([`error-code.ts`](../src/common/errors/error-code.ts)):

| Code | Status |
| --- | --- |
| `VALIDATION_ERROR`, `IDEMPOTENCY_KEY_MISSING` | 400 |
| `UNAUTHORIZED`, `INVALID_CREDENTIALS` | 401 |
| `FORBIDDEN` | 403 |
| `NOT_FOUND` | 404 |
| `EMAIL_ALREADY_REGISTERED`, `DOCUMENT_ALREADY_REGISTERED`, `TAX_ID_ALREADY_REGISTERED`, `INVALID_STATE_TRANSITION`, `CUSTOMER_BLOCKED`, `REQUEST_IN_PROGRESS`, `RECONCILIATION_IN_PROGRESS` | 409 |
| `CREDIT_LIMIT_BELOW_USED`, `INSUFFICIENT_CREDIT`, `INVALID_PLAN`, `MERCHANT_NOT_ACTIVE`, `IDEMPOTENCY_KEY_REUSED`, `PAYMENT_DECLINED`, `PAYMENT_EXCEEDS_BALANCE` | 422 |
| `RATE_LIMITED` | 429 |
| `INTERNAL_ERROR` | 500 |
