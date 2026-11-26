import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { FixedClock } from '../../src/common/clock/clock.js';
import { DelinquencyService } from '../../src/modules/delinquency/application/delinquency.service.js';
import { NotificationsHandler } from '../../src/modules/notifications/application/notifications.handler.js';
import {
  EventPublisher,
  type InMemoryEventPublisher,
} from '../../src/modules/outbox/application/event-publisher.js';
import { OutboxPublisher } from '../../src/modules/outbox/application/outbox.publisher.js';
import {
  OutboxService,
  toEnvelope,
} from '../../src/modules/outbox/application/outbox.service.js';
import { OutboxEventEntity } from '../../src/modules/outbox/infrastructure/outbox-event.entity.js';
import {
  ProcessorOutcome,
  ScriptedOutcomePolicy,
} from '../../src/modules/payment-processor-sim/outcome-policy.js';
import { activeMerchant, customerWithCredit } from '../helpers/fixtures.js';
import { createMigratedTestApp } from '../helpers/test-app.js';

type Customer = { accessToken: string; customerId: string };
type EventRow = {
  id: string;
  event_type: string;
  topic: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
  correlation_id: string | null;
  published_at: Date | null;
  attempts: number;
  last_error: string | null;
};

const NOW = new Date('2026-11-25T15:00:00Z');

