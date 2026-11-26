# ADR 0014 — Domain events through a transactional outbox to Kafka

- Status: accepted
- Date: 2026-11-26

## Context

Other systems want to know when a purchase is approved, a payment goes
through or a customer is blocked: notifications, analytics, risk. Saving
the change in PostgreSQL and publishing it to Kafka are two writes to two
systems, and no transaction spans both (the dual-write problem):

- publish, then commit: the commit fails, and consumers heard of a purchase
  that does not exist;
- commit, then publish: the process dies in between, and the event is lost.

## Decision

### The outbox

The event is a row in `outbox_events`, inserted **in the same transaction**
as the change it describes ([`OutboxService.add`](../../src/modules/outbox/application/outbox.service.ts)
takes the caller's `EntityManager`, like everything else that must commit
together, ADR 0005). The purchase and its `PurchaseCreated` commit
together or not at all. A test checks that a rolled-back transaction leaves
no event behind.

| Event | Topic | Written by |
| --- | --- | --- |
| `PurchaseCreated` | `bnpl.purchases` | purchase transaction |
| `PaymentSucceeded` | `bnpl.payments` | payment outcome transaction, or reconciliation (`source: RECONCILIATION`) |
| `PaymentFailed` | `bnpl.payments` | declined, or retries exhausted |
| `CustomerBlocked` | `bnpl.customers` | delinquency job (with the late fee) |
| `CustomerUnblocked` | `bnpl.customers` | the payment that settles the debt |

Payloads carry ids and amounts, never personal data. The message key is the
aggregate id, so Kafka keeps the events of one purchase, payment or
customer in order within a partition. The envelope carries an `eventId`
(the outbox row id) and the `correlationId` of the HTTP request that caused
it (`X-Request-Id`, kept in an `AsyncLocalStorage` context: Spring's MDC),
which also travels as a Kafka header.

### The publisher

[`OutboxPublisher`](../../src/modules/outbox/application/outbox.publisher.ts)
runs every second: it reads pending rows in id order (UUID v7, so creation
order), sends them as one batch with `acks = all`, and marks them
`published_at` in the same transaction.

- **One publisher at a time**, across replicas, through a transaction-scoped
  advisory lock (`pg_try_advisory_xact_lock`). The spec suggested
  `FOR UPDATE SKIP LOCKED`, which lets replicas publish in parallel, but then
  two events of one purchase can be sent by different replicas and overtake
  each other. One ordered stream is worth more here than the throughput.
- **A failed batch is retried whole and in order** (`attempts` and
  `last_error` record it), after an in-memory backoff that grows while the
  broker stays down. There is no per-row retry schedule on purpose: it would
  let newer events jump ahead of a stuck one.
- **Order within an aggregate holds** because every change to one aggregate
  takes the same row lock (the credit line, the payment row) until its
  transaction commits, so its events are created in commit order.

### Delivery is at-least-once

A crash between Kafka's ack and our commit publishes the batch again, and
kafkajs may resend after a lost ack. So consumers must be idempotent. The
example consumer ([`NotificationsHandler`](../../src/modules/notifications/application/notifications.handler.ts))
inserts `(consumer, event_id)` into `processed_events` **in the same
transaction as its side effect**; a redelivered event hits the primary key
and is skipped. The Kafka offset is committed after the handler returns, so
a consumer crash also means redelivery, never loss.

Not kafkajs's idempotent producer: it demands unlimited retries, which would
hang a publisher pass while the broker is down. With consumers deduplicating
anyway it would only save some duplicates. One request in flight per broker
keeps internal retries from reordering a partition.

### Local setup

Redpanda (Kafka API compatible, a single binary, ~110 MB of RAM here) and
Redpanda Console run in the compose profile `events`:
`docker compose --profile events up -d`. Without `KAFKA_BROKERS` the app
still writes events to the outbox and they wait there; the rest of the app
does not depend on the broker being up. Topics are created at startup with
3 partitions before anything produces or subscribes.

kafkajs is pure JavaScript (no native build on any OS) but in maintenance
mode; `@confluentinc/kafka-javascript` offers a compatible API on
librdkafka if it ever needs replacing. Only the adapter would change: the
rest of the code depends on the `EventPublisher` port.

## Consequences

- E2E without a broker cover the outbox (same transaction, rollback,
  correlation id, order, outage and recovery, concurrent publishers) and
  consumer dedup. One suite runs a real Redpanda in Testcontainers: the
  message lands on the right topic with the right key and headers, the
  in-app consumer handles it once, and a re-published event is delivered
  again and skipped.
- Published rows stay in the table. A real deployment would delete them
  after some days (a partial index keeps the pending ones cheap to find).
- Not done: a dead-letter topic for messages a consumer cannot parse (they
  are logged and skipped), and schemas in a registry (the envelope is JSON,
  documented in [`domain-events.ts`](../../src/modules/outbox/domain/domain-events.ts)).

## Alternatives considered

- **Publish after commit** (`afterCommit` hook) — loses the event on a crash
  in between; the outbox exists to close exactly that gap.
- **CDC with Debezium** reading the WAL — the same pattern without polling,
  at the price of running Kafka Connect. Polling every second is plenty here.
- **SKIP LOCKED publishers** — see above: parallel, but out of order.
