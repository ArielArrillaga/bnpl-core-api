import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource, QueryFailedError } from 'typeorm';
import {
  createAdmin,
  registerCustomer,
  registerMerchant,
} from '../helpers/fixtures.js';
import { createMigratedTestApp } from '../helpers/test-app.js';

type Session = { accessToken: string };

describe('Authorization & admin operations (e2e)', () => {
  let app: NestExpressApplication;
  let admin: Session;
  const http = () => request(app.getHttpServer());
  const as = (session: Session) => ({
    get: (url: string) =>
      http().get(url).auth(session.accessToken, { type: 'bearer' }),
    put: (url: string) =>
      http().put(url).auth(session.accessToken, { type: 'bearer' }),
    post: (url: string) =>
      http().post(url).auth(session.accessToken, { type: 'bearer' }),
  });

  beforeAll(async () => {
    app = await createMigratedTestApp();
    admin = await createAdmin(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('role checks', () => {
    it('forbids customers from admin endpoints (403)', async () => {
      const customer = await registerCustomer(app);

      const res = await as(customer).get('/v1/admin/merchants').expect(403);

      expect(res.body.code).toBe('FORBIDDEN');
    });

    it('forbids merchants from admin endpoints (403)', async () => {
      const merchant = await registerMerchant(app);

      await as(merchant)
        .put(`/v1/admin/customers/${crypto.randomUUID()}/credit-line`)
        .send({ limitCents: 100 })
        .expect(403);
    });

    it('forbids merchants from the customer-only credit line (403)', async () => {
      const merchant = await registerMerchant(app);

      await as(merchant).get('/v1/me/credit-line').expect(403);
    });

    it('requires authentication on admin endpoints (401, not 403)', async () => {
      await http().get('/v1/admin/merchants').expect(401);
    });
  });

  describe('credit lines', () => {
    it('lets an admin find a customer and assign a credit limit', async () => {
      const customer = await registerCustomer(app);

      const found = await as(admin)
        .get('/v1/admin/customers')
        .query({ email: customer.email.toUpperCase() })
        .expect(200);
      expect(found.body).toEqual([
        expect.objectContaining({
          id: customer.customerId,
          email: customer.email,
        }),
      ]);

      const updated = await as(admin)
        .put(`/v1/admin/customers/${customer.customerId}/credit-line`)
        .send({ limitCents: 100_000 })
        .expect(200);
      expect(updated.body).toMatchObject({
        limitCents: 100_000,
        availableCents: 100_000,
        usedCents: 0,
      });

      const own = await as(customer).get('/v1/me/credit-line').expect(200);
      expect(own.body).toMatchObject({
        limitCents: 100_000,
        availableCents: 100_000,
      });
    });

    it('keeps the amount in use when the limit changes, and refuses to go below it', async () => {
      const customer = await registerCustomer(app);
      const db = app.get(DataSource);
      await as(admin)
        .put(`/v1/admin/customers/${customer.customerId}/credit-line`)
        .send({ limitCents: 100_000 })
        .expect(200);
      // Simulate 30,000 cents in use (purchases arrive in Stage 2).
      await db.query(
        'UPDATE credit_lines SET available_cents = 70000 WHERE customer_id = $1',
        [customer.customerId],
      );

      const lowered = await as(admin)
        .put(`/v1/admin/customers/${customer.customerId}/credit-line`)
        .send({ limitCents: 50_000 })
        .expect(200);
      expect(lowered.body).toMatchObject({
        limitCents: 50_000,
        availableCents: 20_000,
        usedCents: 30_000,
      });

      const rejected = await as(admin)
        .put(`/v1/admin/customers/${customer.customerId}/credit-line`)
        .send({ limitCents: 29_999 })
        .expect(422);
      expect(rejected.body).toMatchObject({
        code: 'CREDIT_LIMIT_BELOW_USED',
        usedCents: 30_000,
        requestedLimitCents: 29_999,
      });
    });

    it('serializes concurrent limit changes without losing the amount in use', async () => {
      const customer = await registerCustomer(app);
      await as(admin)
        .put(`/v1/admin/customers/${customer.customerId}/credit-line`)
        .send({ limitCents: 10_000 })
        .expect(200);
      await app
        .get(DataSource)
        .query(
          'UPDATE credit_lines SET available_cents = 6000 WHERE customer_id = $1',
          [customer.customerId],
        );

      const limits = [20_000, 30_000, 40_000, 50_000, 60_000];
      await Promise.all(
        limits.map((limitCents) =>
          as(admin)
            .put(`/v1/admin/customers/${customer.customerId}/credit-line`)
            .send({ limitCents })
            .expect(200),
        ),
      );

      const own = await as(customer).get('/v1/me/credit-line').expect(200);
      expect(own.body.usedCents).toBe(4000);
      expect(limits).toContain(own.body.limitCents);
    });

    it('validates input: bad uuid, negative or fractional amounts, unknown customer', async () => {
      await as(admin)
        .put('/v1/admin/customers/not-a-uuid/credit-line')
        .send({ limitCents: 100 })
        .expect(400);
      await as(admin)
        .put(`/v1/admin/customers/${crypto.randomUUID()}/credit-line`)
        .send({ limitCents: -1 })
        .expect(400);
      await as(admin)
        .put(`/v1/admin/customers/${crypto.randomUUID()}/credit-line`)
        .send({ limitCents: 10.5 })
        .expect(400);

      const missing = await as(admin)
        .put(`/v1/admin/customers/${crypto.randomUUID()}/credit-line`)
        .send({ limitCents: 100 })
        .expect(404);
      expect(missing.body.code).toBe('NOT_FOUND');
    });

    it('is defended by the database too: available can never exceed the limit', async () => {
      const customer = await registerCustomer(app);

      const error: unknown = await app
        .get(DataSource)
        .query(
          'UPDATE credit_lines SET available_cents = limit_cents + 1 WHERE customer_id = $1',
          [customer.customerId],
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(QueryFailedError);
      expect(
        (error as { driverError: { constraint: string } }).driverError
          .constraint,
      ).toBe('ck_credit_lines_available_le_limit');
    });
  });

  describe('merchant approval', () => {
    it('lists pending merchants and approves one with its commission', async () => {
      const merchant = await registerMerchant(app);

      const pending = await as(admin)
        .get('/v1/admin/merchants')
        .query({ status: 'PENDING_APPROVAL' })
        .expect(200);
      expect(pending.body.map((m: { id: string }) => m.id)).toContain(
        merchant.merchantId,
      );

      const approved = await as(admin)
        .post(`/v1/admin/merchants/${merchant.merchantId}/approve`)
        .send({ commissionBps: 350 })
        .expect(200);
      expect(approved.body).toMatchObject({
        status: 'ACTIVE',
        commissionBps: 350,
        approvedAt: expect.any(String),
      });

      const me = await as(merchant).get('/v1/me').expect(200);
      expect(me.body.merchant).toMatchObject({
        status: 'ACTIVE',
        commissionBps: 350,
      });
    });

    it('refuses to approve a merchant twice (409 INVALID_STATE_TRANSITION)', async () => {
      const merchant = await registerMerchant(app);
      await as(admin)
        .post(`/v1/admin/merchants/${merchant.merchantId}/approve`)
        .send({ commissionBps: 350 })
        .expect(200);

      const res = await as(admin)
        .post(`/v1/admin/merchants/${merchant.merchantId}/approve`)
        .send({ commissionBps: 200 })
        .expect(409);

      expect(res.body).toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
        currentStatus: 'ACTIVE',
      });
    });

    it('lets exactly one of two concurrent approvals win', async () => {
      const merchant = await registerMerchant(app);

      const results = await Promise.all(
        [300, 400].map((commissionBps) =>
          as(admin)
            .post(`/v1/admin/merchants/${merchant.merchantId}/approve`)
            .send({ commissionBps }),
        ),
      );

      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
    });

    it('rejects a commission above 100 % and an unknown merchant', async () => {
      const merchant = await registerMerchant(app);

      await as(admin)
        .post(`/v1/admin/merchants/${merchant.merchantId}/approve`)
        .send({ commissionBps: 10_001 })
        .expect(400);
      await as(admin)
        .post(`/v1/admin/merchants/${crypto.randomUUID()}/approve`)
        .send({ commissionBps: 350 })
        .expect(404);
    });
  });
});
