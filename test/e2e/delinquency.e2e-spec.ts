import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { FixedClock } from '../../src/common/clock/clock.js';
import { DelinquencyService } from '../../src/modules/delinquency/application/delinquency.service.js';
import { LedgerService } from '../../src/modules/ledger/application/ledger.service.js';
import {
  activeMerchant,
  createAdmin,
  customerWithCredit,
} from '../helpers/fixtures.js';
import { createMigratedTestApp } from '../helpers/test-app.js';

type Session = { accessToken: string };
type Customer = Session & { customerId: string };

// 15:00 UTC = 11:00 in Caracas. Purchases made "now" have installment 0
// (the down payment) due 2026-11-25, then 12-09, 12-23, 2027-01-06.
const NOW = new Date('2026-11-25T15:00:00Z');
const DAY = 86_400_000;
const at = (isoDate: string) => new Date(`${isoDate}T15:00:00Z`);

describe('Delinquency: overdue, block, late fee, unblock (e2e)', () => {
  let app: NestExpressApplication;
  let db: DataSource;
  let delinquency: DelinquencyService;
  let admin: Session;
  let merchantId: string;
  const clock = new FixedClock(NOW);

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
  const customerRow = async (customer: Customer) =>
    (
      await db.query<
        {
          status: string;
          blocked_reason: string | null;
          blocked_at: Date | null;
        }[]
      >(
        'SELECT status, blocked_reason, blocked_at FROM customers WHERE id = $1',
        [customer.customerId],
      )
    )[0];
  const feesOf = async (customer: Customer) =>
    db.query<{ id: string; status: string; amount_cents: string }[]>(
      'SELECT id, status, amount_cents FROM late_fees WHERE customer_id = $1 ORDER BY id',
      [customer.customerId],
    );
  const installmentStatuses = async (customer: Customer) =>
    (
      await db.query<{ status: string }[]>(
        'SELECT status FROM installments WHERE customer_id = $1 ORDER BY due_date, number',
        [customer.customerId],
      )
    ).map((r) => r.status);
  const receivableOf = async (customer: Customer) =>
    (
      await app
        .get(LedgerService)
        .balances(`CUSTOMER_RECEIVABLE:${customer.customerId}`)
    )[0]?.balanceCents ?? 0;

  beforeAll(async () => {
    app = await createMigratedTestApp({ clock });
    db = app.get(DataSource);
    delinquency = app.get(DelinquencyService);
    admin = await createAdmin(app);
    merchantId = (await activeMerchant(app)).merchantId;
  });

  afterEach(() => clock.set(NOW));

  afterAll(async () => {
    await app?.close();
  });

  it('marks overdue the day after the due date, but blocks only on day 4', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer).expect(201);

    // Due today: not overdue yet.
    await delinquency.run();
    expect(await installmentStatuses(customer)).toEqual([
      'PENDING',
      'PENDING',
      'PENDING',
      'PENDING',
    ]);

    clock.set(at('2026-11-26'));
    await delinquency.run();
    expect((await installmentStatuses(customer))[0]).toBe('OVERDUE');
    expect((await customerRow(customer)).status).toBe('ACTIVE');

    clock.set(at('2026-11-28')); // day 3
    await delinquency.run();
    expect((await customerRow(customer)).status).toBe('ACTIVE');
    expect(await feesOf(customer)).toEqual([]);

    clock.set(at('2026-11-29')); // day 4
    await delinquency.run();
    expect(await customerRow(customer)).toMatchObject({
      status: 'BLOCKED',
      blocked_reason: 'DELINQUENCY',
    });
    expect(await feesOf(customer)).toMatchObject([
      { status: 'PENDING', amount_cents: '500' },
    ]);
    // The fee is owed: receivable = 10000 of installments + 500.
    expect(await receivableOf(customer)).toBe(10_500);

    const me = await http()
      .get('/v1/me')
      .auth(customer.accessToken, { type: 'bearer' })
      .expect(200);
    expect(me.body.customer).toMatchObject({
      status: 'BLOCKED',
      blockedReason: 'DELINQUENCY',
      blockedAt: '2026-11-29T15:00:00.000Z',
    });

    // Blocked customers cannot buy.
    const res = await buy(customer).expect(409);
    expect(res.body.code).toBe('CUSTOMER_BLOCKED');
  });

  it('is idempotent: a second run, or concurrent runs, change nothing', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer).expect(201);
    clock.set(at('2026-11-30'));

    const runs = await Promise.all([
      delinquency.run(),
      delinquency.run(),
      delinquency.run(),
    ]);
    expect(runs.reduce((n, r) => n + r.lateFeesCharged, 0)).toBe(1);
    expect(runs.reduce((n, r) => n + r.customersBlocked, 0)).toBe(1);

    const again = await delinquency.run();
    expect(again).toMatchObject({
      businessDate: '2026-11-30',
      installmentsMarkedOverdue: 0,
      customersBlocked: 0,
      lateFeesCharged: 0,
    });
    expect(await feesOf(customer)).toHaveLength(1);
    const [{ n }] = await db.query<{ n: string }[]>(
      `SELECT count(*) AS n FROM ledger_transactions t
         JOIN late_fees f ON f.id = t.reference_id
        WHERE t.kind = 'LATE_FEE' AND f.customer_id = $1`,
      [customer.customerId],
    );
    expect(Number(n)).toBe(1);
  });

  it('the database refuses a second PENDING fee for the same customer', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer).expect(201);
    clock.set(at('2026-11-30'));
    await delinquency.run();
    const [fee] = await db.query<{ triggered_by_installment_id: string }[]>(
      'SELECT triggered_by_installment_id FROM late_fees WHERE customer_id = $1',
      [customer.customerId],
    );

    await expect(
      db.query(
        `INSERT INTO late_fees (id, customer_id, amount_cents, reason, status, triggered_by_installment_id, charged_on)
         VALUES ($1, $2, 500, 'manual', 'PENDING', $3, '2026-11-30')`,
        [randomUUID(), customer.customerId, fee.triggered_by_installment_id],
      ),
    ).rejects.toThrow(/uq_late_fees_customer_id_pending/);
  });

  it('pays the fee first, then the overdue installment, and unblocks automatically', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer).expect(201);
    clock.set(at('2026-11-29'));
    await delinquency.run();
    expect((await customerRow(customer)).status).toBe('BLOCKED');

    // Only the fee: still blocked (the down payment is still overdue).
    const feeOnly = await pay(customer, 500).expect(201);
    expect(feeOnly.body.allocations).toMatchObject([
      { targetType: 'LATE_FEE', amountCents: 500 },
    ]);
    expect((await customerRow(customer)).status).toBe('BLOCKED');
    expect(await feesOf(customer)).toMatchObject([{ status: 'PAID' }]);

    // Running the job again does not charge a second fee for the same block.
    await delinquency.run();
    expect(await feesOf(customer)).toHaveLength(1);

    // The overdue down payment: unblocked.
    await pay(customer, 2500).expect(201);
    expect(await customerRow(customer)).toEqual({
      status: 'ACTIVE',
      blocked_reason: null,
      blocked_at: null,
    });
    await buy(customer).expect(201);
  });

  it('unblocks in one payment covering the fee and everything overdue', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer).expect(201);
    clock.set(at('2026-12-14')); // installment 0 and 1 (12-09) overdue
    await delinquency.run();
    expect((await customerRow(customer)).status).toBe('BLOCKED');
    expect(await installmentStatuses(customer)).toEqual([
      'OVERDUE',
      'OVERDUE',
      'PENDING',
      'PENDING',
    ]);

    // 500 fee + 2500 + 2000 of installment 1: partially paid, still overdue.
    await pay(customer, 5000).expect(201);
    expect((await customerRow(customer)).status).toBe('BLOCKED');
    expect((await installmentStatuses(customer))[1]).toBe('OVERDUE');

    await pay(customer, 500).expect(201);
    expect((await customerRow(customer)).status).toBe('ACTIVE');
    expect(await receivableOf(customer)).toBe(5000);
  });

  it('a new delinquency after unblocking is a new block with a new fee', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer).expect(201);
    clock.set(at('2026-11-29'));
    await delinquency.run();
    await pay(customer, 3000).expect(201); // fee + down payment
    expect((await customerRow(customer)).status).toBe('ACTIVE');

    clock.set(at('2026-12-14')); // installment 1 (12-09): 5 days overdue
    await delinquency.run();

    expect((await customerRow(customer)).status).toBe('BLOCKED');
    expect((await feesOf(customer)).map((f) => f.status)).toEqual([
      'PAID',
      'PENDING',
    ]);
  });

  it('exposes the job to admins and the fees to their customer', async () => {
    const customer = await customerWithCredit(app, 100_000);
    await buy(customer).expect(201);
    clock.set(new Date(NOW.getTime() + 5 * DAY));

    const run = await http()
      .post('/v1/admin/jobs/delinquency/run')
      .auth(admin.accessToken, { type: 'bearer' })
      .expect(200);
    expect(run.body.businessDate).toBe('2026-11-30');
    expect(run.body.customersBlocked).toBeGreaterThanOrEqual(1);

    await http()
      .post('/v1/admin/jobs/delinquency/run')
      .auth(customer.accessToken, { type: 'bearer' })
      .expect(403);

    const fees = await http()
      .get('/v1/me/late-fees')
      .auth(customer.accessToken, { type: 'bearer' })
      .expect(200);
    expect(fees.body).toMatchObject([
      {
        amountCents: 500,
        paidCents: 0,
        status: 'PENDING',
        chargedOn: '2026-11-30',
      },
    ]);
  });

  it('keeps the ledger balanced and receivables equal to installments + fees owed', async () => {
    const totals = await app.get(LedgerService).totals();
    expect(totals.debitsCents).toBe(totals.creditsCents);

    const mismatches = await db.query(
      `SELECT c.id
         FROM customers c
         JOIN ledger_accounts a ON a.code = 'CUSTOMER_RECEIVABLE:' || c.id
         LEFT JOIN LATERAL (
           SELECT COALESCE(SUM(CASE e.direction WHEN 'DEBIT' THEN e.amount_cents ELSE -e.amount_cents END), 0) AS balance
             FROM ledger_entries e WHERE e.account_id = a.id
         ) b ON true
        WHERE b.balance <>
              (SELECT COALESCE(SUM(amount_cents - paid_cents), 0) FROM installments WHERE customer_id = c.id)
            + (SELECT COALESCE(SUM(amount_cents - paid_cents), 0) FROM late_fees WHERE customer_id = c.id AND status = 'PENDING')`,
    );
    expect(mismatches).toEqual([]);
  });
});