describe('Transactional outbox (e2e)', () => {
  let app: NestExpressApplication;
  let db: DataSource;
  let outbox: OutboxService;
  let publisher: OutboxPublisher;
  let broker: InMemoryEventPublisher;
  let merchantId: string;
  const clock = new FixedClock(NOW);
  const processor = new ScriptedOutcomePolicy();

  const http = () => request(app.getHttpServer());
  const buy = (customer: Customer, totalCents = 10_000) =>
    http()
      .post('/v1/purchases')
      .auth(customer.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({ merchantId, totalCents, installmentsCount: 3 });
  const pay = (customer: Customer, amountCents: number) =>
    http()
      .post('/v1/payments')
      .auth(customer.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({ amountCents });
  const eventsOf = (aggregateId: string) =>
    db.query<EventRow[]>(
      'SELECT * FROM outbox_events WHERE aggregate_id = $1 ORDER BY id',
      [aggregateId],
    );
  const eventsAbout = (customerId: string) =>
    db.query<EventRow[]>(
      `SELECT * FROM outbox_events WHERE payload->>'customerId' = $1 ORDER BY id`,
      [customerId],
    );
  const pendingCount = async () =>
    Number(
      (
        await db.query<{ n: string }[]>(
          'SELECT count(*) AS n FROM outbox_events WHERE published_at IS NULL',
        )
      )[0].n,
    );

  beforeAll(async () => {
    app = await createMigratedTestApp({ clock, processorOutcomes: processor });
    db = app.get(DataSource);
    outbox = app.get(OutboxService);
    publisher = app.get(OutboxPublisher);
    // No KAFKA_BROKERS: the app publishes to memory.
    broker = app.get(EventPublisher) as InMemoryEventPublisher;
    merchantId = (await activeMerchant(app)).merchantId;
  });

  beforeEach(async () => {
    // Start each test with everything already shipped.
    await publisher.drain();
    broker.reset();
    processor.reset();
    clock.set(NOW);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('writes PurchaseCreated in the purchase transaction, with the request id', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const res = await buy(customer)
      .set('X-Request-Id', 'checkout-4711')
      .expect(201);
    expect(res.headers['x-request-id']).toBe('checkout-4711');

    expect(await eventsOf(res.body.id)).toMatchObject([
      {
        event_type: 'PurchaseCreated',
        topic: 'bnpl.purchases',
        correlation_id: 'checkout-4711',
        published_at: null,
        payload: {
          purchaseId: res.body.id,
          customerId: customer.customerId,
          merchantId,
          totalCents: 10_000,
          currency: 'USD',
          installmentsCount: 3,
        },
      },
    ]);
  });

  it('a rolled-back change leaves no event behind', async () => {
    const before = await pendingCount();

    // A purchase rejected inside its transaction (over the limit).
    const customer = await customerWithCredit(app, 1_000);
    await buy(customer, 100_000).expect(422);

    // And a transaction that writes an event, then fails.
    await expect(
      db.transaction(async (manager) => {
        await outbox.add(manager, {
          type: 'CustomerUnblocked',
          aggregateType: 'Customer',
          aggregateId: customer.customerId,
          payload: { customerId: customer.customerId, previousReason: null },
        });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(await pendingCount()).toBe(before);
    expect(await eventsAbout(customer.customerId)).toEqual([]);
  });

  it('emits payment and customer events along the journey', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const purchase = await buy(customer).expect(201);

    processor.queue(ProcessorOutcome.DECLINE);
    const declined = await pay(customer, 2500).expect(422);
    const succeeded = await pay(customer, 2500).expect(201);

    // Installment 1 (2026-12-09) unpaid on 12-14: blocked, fee charged.
    clock.set(new Date('2026-12-14T15:00:00Z'));
    await app.get(DelinquencyService).run();
    await pay(customer, 3000).expect(201); // fee + installment 1: unblocked

    const events = await eventsAbout(customer.customerId);
    expect(events.map((e) => e.event_type)).toEqual([
      'PurchaseCreated',
      'PaymentFailed',
      'PaymentSucceeded',
      'CustomerBlocked',
      'PaymentSucceeded',
      'CustomerUnblocked',
    ]);
    expect(events[0].aggregate_id).toBe(purchase.body.id);
    expect(events[1]).toMatchObject({
      topic: 'bnpl.payments',
      aggregate_id: declined.body.paymentId,
      payload: { failureCode: 'INSUFFICIENT_FUNDS', attempts: 1 },
    });
    expect(events[2]).toMatchObject({
      aggregate_id: succeeded.body.id,
      payload: { amountCents: 2500, source: 'PROCESSOR' },
    });
    expect(events[3]).toMatchObject({
      topic: 'bnpl.customers',
      aggregate_id: customer.customerId,
      payload: { reason: 'DELINQUENCY', lateFeeCents: 500 },
    });
    expect(events[3].payload.lateFeeId).toEqual(expect.any(String));
    expect(events[5].payload).toEqual({
      customerId: customer.customerId,
      previousReason: 'DELINQUENCY',
    });
  });

  it('publishes in commit order, keyed by aggregate, and marks them published', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer).expect(201);
    await pay(customer, 2500).expect(201);
    const pending = (await eventsAbout(customer.customerId)).map((e) => e.id);

    const result = await publisher.publishPending();

    expect(result).toEqual({ ran: true, published: 2, failed: false });
    expect(broker.published.map((m) => m.envelope.eventId)).toEqual(pending);
    expect(broker.published[0]).toMatchObject({
      topic: 'bnpl.purchases',
      envelope: {
        type: 'PurchaseCreated',
        occurredAt: NOW.toISOString(),
      },
    });
    for (const message of broker.published) {
      expect(message.key).toBe(message.envelope.aggregateId);
    }
    expect(await pendingCount()).toBe(0);
    expect(await publisher.publishPending()).toMatchObject({ published: 0 });
  });

  it('a broker outage keeps events pending, in order, until it recovers', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer).expect(201);
    broker.failNext(2);

    expect(await publisher.publishPending()).toMatchObject({ failed: true });
    expect(await publisher.publishPending()).toMatchObject({ failed: true });
    const [stuck] = await eventsAbout(customer.customerId);
    expect(stuck).toMatchObject({
      published_at: null,
      attempts: 2,
      last_error: 'Broker unreachable (simulated)',
    });
    expect(broker.published).toEqual([]);

    // Recovered: the stuck event goes first, then what came after it.
    await pay(customer, 2500).expect(201);
    await publisher.publishPending();
    expect(broker.published.map((m) => m.envelope.type)).toEqual([
      'PurchaseCreated',
      'PaymentSucceeded',
    ]);
    expect((await eventsAbout(customer.customerId))[0]).toMatchObject({
      attempts: 2,
      last_error: null,
    });
  });

  it('one publisher at a time: concurrent passes publish each event once', async () => {
    for (let i = 0; i < 5; i++) {
      await buy(await customerWithCredit(app, 100_000)).expect(201);
    }

    const results = await Promise.all(
      Array.from({ length: 4 }, () => publisher.publishPending()),
    );

    const ids = broker.published.map((m) => m.envelope.eventId);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
    expect(results.filter((r) => r.published > 0)).toHaveLength(1);
  });

  it('the consumer handles a redelivered event once', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer).expect(201);
    const [row] = await db.getRepository(OutboxEventEntity).find({
      where: { aggregateType: 'Purchase' },
      order: { id: 'DESC' },
      take: 1,
    });
    const handler = app.get(NotificationsHandler);
    const event = toEnvelope(row);

    const handled = await Promise.all([
      handler.handle(event),
      handler.handle(event),
      handler.handle(event),
    ]);
    expect(await handler.handle(event)).toBe(false);

    expect(handled.filter(Boolean)).toHaveLength(1);
    const processed = await db.query(
      'SELECT consumer, event_type FROM processed_events WHERE event_id = $1',
      [row.id],
    );
    expect(processed).toEqual([
      { consumer: 'notifications', event_type: 'PurchaseCreated' },
    ]);
  });
});
