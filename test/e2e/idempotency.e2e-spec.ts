import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { FixedClock } from '../../src/common/clock/clock.js';
import { requestFingerprint } from '../../src/common/idempotency/request-fingerprint.js';
import { activeMerchant, customerWithCredit } from '../helpers/fixtures.js';
import { createMigratedTestApp } from '../helpers/test-app.js';

type Session = { accessToken: string; userId: string; customerId: string };

const NOW = new Date('2026-11-25T15:00:00Z');

describe('Idempotency-Key on POST /v1/purchases (e2e)', () => {
  let app: NestExpressApplication;
  let db: DataSource;
  let merchantId: string;
  const clock = new FixedClock(NOW);

  const buy = (customer: Session, body: object, key?: string) => {
    const req = request(app.getHttpServer())
      .post('/v1/purchases')
      .auth(customer.accessToken, { type: 'bearer' });
    return (key === undefined ? req : req.set('Idempotency-Key', key)).send(
      body,
    );
  };
  const order = (totalCents = 10_000) => ({
    merchantId,
    totalCents,
    installmentsCount: 3,
  });
  const purchasesOf = async (customer: Session) =>
    Number(
      (
        await db.query<{ n: string }[]>(
          'SELECT count(*) AS n FROM purchases WHERE customer_id = $1',
          [customer.customerId],
        )
      )[0].n,
    );
  const availableOf = async (customer: Session) =>
    Number(
      (
        await db.query<{ available: string }[]>(
          'SELECT available_cents AS available FROM credit_lines WHERE customer_id = $1',
          [customer.customerId],
        )
      )[0].available,
    );
  const keyRow = async (customer: Session, key: string) =>
    (
      await db.query<Record<string, unknown>[]>(
        'SELECT * FROM idempotency_keys WHERE user_id = $1 AND key = $2',
        [customer.userId, key],
      )
    )[0];

  beforeAll(async () => {
    app = await createMigratedTestApp({ clock });
    db = app.get(DataSource);
    merchantId = (await activeMerchant(app)).merchantId;
  });

  afterEach(() => clock.set(NOW));

  afterAll(async () => {
    await app?.close();
  });

  it('requires the header: 400 IDEMPOTENCY_KEY_MISSING, nothing bought', async () => {
    const customer = await customerWithCredit(app, 100_000);

    const res = await buy(customer, order()).expect(400);

    expect(res.body.code).toBe('IDEMPOTENCY_KEY_MISSING');
    expect(await purchasesOf(customer)).toBe(0);
  });

  it('rejects a key that is not a UUID', async () => {
    const customer = await customerWithCredit(app, 100_000);

    const res = await buy(customer, order(), 'not-a-uuid').expect(400);

    expect(res.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      errors: [{ field: 'Idempotency-Key' }],
    });
  });

  it('replays the original response on retry and buys only once', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const key = randomUUID();

    const first = await buy(customer, order(), key).expect(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();

    // Same request, keys in another order and the key in upper case.
    const { installmentsCount, totalCents } = order();
    const retry = await buy(
      customer,
      { installmentsCount, totalCents, merchantId },
      key.toUpperCase(),
    ).expect(201);

    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.body).toEqual(first.body);
    expect(await purchasesOf(customer)).toBe(1);
    expect(await availableOf(customer)).toBe(100_000 - 7500);
    expect(await keyRow(customer, key)).toMatchObject({
      scope: 'POST /v1/purchases',
      status: 'COMPLETED',
      response_status: 201,
      locked_until: null,
    });
  });

  it('rejects the same key with a different body: 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const key = randomUUID();
    await buy(customer, order(10_000), key).expect(201);

    const res = await buy(customer, order(20_000), key).expect(422);

    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await purchasesOf(customer)).toBe(1);
  });

  it('runs concurrent retries with one key exactly once', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const key = randomUUID();

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => buy(customer, order(), key)),
    );

    const fresh = responses.filter(
      (r) => r.status === 201 && !r.headers['idempotent-replayed'],
    );
    expect(fresh).toHaveLength(1);
    // The rest either waited out the first (replay) or were told to retry.
    for (const r of responses) {
      if (r.status === 409) {
        expect(r.body.code).toBe('REQUEST_IN_PROGRESS');
        expect(r.headers['retry-after']).toBe('1');
      } else {
        expect(r.status).toBe(201);
        expect(r.body).toEqual(fresh[0].body);
      }
    }
    expect(await purchasesOf(customer)).toBe(1);
    expect(await availableOf(customer)).toBe(100_000 - 7500);
  });

  it('scopes keys per caller: another customer may use the same key', async () => {
    const [ana, luis] = await Promise.all([
      customerWithCredit(app, 100_000),
      customerWithCredit(app, 100_000),
    ]);
    const key = randomUUID();

    const a = await buy(ana, order(), key).expect(201);
    const b = await buy(luis, order(), key).expect(201);

    expect(b.headers['idempotent-replayed']).toBeUndefined();
    expect(b.body.id).not.toBe(a.body.id);
  });

  it('stores a business rejection and replays it, even if it would now succeed', async () => {
    const customer = await customerWithCredit(app, 1000);
    const key = randomUUID();

    const rejected = await buy(customer, order(), key).expect(422);
    expect(rejected.body.code).toBe('INSUFFICIENT_CREDIT');

    await db.query(
      'UPDATE credit_lines SET limit_cents = 100000, available_cents = 100000 WHERE customer_id = $1',
      [customer.customerId],
    );

    // The key names one attempt, and that attempt was declined.
    const replay = await buy(customer, order(), key).expect(422);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toMatchObject({
      code: 'INSUFFICIENT_CREDIT',
      detail: rejected.body.detail,
      availableCents: 1000,
      requestedCents: 7500,
    });

    // A new attempt needs a new key.
    await buy(customer, order(), randomUUID()).expect(201);
  });

  it('does not store validation errors: the key stays usable', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const key = randomUUID();

    await buy(customer, { ...order(), totalCents: -5 }, key).expect(400);
    expect(await keyRow(customer, key)).toBeUndefined();

    await buy(customer, order(), key).expect(201);
  });

  it('rolls the stored response back with the purchase: no purchase without its key', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const key = randomUUID();
    // Make completing the key fail inside the purchase transaction.
    await db.query(`
      CREATE FUNCTION fail_completion() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'simulated failure at commit time'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER fail_completion BEFORE UPDATE ON idempotency_keys
        FOR EACH ROW WHEN (NEW.status = 'COMPLETED') EXECUTE FUNCTION fail_completion();
    `);
    try {
      const res = await buy(customer, order(), key).expect(500);
      expect(res.body.code).toBe('INTERNAL_ERROR');
    } finally {
      await db.query(`
        DROP TRIGGER fail_completion ON idempotency_keys;
        DROP FUNCTION fail_completion();
      `);
    }

    // Nothing happened: no purchase, credit intact, and the key was released.
    expect(await purchasesOf(customer)).toBe(0);
    expect(await availableOf(customer)).toBe(100_000);
    expect(await keyRow(customer, key)).toBeUndefined();

    await buy(customer, order(), key).expect(201);
    expect(await purchasesOf(customer)).toBe(1);
  });

  it('lets a retry take over a key whose owner died, once its lease expires', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const key = randomUUID();
    // A previous attempt claimed the key and crashed before committing.
    await db.query(
      `INSERT INTO idempotency_keys
         (id, user_id, scope, key, request_hash, status, lease_id, locked_until, expires_at)
       VALUES ($1, $2, 'POST /v1/purchases', $3, $4, 'IN_PROGRESS', $5, $6, $7)`,
      [
        randomUUID(),
        customer.userId,
        key,
        requestFingerprint('POST', '/v1/purchases', order()),
        randomUUID(),
        new Date(NOW.getTime() + 30_000),
        new Date(NOW.getTime() + 86_400_000),
      ],
    );

    const blocked = await buy(customer, order(), key).expect(409);
    expect(blocked.body.code).toBe('REQUEST_IN_PROGRESS');

    clock.advanceMs(31_000);
    const res = await buy(customer, order(), key).expect(201);

    expect(res.headers['idempotent-replayed']).toBeUndefined();
    expect(await purchasesOf(customer)).toBe(1);
  });

  it('forgets a key after its TTL (24 h)', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const key = randomUUID();
    await buy(customer, order(10_000), key).expect(201);

    clock.advanceMs(24 * 3_600_000 + 1000);
    const res = await buy(customer, order(20_000), key).expect(201);

    expect(res.headers['idempotent-replayed']).toBeUndefined();
    expect(res.body.totalCents).toBe(20_000);
    expect(await purchasesOf(customer)).toBe(2);
  });
});
