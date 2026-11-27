import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { type Consumer, Kafka, logLevel } from 'kafkajs';
import request from 'supertest';
import {
  GenericContainer,
  type StartedTestContainer,
  Wait,
} from 'testcontainers';
import { DataSource } from 'typeorm';
import { NotificationsHandler } from '../../src/modules/notifications/application/notifications.handler.js';
import { OutboxPublisher } from '../../src/modules/outbox/application/outbox.publisher.js';
import { activeMerchant, customerWithCredit } from '../helpers/fixtures.js';
import { createMigratedTestApp } from '../helpers/test-app.js';

const REDPANDA_IMAGE = 'redpandadata/redpanda:v26.2.6';

/** A free host port: Kafka clients must be told the exact address to reconnect to. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function eventually<T>(
  probe: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 60_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * The real thing: a Redpanda broker, the kafkajs producer and the
 * notifications consumer running inside the app.
 */
// A real broker: joining the consumer group alone can take several seconds
// (more on a slow CI runner, or with coverage instrumentation).
describe('Outbox to Kafka (e2e, Redpanda)', { timeout: 120_000 }, () => {
  let redpanda: StartedTestContainer;
  let brokers: string;
  let app: NestExpressApplication;
  let db: DataSource;
  let publisher: OutboxPublisher;
  let probe: Consumer;
  const seen: {
    topic: string;
    key: string;
    headers: Record<string, string>;
    value: { eventId: string; type: string };
  }[] = [];
  const handled: { eventId: string; firstTime: boolean }[] = [];

  beforeAll(async () => {
    const port = await freePort();
    // Small on purpose: this has to run on a laptop next to everything else.
    redpanda = await new GenericContainer(REDPANDA_IMAGE)
      .withExposedPorts({ container: 9092, host: port })
      .withCommand([
        'redpanda',
        'start',
        '--mode=dev-container',
        '--smp=1',
        '--memory=512M',
        '--reserve-memory=0M',
        '--overprovisioned',
        '--kafka-addr=PLAINTEXT://0.0.0.0:9092',
        `--advertise-kafka-addr=PLAINTEXT://localhost:${port}`,
      ])
      .withWaitStrategy(Wait.forLogMessage(/Successfully started Redpanda/))
      .withStartupTimeout(120_000)
      .start();
    brokers = `localhost:${port}`;

    app = await createMigratedTestApp({ kafkaBrokers: brokers });
    db = app.get(DataSource);
    publisher = app.get(OutboxPublisher);

    // Record what the in-app consumer does with each delivery.
    const handler = app.get(NotificationsHandler);
    const handle = handler.handle.bind(handler);
    vi.spyOn(handler, 'handle').mockImplementation(async (event) => {
      const firstTime = await handle(event);
      handled.push({ eventId: event.eventId, firstTime });
      return firstTime;
    });

    // An independent consumer, to look at the raw messages.
    probe = new Kafka({
      clientId: 'probe',
      brokers: [brokers],
      logLevel: logLevel.NOTHING,
    }).consumer({ groupId: `probe-${randomUUID()}` });
  });

  afterAll(async () => {
    await probe?.disconnect();
    await app?.close();
    await redpanda?.stop();
  });

  it('publishes a purchase to bnpl.purchases, keyed by the purchase, consumed once', async () => {
    const merchantId = (await activeMerchant(app)).merchantId;
    const customer = await customerWithCredit(app, 100_000);
    const purchase = await request(app.getHttpServer())
      .post('/v1/purchases')
      .auth(customer.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .set('X-Request-Id', 'kafka-e2e-1')
      .send({ merchantId, totalCents: 10_000, installmentsCount: 3 })
      .expect(201);
    const [event] = await db.query<{ id: string }[]>(
      `SELECT id FROM outbox_events WHERE aggregate_id = $1`,
      [purchase.body.id],
    );

    // The scheduled publisher (every 100 ms in tests) ships it.
    await eventually(
      () =>
        db.query<{ published_at: Date | null }[]>(
          'SELECT published_at FROM outbox_events WHERE id = $1',
          [event.id],
        ),
      ([row]) => row.published_at !== null,
    );

    await probe.connect();
    await probe.subscribe({ topic: 'bnpl.purchases', fromBeginning: true });
    await probe.run({
      eachMessage: async ({ topic, message }) => {
        seen.push({
          topic,
          key: message.key?.toString() ?? '',
          headers: Object.fromEntries(
            Object.entries(message.headers ?? {}).map(([k, v]) => [
              k,
              String(v),
            ]),
          ),
          value: JSON.parse(message.value!.toString()),
        });
      },
    });
    const messages = await eventually(
      async () => seen.filter((m) => m.value.eventId === event.id),
      (found) => found.length > 0,
    );
    expect(messages[0]).toMatchObject({
      topic: 'bnpl.purchases',
      key: purchase.body.id,
      headers: {
        'event-id': event.id,
        'event-type': 'PurchaseCreated',
        'correlation-id': 'kafka-e2e-1',
      },
      value: { eventId: event.id, type: 'PurchaseCreated' },
    });

    // The notifications consumer in the app got it and recorded it.
    const deliveries = await eventually(
      async () => handled.filter((h) => h.eventId === event.id),
      (found) => found.length > 0,
    );
    expect(deliveries).toEqual([{ eventId: event.id, firstTime: true }]);
  });

  it('at-least-once: a re-published event is delivered again and skipped', async () => {
    const [last] = await db.query<{ id: string }[]>(
      'SELECT id FROM outbox_events WHERE published_at IS NOT NULL ORDER BY id DESC LIMIT 1',
    );
    // What a crash between the broker's ack and our commit would cause.
    await db.query(
      'UPDATE outbox_events SET published_at = NULL WHERE id = $1',
      [last.id],
    );
    await publisher.drain();

    const deliveries = await eventually(
      async () => handled.filter((h) => h.eventId === last.id),
      (found) => found.length >= 2,
    );
    expect(deliveries).toEqual([
      { eventId: last.id, firstTime: true },
      { eventId: last.id, firstTime: false },
    ]);
    const processed = await db.query(
      'SELECT count(*)::int AS n FROM processed_events WHERE event_id = $1',
      [last.id],
    );
    expect(processed).toEqual([{ n: 1 }]);
  });
});
