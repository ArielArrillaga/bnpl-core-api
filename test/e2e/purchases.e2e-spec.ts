import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { FixedClock } from '../../src/common/clock/clock.js';
import {
  activeMerchant,
  createAdmin,
  customerWithCredit,
  registerMerchant,
} from '../helpers/fixtures.js';
import { createMigratedTestApp } from '../helpers/test-app.js';

type Session = { accessToken: string };

// 15:00 UTC = 11:00 in Caracas: business date 2026-11-25.
const NOW = new Date('2026-11-25T15:00:00Z');

describe('Purchases (e2e)', () => {
  let app: NestExpressApplication;
  let admin: Session;
  const clock = new FixedClock(NOW);
  const http = () => request(app.getHttpServer());
  const as = (session: Session) => ({
    get: (url: string) =>
      http().get(url).auth(session.accessToken, { type: 'bearer' }),
    post: (url: string) =>
      http().post(url).auth(session.accessToken, { type: 'bearer' }),
  });
  const buy = (customer: Session, body: Record<string, unknown>) =>
    as(customer)
      .post('/v1/purchases')
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const creditOf = async (customer: Session) =>
    (await as(customer).get('/v1/me/credit-line').expect(200)).body as {
      limitCents: number;
      availableCents: number;
      usedCents: number;
    };

  beforeAll(async () => {
    app = await createMigratedTestApp({ clock });
    admin = await createAdmin(app);
  });

  afterEach(() => clock.set(NOW));

  afterAll(async () => {
    await app?.close();
  });

  describe('POST /v1/purchases', () => {
    it('finances a purchase: down payment, 3 installments every 14 days, credit reserved', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app, 350);

      const res = await buy(customer, {
        merchantId: merchant.merchantId,
        totalCents: 10_000,
        installmentsCount: 3,
        externalReference: 'TICKET-1',
      }).expect(201);

      expect(res.body).toMatchObject({
        merchantId: merchant.merchantId,
        merchantName: merchant.legalName,
        status: 'PENDING_DOWN_PAYMENT',
        totalCents: 10_000,
        downPaymentCents: 2500,
        financedCents: 7500,
        currency: 'USD',
        installmentsCount: 3,
        externalReference: 'TICKET-1',
      });
      expect(
        res.body.installments.map(
          (i: { number: number; amountCents: number; dueDate: string }) => [
            i.number,
            i.amountCents,
            i.dueDate,
          ],
        ),
      ).toEqual([
        [0, 2500, '2026-11-25'],
        [1, 2500, '2026-12-09'],
        [2, 2500, '2026-12-23'],
        [3, 2500, '2027-01-06'],
      ]);
      // Only the financed part consumes credit.
      expect(await creditOf(customer)).toMatchObject({
        availableCents: 92_500,
        usedCents: 7500,
      });
    });

    it('never shows the merchant commission to the customer', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app);

      const res = await buy(customer, {
        merchantId: merchant.merchantId,
        totalCents: 10_000,
        installmentsCount: 3,
      }).expect(201);

      expect(res.body).not.toHaveProperty('commissionBps');
      expect(res.body).not.toHaveProperty('commissionCents');
      expect(res.body).not.toHaveProperty('netCents');
    });

    it('uses the business date in Caracas, not the UTC date', async () => {
      // 02:30 UTC on the 26th is still 22:30 on the 25th in Caracas.
      clock.set(new Date('2026-11-26T02:30:00Z'));
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app);

      const res = await buy(customer, {
        merchantId: merchant.merchantId,
        totalCents: 10_000,
        installmentsCount: 3,
      }).expect(201);

      expect(res.body.installments[0].dueDate).toBe('2026-11-25');
    });

    it('rejects a purchase above the available credit, without touching it', async () => {
      const customer = await customerWithCredit(app, 5000);
      const merchant = await activeMerchant(app);

      const res = await buy(customer, {
        merchantId: merchant.merchantId,
        totalCents: 10_000, // financed 7500 > 5000
        installmentsCount: 3,
      }).expect(422);

      expect(res.body).toMatchObject({
        code: 'INSUFFICIENT_CREDIT',
        availableCents: 5000,
        requestedCents: 7500,
      });
      expect((await creditOf(customer)).availableCents).toBe(5000);
    });

    it('rejects a plan that is not offered', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app);

      const res = await buy(customer, {
        merchantId: merchant.merchantId,
        totalCents: 10_000,
        installmentsCount: 4,
      }).expect(422);

      expect(res.body).toMatchObject({
        code: 'INVALID_PLAN',
        allowedInstallmentCounts: [3, 6],
      });
    });

    it('rejects a merchant that is not approved yet, and an unknown one', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const pending = await registerMerchant(app);

      const notActive = await buy(customer, {
        merchantId: pending.merchantId,
        totalCents: 10_000,
        installmentsCount: 3,
      }).expect(422);
      expect(notActive.body).toMatchObject({
        code: 'MERCHANT_NOT_ACTIVE',
        merchantStatus: 'PENDING_APPROVAL',
      });

      const unknown = await buy(customer, {
        merchantId: crypto.randomUUID(),
        totalCents: 10_000,
        installmentsCount: 3,
      }).expect(404);
      expect(unknown.body.code).toBe('NOT_FOUND');
    });

    it('rejects a blocked customer with 409 CUSTOMER_BLOCKED and reserves nothing', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app);
      await app
        .get(DataSource)
        .query(
          `UPDATE customers SET status = 'BLOCKED', blocked_at = now(), blocked_reason = 'test' WHERE id = $1`,
          [customer.customerId],
        );

      const res = await buy(customer, {
        merchantId: merchant.merchantId,
        totalCents: 10_000,
        installmentsCount: 3,
      }).expect(409);

      expect(res.body).toMatchObject({
        code: 'CUSTOMER_BLOCKED',
        customerStatus: 'BLOCKED',
      });
      expect((await creditOf(customer)).availableCents).toBe(100_000);
    });

    it('validates the body', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app);

      const res = await buy(customer, {
        merchantId: merchant.merchantId,
        totalCents: 100.5,
        installmentsCount: 3,
        commissionBps: 0,
      }).expect(400);

      expect(res.body.errors.map((e: { field: string }) => e.field)).toEqual(
        expect.arrayContaining(['totalCents', 'commissionBps']),
      );
    });

    it('only lets customers buy', async () => {
      const merchant = await activeMerchant(app);

      await buy(merchant, {
        merchantId: merchant.merchantId,
        totalCents: 10_000,
        installmentsCount: 3,
      }).expect(403);
    });
  });

  describe('concurrency', () => {
    it('20 simultaneous purchases against credit for exactly 5: 5 succeed, 15 are refused', async () => {
      // Each purchase finances 7500; the limit covers exactly five of them.
      const customer = await customerWithCredit(app, 5 * 7500);
      const merchant = await activeMerchant(app);

      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          buy(customer, {
            merchantId: merchant.merchantId,
            totalCents: 10_000,
            installmentsCount: 3,
          }),
        ),
      );

      const statuses = results.map((r) => r.status);
      expect(statuses.filter((s) => s === 201)).toHaveLength(5);
      expect(statuses.filter((s) => s === 422)).toHaveLength(15);
      expect(
        results
          .filter((r) => r.status === 422)
          .every((r) => r.body.code === 'INSUFFICIENT_CREDIT'),
      ).toBe(true);

      expect(await creditOf(customer)).toMatchObject({
        availableCents: 0,
        usedCents: 37_500,
      });
      const [{ count }] = await app
        .get(DataSource)
        .query(
          'SELECT count(*)::int AS count FROM purchases WHERE customer_id = $1',
          [customer.customerId],
        );
      expect(count).toBe(5);
    });
  });

  describe('reading purchases', () => {
    it('shows the merchant its sale with the commission snapshot and net amount', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app, 350);
      const created = await buy(customer, {
        merchantId: merchant.merchantId,
        totalCents: 10_000,
        installmentsCount: 3,
      }).expect(201);

      // The merchant renegotiates its rate afterwards...
      await app
        .get(DataSource)
        .query('UPDATE merchants SET commission_bps = 100 WHERE id = $1', [
          merchant.merchantId,
        ]);

      // ...but the existing sale keeps the rate it was made with.
      const res = await as(merchant)
        .get(`/v1/purchases/${created.body.id}`)
        .expect(200);
      expect(res.body).toMatchObject({
        customerId: customer.customerId,
        commissionBps: 350,
        commissionCents: 350,
        netCents: 9650,
      });
    });

    it("answers 404 (not 403) for someone else's purchase", async () => {
      const owner = await customerWithCredit(app, 100_000);
      const stranger = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app);
      const otherMerchant = await activeMerchant(app);
      const created = await buy(owner, {
        merchantId: merchant.merchantId,
        totalCents: 10_000,
        installmentsCount: 3,
      }).expect(201);
      const url = `/v1/purchases/${created.body.id}`;

      await as(owner).get(url).expect(200);
      expect((await as(stranger).get(url).expect(404)).body.code).toBe(
        'NOT_FOUND',
      );
      await as(otherMerchant).get(url).expect(404);
      await as(admin).get(url).expect(200);
    });

    it('pages my purchases newest first with a cursor', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app);
      const ids: string[] = [];
      for (const totalCents of [1000, 2000, 3000]) {
        const res = await buy(customer, {
          merchantId: merchant.merchantId,
          totalCents,
          installmentsCount: 3,
        }).expect(201);
        ids.push(res.body.id);
      }

      const first = await as(customer)
        .get('/v1/me/purchases')
        .query({ limit: 2 })
        .expect(200);
      expect(first.body.items.map((p: { id: string }) => p.id)).toEqual([
        ids[2],
        ids[1],
      ]);
      expect(first.body.nextCursor).toBe(ids[1]);

      const second = await as(customer)
        .get('/v1/me/purchases')
        .query({ limit: 2, cursor: first.body.nextCursor })
        .expect(200);
      expect(second.body.items.map((p: { id: string }) => p.id)).toEqual([
        ids[0],
      ]);
      expect(second.body.nextCursor).toBeNull();
    });

    it('lists my installments by due date, filtered by status', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app);
      await buy(customer, {
        merchantId: merchant.merchantId,
        totalCents: 10_000,
        installmentsCount: 3,
      }).expect(201);

      const res = await as(customer)
        .get('/v1/me/installments')
        .query({ status: 'PENDING' })
        .expect(200);

      expect(res.body.map((i: { dueDate: string }) => i.dueDate)).toEqual([
        '2026-11-25',
        '2026-12-09',
        '2026-12-23',
        '2027-01-06',
      ]);
      await as(customer)
        .get('/v1/me/installments')
        .query({ status: 'NOPE' })
        .expect(400);
    });

    it("lists the merchant's sales", async () => {
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app);
      await buy(customer, {
        merchantId: merchant.merchantId,
        totalCents: 10_000,
        installmentsCount: 6,
      }).expect(201);

      const res = await as(merchant)
        .get('/v1/merchants/me/purchases')
        .expect(200);

      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0]).toMatchObject({
        installmentsCount: 6,
        commissionCents: 350,
      });
      expect(res.body.items[0].installments).toHaveLength(7);
    });
  });

  describe('database invariants', () => {
    it('refuses a purchase whose financed amount does not match total - down payment', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const merchant = await activeMerchant(app);

      const error: { driverError?: { constraint?: string } } = await app
        .get(DataSource)
        .query(
          `INSERT INTO purchases (id, customer_id, merchant_id, total_cents, down_payment_cents,
             financed_cents, commission_bps, commission_cents, installments_count, status)
           VALUES ($1, $2, $3, 10000, 2500, 7000, 350, 350, 3, 'ACTIVE')`,
          [crypto.randomUUID(), customer.customerId, merchant.merchantId],
        )
        .catch((e: unknown) => e as never);

      expect(error.driverError?.constraint).toBe('ck_purchases_financed');
    });
  });
});
