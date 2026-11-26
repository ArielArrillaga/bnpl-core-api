# ADR 0010 — Idempotency keys for operations that move money

- Status: accepted
- Date: 2026-11-26

## Context

Mobile clients on unreliable networks retry. A `POST /v1/purchases` whose
response is lost in transit is sent again, and without protection the customer
buys twice and pays twice. The server cannot tell a retry from a second
purchase unless the client says so.

## Decision

Every `POST` that moves money requires an `Idempotency-Key` header: a UUID the
client generates once per operation and reuses on every retry (the pattern
Stripe popularised, standardised in the IETF `Idempotency-Key` draft). A route
opts in with `@Idempotent()`; a global interceptor does the rest.

Keys live in `idempotency_keys`, unique on `(user_id, scope, key)`. The scope
is the route (`POST /v1/purchases`), so keys never collide across callers or
endpoints. A **fingerprint** (SHA-256 of method, path and the body with keys
sorted) defines "the same request".

The interceptor claims the key with `INSERT ... ON CONFLICT DO NOTHING`. Only
one concurrent INSERT wins; the others read the existing row:

| Existing row | Answer |
| --- | --- |
| none | claim it (`IN_PROGRESS`), run the handler |
| different fingerprint | `422 IDEMPOTENCY_KEY_REUSED` |
| `COMPLETED` | replay the stored status and body, `Idempotent-Replayed: true` |
| `IN_PROGRESS`, lease alive | `409 REQUEST_IN_PROGRESS`, `Retry-After: 1` |
| `IN_PROGRESS`, lease expired | take it over and run the handler |
| past `expires_at` (24 h) | forget it and start afresh |

**The stored response commits in the business transaction.** The handler
completes the key from inside the purchase transaction (`beforeCommit`). The
purchase and its stored response commit together or not at all, so there is
never a purchase whose key is still `IN_PROGRESS`, nor a key that answers for a
purchase that was rolled back. A test forces the completion to fail at commit
time and checks that no purchase, no reserved credit and no key are left.

That atomicity is also what makes **lease takeover** safe. A key still
`IN_PROGRESS` after its lease (30 s) means its owner died before committing,
so its effects do not exist and a retry may run the operation. Every write
on the key is conditioned on a `lease_id` fencing token. If a slow owner
outlives its lease and another request takes over, the slow one's completion
matches no row and its whole transaction rolls back.

**What is stored on failure:**

- **Business rejections** (4xx from the operation, e.g. `INSUFFICIENT_CREDIT`,
  `INVALID_PLAN`, `CUSTOMER_BLOCKED`): stored and replayed. A key names one
  attempt and that attempt was declined, so a later retry returns the same
  answer even if it would now succeed. A new attempt needs a new key. The
  rejection is stored after the rollback; it has no effects to be
  inconsistent with.
- **Validation errors**: not stored, the key is released. The request never
  ran, and a corrected body may reuse the key.
- **5xx and crashes**: not stored, the key is released so the retry really
  retries. If even the release fails, the lease expires on its own.

Guards run before interceptors, so unauthenticated, forbidden and rate-limited
requests never touch a key.

## Consequences

- Retries are safe end to end: a test fires ten concurrent requests with one
  key and exactly one purchase is created. The others are replayed or told to
  retry.
- One extra INSERT and one UPDATE per idempotent request, both on a unique
  index.
- Replayed error bodies are rebuilt from the stored code, detail and
  extensions, so they carry the retry's own `requestId`. Replayed success
  bodies are returned as stored (`jsonb`: same content, key order not
  preserved).
- Expired rows are reused on demand. A purge job (`DELETE ... WHERE
  expires_at < now()`) belongs with the scheduled jobs of Stage 6.

## Alternatives considered

- **Unique constraint on a business column** (e.g. `purchases.idempotency_key`)
  — prevents the duplicate but cannot replay the original response, and has to
  be repeated for every table.
- **Store the response after the business transaction commits** — simpler,
  but a crash between the two commits leaves a purchase whose key is still
  `IN_PROGRESS`. Taking that key over would buy twice; never taking it over
  would block the key forever.
- **Holding a row lock on the key for the whole request** — concurrent
  retries would wait instead of getting a fast 409, holding connections for
  the duration of the operation.
- **Redis** — another moving part, and the stored response could not share a
  transaction with the purchase.
