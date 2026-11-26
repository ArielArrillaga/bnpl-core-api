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
import { ReconciliationService } from '../../src/modules/reconciliation/application/reconciliation.service.js';
import {
  activeMerchant,
  createAdmin,
  customerWithCredit,
} from '../helpers/fixtures.js';
import { createMigratedTestApp } from '../helpers/test-app.js';

type Session = { accessToken: string };
type Customer = Session & { customerId: string };
type ItemRow = {
  type: string;
  payment_id: string | null;
  reference: string;
  resolved: boolean;
  resolution: string | null;
  details: Record<string, unknown>;
};

// 11:00 in Caracas on 2026-11-25: everything below happens that business day.
const NOW = new Date('2026-11-25T15:00:00Z');
const TODAY = '2026-11-25';
const { TIMEOUT_AFTER_CHARGE, UNAVAILABLE } = ProcessorOutcome;

describe('Reconciliation against the processor (e2e)', () => {
  let app: NestExpressApplication;
  let db: DataSource;
  let reconciliation: ReconciliationService;
  let worker: PaymentRetryWorker;
  let admin: Session;
  let merchantId: string;
  const clock = new FixedClock(NOW);
  const processor = new ScriptedOutcomePolicy();

  const http = () => request(app.getHttpServer());
  const buy = (customer: Customer, totalCents = 10_000) =>
    http()
      .post('/v1/purchases')
      .auth(customer.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({ merchantId, totalCents, installmentsCount: 3 })
      .expect(201);
  const pay = (customer: Customer, amountCents: number) =>
    http()
      .post('/v1/payments')
      .auth(customer.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({ amountCents });
  const paymentRow = async (id: string) =>
    (
      await db.query<
        { status: string; failure_code: string | null; attempts: number }[]
      >('SELECT status, failure_code, attempts FROM payments WHERE id = $1', [
        id,
      ])
    )[0];
  const itemsFor = (runId: string, reference: string) =>
    db.query<ItemRow[]>(
      'SELECT * FROM reconciliation_items WHERE run_id = $1 AND reference = $2',
      [runId, reference],
    );
  const receivableOf = async (customer: Customer) =>
    (
      await app
        .get(LedgerService)
        .balances(`CUSTOMER_RECEIVABLE:${customer.customerId}`)
    )[0]?.balanceCents ?? 0;

  /**
   * The worst case: the processor charges, the response is lost, and every
   * retry finds it unavailable until we give up. The customer paid; our
   * books say FAILED.
   */
  const ghostCharge = async (customer: Customer, amountCents = 2500) => {
    processor.queue(
      TIMEOUT_AFTER_CHARGE,
      UNAVAILABLE,
      UNAVAILABLE,
      UNAVAILABLE,
      UNAVAILABLE,
    );
    const res = await pay(customer, amountCents).expect(202);
    for (let i = 0; i < 4; i++) {
      clock.advanceMs(60_000);
      await worker.runOnce();
    }
    const id = res.body.id as string;
    expect(await paymentRow(id)).toMatchObject({
      status: 'FAILED',
      failure_code: 'RETRIES_EXHAUSTED',
      attempts: 5,
    });
    return id;
  };

  beforeAll(async () => {
    app = await createMigratedTestApp({ clock, processorOutcomes: processor });
    db = app.get(DataSource);
    reconciliation = app.get(ReconciliationService);
    worker = app.get(PaymentRetryWorker);
    admin = await createAdmin(app);
    merchantId = (await activeMerchant(app)).merchantId;
  });

  afterEach(() => {
    processor.reset();
    clock.set(NOW);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('finds the charge we never heard of and applies it, with its posting', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer);
    const paymentId = await ghostCharge(customer);
    expect(await receivableOf(customer)).toBe(10_000);

    const run = await reconciliation.run(TODAY);

    expect(run).toMatchObject({ status: 'COMPLETED', businessDate: TODAY });
    expect(run.autoResolved).toBeGreaterThanOrEqual(1);
    expect(await itemsFor(run.id, paymentId)).toMatchObject([
      {
        type: 'MISSING_IN_LEDGER',
        payment_id: paymentId,
        resolved: true,
        resolution: 'PAYMENT_APPLIED',
      },
    ]);
    expect(await paymentRow(paymentId)).toMatchObject({ status: 'SUCCEEDED' });
    expect(await receivableOf(customer)).toBe(7500);
    const [{ n }] = await db.query<{ n: string }[]>(
      `SELECT count(*) AS n FROM ledger_transactions
        WHERE kind = 'PAYMENT' AND reference_id = $1`,
      [paymentId],
    );
    expect(Number(n)).toBe(1);
    expect(
      await db.query(
        `SELECT payload->>'source' AS source FROM outbox_events
          WHERE aggregate_id = $1 AND event_type = 'PaymentSucceeded'`,
        [paymentId],
      ),
    ).toEqual([{ source: 'RECONCILIATION' }]);

    // The customer sees it like any other payment.
    const seen = await http()
      .get(`/v1/payments/${paymentId}`)
      .auth(customer.accessToken, { type: 'bearer' })
      .expect(200);
    expect(seen.body).toMatchObject({
      status: 'SUCCEEDED',
      allocations: [{ targetType: 'INSTALLMENT', amountCents: 2500 }],
    });

    // Fixed for good: the next run finds the two sides agreeing.
    const again = await reconciliation.run(TODAY);
    expect(await itemsFor(again.id, paymentId)).toEqual([]);
  });

  it('a charge that has nowhere to go anymore is left for a person', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer);
    const ghost = await ghostCharge(customer, 10_000);
    // Believing it failed, the customer pays everything again.
    await pay(customer, 10_000).expect(201);

    const run = await reconciliation.run(TODAY);

    const [item] = await itemsFor(run.id, ghost);
    expect(item).toMatchObject({
      type: 'MISSING_IN_LEDGER',
      resolved: false,
      resolution: null,
    });
    expect(item.details.note).toMatch(/refund or credit/);
    expect(await paymentRow(ghost)).toMatchObject({ status: 'FAILED' });
    expect(await receivableOf(customer)).toBe(0);
  });

  it('reports what it cannot fix: missing, different amount, contradicting status', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer, 20_000);
    const ids: string[] = [];
    for (const amount of [1000, 1000, 1000]) {
      ids.push((await pay(customer, amount).expect(201)).body.id as string);
    }
    const [vanished, altered, contradicted] = ids;
    await db.query('DELETE FROM processor_transactions WHERE reference = $1', [
      vanished,
    ]);
    await db.query(
      'UPDATE processor_transactions SET amount_cents = 1100 WHERE reference = $1',
      [altered],
    );
    await db.query(
      `UPDATE processor_transactions SET status = 'DECLINED', decline_code = 'X'
        WHERE reference = $1`,
      [contradicted],
    );
    const unknown = `ext-${randomUUID().slice(0, 8)}`;
    await db.query(
      `INSERT INTO processor_transactions (id, reference, amount_cents, currency, status, created_at)
       VALUES ($1, $2, 777, 'USD', 'SUCCEEDED', $3)`,
      [randomUUID(), unknown, NOW],
    );

    const run = await reconciliation.run(TODAY);

    const found = async (reference: string) =>
      (await itemsFor(run.id, reference)).map((i) => [i.type, i.resolved]);
    expect(await found(vanished)).toEqual([['MISSING_IN_PROCESSOR', false]]);
    expect(await found(altered)).toEqual([['AMOUNT_MISMATCH', false]]);
    expect(await found(contradicted)).toEqual([['STATUS_MISMATCH', false]]);
    expect(await found(unknown)).toEqual([['MISSING_IN_LEDGER', false]]);
    // Reported, not touched.
    for (const id of ids) {
      expect(await paymentRow(id)).toMatchObject({ status: 'SUCCEEDED' });
    }
  });

  it('leaves payments still being retried to the retry worker', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer);
    processor.queue(TIMEOUT_AFTER_CHARGE);
    const retrying = (await pay(customer, 2500).expect(202)).body.id as string;

    const run = await reconciliation.run(TODAY);

    expect(run.inFlight).toBeGreaterThanOrEqual(1);
    expect(await itemsFor(run.id, retrying)).toEqual([]);
    expect(await paymentRow(retrying)).toMatchObject({
      status: 'REQUIRES_RETRY',
    });
  });

  it('reconciles one business day: another day has nothing', async () => {
    const run = await reconciliation.run('2026-11-24');
    expect(run).toMatchObject({
      status: 'COMPLETED',
      processorTransactions: 0,
      paymentsSucceeded: 0,
      discrepancies: 0,
    });
  });

  it('admin API: run (yesterday by default), list runs and items', async () => {
    const run = await http()
      .post('/v1/admin/jobs/reconciliation/run')
      .auth(admin.accessToken, { type: 'bearer' })
      .send({ businessDate: TODAY })
      .expect(200);
    expect(run.body).toMatchObject({
      businessDate: TODAY,
      status: 'COMPLETED',
      discrepancies: expect.any(Number),
    });

    const byDefault = await http()
      .post('/v1/admin/jobs/reconciliation/run')
      .auth(admin.accessToken, { type: 'bearer' })
      .expect(200);
    expect(byDefault.body.businessDate).toBe('2026-11-24');

    const runs = await http()
      .get('/v1/admin/reconciliation/runs')
      .auth(admin.accessToken, { type: 'bearer' })
      .expect(200);
    expect(runs.body[0].id).toBe(byDefault.body.id);

    const items = await http()
      .get(`/v1/admin/reconciliation/runs/${run.body.id}/items`)
      .auth(admin.accessToken, { type: 'bearer' })
      .expect(200);
    expect(items.body).toHaveLength(run.body.discrepancies);
    expect(items.body[0]).toMatchObject({
      type: expect.any(String),
      reference: expect.any(String),
      resolved: expect.any(Boolean),
    });

    await http()
      .post('/v1/admin/jobs/reconciliation/run')
      .auth(admin.accessToken, { type: 'bearer' })
      .send({ businessDate: '25/11/2026' })
      .expect(400);
    await http()
      .get(`/v1/admin/reconciliation/runs/${randomUUID()}/items`)
      .auth(admin.accessToken, { type: 'bearer' })
      .expect(404);
    const customer = await customerWithCredit(app, 1000);
    await http()
      .get('/v1/admin/reconciliation/runs')
      .auth(customer.accessToken, { type: 'bearer' })
      .expect(403);
  });

  it('one run per day at a time', async () => {
    const [{ id }] = await db.query<{ id: string }[]>(
      `INSERT INTO reconciliation_runs (id, business_date, status, started_at)
       VALUES ($1, '2026-11-20', 'RUNNING', now()) RETURNING id`,
      [randomUUID()],
    );
    const res = await http()
      .post('/v1/admin/jobs/reconciliation/run')
      .auth(admin.accessToken, { type: 'bearer' })
      .send({ businessDate: '2026-11-20' })
      .expect(409);
    expect(res.body.code).toBe('RECONCILIATION_IN_PROGRESS');
    await db.query('DELETE FROM reconciliation_runs WHERE id = $1', [id]);
  });

  it('leaves the ledger balanced', async () => {
    const totals = await app.get(LedgerService).totals();
    expect(totals.debitsCents).toBe(totals.creditsCents);
  });
});
