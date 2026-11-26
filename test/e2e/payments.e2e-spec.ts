import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { FixedClock } from '../../src/common/clock/clock.js';
import { LedgerService } from '../../src/modules/ledger/application/ledger.service.js';
import {
  ProcessorOutcome,
  ScriptedOutcomePolicy,
} from '../../src/modules/payment-processor-sim/outcome-policy.js';
import { PaymentRetryWorker } from '../../src/modules/payments/application/payment-retry.worker.js';
import {
  activeMerchant,
  createAdmin,
  customerWithCredit,
} from '../helpers/fixtures.js';
import { createMigratedTestApp } from '../helpers/test-app.js';

type Session = { accessToken: string };
type Customer = Session & { customerId: string };

const NOW = new Date('2026-11-25T15:00:00Z');
const { DECLINE, UNAVAILABLE, TIMEOUT_AFTER_CHARGE } = ProcessorOutcome;

describe('Payments (e2e)', () => {
  let app: NestExpressApplication;
  let db: DataSource;
  let worker: PaymentRetryWorker;
  let admin: Session;
  let merchant: Session & { merchantId: string };
  const clock = new FixedClock(NOW);
  const processor = new ScriptedOutcomePolicy();

  const http = () => request(app.getHttpServer());
  const get = (session: Session, url: string) =>
    http().get(url).auth(session.accessToken, { type: 'bearer' });
  const buy = async (customer: Customer, totalCents = 10_000) =>
    (
      await http()
        .post('/v1/purchases')
        .auth(customer.accessToken, { type: 'bearer' })
        .set('Idempotency-Key', randomUUID())
        .send({
          merchantId: merchant.merchantId,
          totalCents,
          installmentsCount: 3,
        })
        .expect(201)
    ).body as { id: string };
  const pay = (customer: Customer, amountCents: number, key = randomUUID()) =>
    http()
      .post('/v1/payments')
      .auth(customer.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send({ amountCents });
  const installmentsOf = async (purchaseId: string) =>
    db.query<{ number: number; paid_cents: string; status: string }[]>(
      'SELECT number, paid_cents, status FROM installments WHERE purchase_id = $1 ORDER BY number',
      [purchaseId],
    );
  const one = async <T>(sql: string, params: unknown[] = []) =>
    (await db.query<T[]>(sql, params))[0];
  const availableOf = async (customer: Customer) =>
    Number(
      (
        await one<{ v: string }>(
          'SELECT available_cents AS v FROM credit_lines WHERE customer_id = $1',
          [customer.customerId],
        )
      ).v,
    );
  const purchaseStatus = async (purchaseId: string) =>
    (
      await one<{ status: string }>(
        'SELECT status FROM purchases WHERE id = $1',
        [purchaseId],
      )
    ).status;
  const chargesFor = async (paymentId: string) =>
    Number(
      (
        await one<{ n: string }>(
          'SELECT count(*) AS n FROM processor_transactions WHERE reference = $1',
          [paymentId],
        )
      ).n,
    );
  const receivableOf = async (customer: Customer) => {
    const balances = await app
      .get(LedgerService)
      .balances(`CUSTOMER_RECEIVABLE:${customer.customerId}`);
    return balances[0]?.balanceCents ?? 0;
  };

  beforeAll(async () => {
    app = await createMigratedTestApp({ clock, processorOutcomes: processor });
    db = app.get(DataSource);
    worker = app.get(PaymentRetryWorker);
    admin = await createAdmin(app);
    merchant = await activeMerchant(app, 350);
  });

  afterEach(async () => {
    clock.set(NOW);
    processor.reset();
    // Payments a test left in flight must not be picked up by the next one.
    await db.query(
      `UPDATE payments SET status = 'FAILED', next_attempt_at = NULL, failure_code = 'TEST_CLEANUP'
        WHERE status IN ('CREATED', 'PROCESSING', 'REQUIRES_RETRY')`,
    );
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('a successful payment', () => {
    it('pays the down payment: purchase ACTIVE, settlement owed, ledger booked', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const purchase = await buy(customer);
      const creditBefore = await availableOf(customer);

      const res = await pay(customer, 2500).expect(201);

      expect(res.body).toMatchObject({
        status: 'SUCCEEDED',
        amountCents: 2500,
        attempts: 1,
        nextAttemptAt: null,
        failureCode: null,
      });
      expect(res.body.allocations).toHaveLength(1);
      expect(res.body.allocations[0]).toMatchObject({
        targetType: 'INSTALLMENT',
        amountCents: 2500,
      });
      expect((await installmentsOf(purchase.id))[0]).toMatchObject({
        number: 0,
        status: 'PAID',
      });
      expect(await purchaseStatus(purchase.id)).toBe('ACTIVE');
      // The down payment never reserved credit, so it releases none.
      expect(await availableOf(customer)).toBe(creditBefore);
      expect(await receivableOf(customer)).toBe(7500);

      const settlement = await one<Record<string, unknown>>(
        'SELECT * FROM merchant_settlements WHERE purchase_id = $1',
        [purchase.id],
      );
      expect(settlement).toMatchObject({
        status: 'PENDING',
        gross_cents: '10000',
        commission_cents: '350',
        net_cents: '9650',
      });

      const [txn] = await app.get(LedgerService).transactionsFor(res.body.id);
      expect(
        txn.entries.map((e) => [e.direction, e.accountCode, e.amountCents]),
      ).toEqual([
        ['DEBIT', 'CASH_CLEARING', 2500],
        ['CREDIT', `CUSTOMER_RECEIVABLE:${customer.customerId}`, 2500],
      ]);
    });

    it('applies the waterfall and releases credit for the principal paid', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const purchase = await buy(customer);
      const creditBefore = await availableOf(customer);

      // Down payment (2500) + installment 1 (2500) + 1000 of installment 2.
      await pay(customer, 6000).expect(201);

      expect(
        (await installmentsOf(purchase.id)).map((i) => [
          i.number,
          Number(i.paid_cents),
          i.status,
        ]),
      ).toEqual([
        [0, 2500, 'PAID'],
        [1, 2500, 'PAID'],
        [2, 1000, 'PARTIALLY_PAID'],
        [3, 0, 'PENDING'],
      ]);
      expect(await availableOf(customer)).toBe(creditBefore + 3500);
    });

    it('pays the oldest due date first across purchases, and pays off', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const first = await buy(customer);
      clock.advanceMs(2 * 86_400_000);
      const second = await buy(customer);

      // Both down payments (oldest first), then nothing else.
      await pay(customer, 5000).expect(201);
      expect(await purchaseStatus(first.id)).toBe('ACTIVE');
      expect(await purchaseStatus(second.id)).toBe('ACTIVE');

      await pay(customer, 15_000).expect(201);
      expect(await purchaseStatus(first.id)).toBe('PAID_OFF');
      expect(await purchaseStatus(second.id)).toBe('PAID_OFF');
      expect(await availableOf(customer)).toBe(100_000);
      expect(await receivableOf(customer)).toBe(0);
    });
  });

  describe('validation', () => {
    it('rejects paying more than is owed, counting payments in flight', async () => {
      const customer = await customerWithCredit(app, 100_000);
      await buy(customer); // 10000 owed

      const tooMuch = await pay(customer, 10_001).expect(422);
      expect(tooMuch.body).toMatchObject({
        code: 'PAYMENT_EXCEEDS_BALANCE',
        outstandingCents: 10_000,
      });

      processor.queue(UNAVAILABLE);
      await pay(customer, 6000).expect(202); // 6000 now in flight
      const overlapping = await pay(customer, 4001).expect(422);
      expect(overlapping.body).toMatchObject({
        code: 'PAYMENT_EXCEEDS_BALANCE',
        inFlightCents: 6000,
      });
      await pay(customer, 4000).expect(201);
    });

    it('requires an Idempotency-Key and a positive amount', async () => {
      const customer = await customerWithCredit(app, 100_000);
      await http()
        .post('/v1/payments')
        .auth(customer.accessToken, { type: 'bearer' })
        .send({ amountCents: 100 })
        .expect(400);
      await pay(customer, 0).expect(400);
      await get(merchant, '/v1/me/payments').expect(403);
    });
  });

  describe('failures and retries', () => {
    it('declined: 422 PAYMENT_DECLINED, nothing applied, replayed on retry', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const purchase = await buy(customer);
      processor.queue(DECLINE);
      const key = randomUUID();

      const res = await pay(customer, 2500, key).expect(422);

      expect(res.body).toMatchObject({
        code: 'PAYMENT_DECLINED',
        failureCode: 'INSUFFICIENT_FUNDS',
      });
      const paymentId = res.body.paymentId as string;
      expect(
        (await get(customer, `/v1/payments/${paymentId}`).expect(200)).body,
      ).toMatchObject({ status: 'FAILED', attempts: 1 });
      expect(await purchaseStatus(purchase.id)).toBe('PENDING_DOWN_PAYMENT');

      const replay = await pay(customer, 2500, key).expect(422);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(await chargesFor(paymentId)).toBe(1);
    });

    it('transient: 202, then the worker retries after the backoff and succeeds', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const purchase = await buy(customer);
      processor.queue(UNAVAILABLE);

      const res = await pay(customer, 2500).expect(202);
      expect(res.headers.location).toBe(`/v1/payments/${res.body.id}`);
      expect(res.body).toMatchObject({
        status: 'REQUIRES_RETRY',
        attempts: 1,
        failureCode: 'PROCESSOR_UNAVAILABLE',
      });
      const dueAt = new Date(res.body.nextAttemptAt as string).getTime();
      // First retry: 500-1000 ms later (base 1 s, equal jitter).
      expect(dueAt - NOW.getTime()).toBeGreaterThanOrEqual(500);
      expect(dueAt - NOW.getTime()).toBeLessThanOrEqual(1000);

      await worker.runOnce(); // not due yet
      expect(
        (await get(customer, `/v1/payments/${res.body.id}`)).body.status,
      ).toBe('REQUIRES_RETRY');

      clock.advanceMs(1000);
      await worker.runOnce();

      const done = (await get(customer, `/v1/payments/${res.body.id}`)).body;
      expect(done).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
      expect(await purchaseStatus(purchase.id)).toBe('ACTIVE');
    });

    it('ambiguous timeout: the processor charged; the retry does not charge again', async () => {
      const customer = await customerWithCredit(app, 100_000);
      await buy(customer);
      processor.queue(TIMEOUT_AFTER_CHARGE, DECLINE); // DECLINE must never be reached

      const res = await pay(customer, 2500).expect(202);
      expect(res.body.failureCode).toBe('PROCESSOR_TIMEOUT');
      expect(await chargesFor(res.body.id)).toBe(1);

      clock.advanceMs(60_000);
      await worker.runOnce();

      const done = (await get(customer, `/v1/payments/${res.body.id}`)).body;
      expect(done.status).toBe('SUCCEEDED');
      expect(await chargesFor(res.body.id)).toBe(1);
      expect(await receivableOf(customer)).toBe(7500);
    });

    it('gives up after PAYMENT_MAX_ATTEMPTS (5) with RETRIES_EXHAUSTED', async () => {
      const customer = await customerWithCredit(app, 100_000);
      await buy(customer);
      processor.queue(
        UNAVAILABLE,
        UNAVAILABLE,
        UNAVAILABLE,
        UNAVAILABLE,
        UNAVAILABLE,
      );

      const res = await pay(customer, 2500).expect(202);
      for (let i = 0; i < 4; i++) {
        clock.advanceMs(60_000);
        await worker.runOnce();
      }

      const failed = (await get(customer, `/v1/payments/${res.body.id}`)).body;
      expect(failed).toMatchObject({
        status: 'FAILED',
        attempts: 5,
        failureCode: 'RETRIES_EXHAUSTED',
        nextAttemptAt: null,
      });
      clock.advanceMs(60_000);
      expect(await worker.runOnce()).toBe(0);
    });

    it('recovers a payment whose attempt crashed (PROCESSING with an expired lease)', async () => {
      const customer = await customerWithCredit(app, 100_000);
      await buy(customer);
      processor.queue(UNAVAILABLE);
      const res = await pay(customer, 2500).expect(202);
      // Simulate a worker that claimed it and died before recording anything.
      await db.query(
        `UPDATE payments SET status = 'PROCESSING', attempts = 2, next_attempt_at = $2 WHERE id = $1`,
        [res.body.id, new Date(NOW.getTime() + 30_000)],
      );

      clock.advanceMs(10_000);
      expect(await worker.runOnce()).toBe(0); // the lease is still alive
      clock.advanceMs(25_000);
      expect(await worker.runOnce()).toBe(1);

      const done = (await get(customer, `/v1/payments/${res.body.id}`)).body;
      expect(done).toMatchObject({ status: 'SUCCEEDED', attempts: 3 });
    });

    it('concurrent workers attempt each due payment exactly once (SKIP LOCKED)', async () => {
      const customers = await Promise.all(
        Array.from({ length: 6 }, () => customerWithCredit(app, 100_000)),
      );
      const paymentIds: string[] = [];
      for (const customer of customers) {
        await buy(customer);
        processor.queue(UNAVAILABLE);
        paymentIds.push((await pay(customer, 2500).expect(202)).body.id);
      }

      clock.advanceMs(60_000);
      const processed = await Promise.all([
        worker.runOnce(),
        worker.runOnce(),
        worker.runOnce(),
      ]);

      expect(processed.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(6);
      for (const id of paymentIds) {
        const row = await one<{ status: string; attempts: number }>(
          'SELECT status, attempts FROM payments WHERE id = $1',
          [id],
        );
        expect(row).toEqual({ status: 'SUCCEEDED', attempts: 2 });
        expect(await chargesFor(id)).toBe(1);
      }
    });
  });

  describe('idempotency and access', () => {
    it('one key, ten concurrent requests: one payment, one charge', async () => {
      const customer = await customerWithCredit(app, 100_000);
      await buy(customer);
      const key = randomUUID();

      const responses = await Promise.all(
        Array.from({ length: 10 }, () => pay(customer, 2500, key)),
      );

      expect(responses.every((r) => [201, 409].includes(r.status))).toBe(true);
      const [{ n }] = await db.query<{ n: string }[]>(
        'SELECT count(*) AS n FROM payments WHERE customer_id = $1',
        [customer.customerId],
      );
      expect(Number(n)).toBe(1);
      expect(await receivableOf(customer)).toBe(7500);
    });

    it('shows a payment only to its customer and to admins', async () => {
      const [owner, other] = await Promise.all([
        customerWithCredit(app, 100_000),
        customerWithCredit(app, 100_000),
      ]);
      await buy(owner);
      const { id } = (await pay(owner, 2500).expect(201)).body as {
        id: string;
      };

      await get(owner, `/v1/payments/${id}`).expect(200);
      await get(admin, `/v1/payments/${id}`).expect(200);
      await get(other, `/v1/payments/${id}`).expect(404);
      const mine = await get(owner, '/v1/me/payments').expect(200);
      expect(mine.body.map((p: { id: string }) => p.id)).toEqual([id]);
    });
  });

  describe('merchant settlements', () => {
    it('pays the merchant once and books it; the merchant sees it', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const purchase = await buy(customer);
      await pay(customer, 2500).expect(201);
      const { id } = await one<{ id: string }>(
        'SELECT id FROM merchant_settlements WHERE purchase_id = $1',
        [purchase.id],
      );

      const paid = await http()
        .post(`/v1/admin/settlements/${id}/pay`)
        .auth(admin.accessToken, { type: 'bearer' })
        .expect(200);
      expect(paid.body).toMatchObject({ status: 'PAID', netCents: 9650 });

      const again = await http()
        .post(`/v1/admin/settlements/${id}/pay`)
        .auth(admin.accessToken, { type: 'bearer' })
        .expect(409);
      expect(again.body.code).toBe('INVALID_STATE_TRANSITION');

      const mine = await get(merchant, '/v1/merchants/me/settlements').expect(
        200,
      );
      expect(mine.body.find((s: { id: string }) => s.id === id)).toMatchObject({
        purchaseId: purchase.id,
        status: 'PAID',
      });
      const [txn] = await app.get(LedgerService).transactionsFor(id);
      expect(
        txn.entries.map((e) => [
          e.direction,
          e.accountCode.split(':')[0],
          e.amountCents,
        ]),
      ).toEqual([
        ['DEBIT', 'MERCHANT_PAYABLE', 9650],
        ['CREDIT', 'CASH_CLEARING', 9650],
      ]);
    });

    it('keeps the whole ledger balanced after everything above', async () => {
      const totals = await app.get(LedgerService).totals();
      expect(totals.debitsCents).toBe(totals.creditsCents);
      const unbalanced = await db.query(
        `SELECT transaction_id FROM ledger_entries GROUP BY transaction_id
         HAVING SUM(CASE direction WHEN 'DEBIT' THEN amount_cents ELSE -amount_cents END) <> 0`,
      );
      expect(unbalanced).toEqual([]);
      // Every successful payment is booked once; nothing else is.
      const counts = await one<{ payments: string; postings: string }>(
        `SELECT (SELECT count(*) FROM payments WHERE status = 'SUCCEEDED') AS payments,
                (SELECT count(*) FROM ledger_transactions WHERE kind = 'PAYMENT') AS postings`,
      );
      expect(counts.postings).toBe(counts.payments);
    });
  });
});
