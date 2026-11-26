import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  customerInput,
  merchantInput,
  PASSWORD,
  registerCustomer,
} from '../helpers/fixtures.js';
import { createMigratedTestApp, login } from '../helpers/test-app.js';

describe('Authentication (e2e)', () => {
  let app: NestExpressApplication;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createMigratedTestApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('customer registration', () => {
    it('creates the user, the customer and a zero credit line in one go', async () => {
      const input = customerInput();

      const res = await http()
        .post('/v1/auth/register/customer')
        .send(input)
        .expect(201);

      expect(res.body).toEqual({
        userId: expect.any(String),
        customerId: expect.any(String),
        email: input.email,
        status: 'ACTIVE',
      });

      const [line] = await app
        .get(DataSource)
        .query(
          'SELECT limit_cents, available_cents, currency FROM credit_lines WHERE customer_id = $1',
          [res.body.customerId],
        );
      expect(line).toEqual({
        limit_cents: '0',
        available_cents: '0',
        currency: 'USD',
      });
    });

    it('normalizes the email: case and surrounding spaces do not create a second account', async () => {
      const input = customerInput({ email: '  Mixed.Case@Example.COM ' });
      await http().post('/v1/auth/register/customer').send(input).expect(201);

      const tokens = await login(app, 'mixed.case@example.com', PASSWORD);
      expect(tokens.accessToken).toEqual(expect.any(String));
    });

    it('rejects a duplicate email with 409 EMAIL_ALREADY_REGISTERED', async () => {
      const first = customerInput();
      await http().post('/v1/auth/register/customer').send(first).expect(201);

      const res = await http()
        .post('/v1/auth/register/customer')
        .send(customerInput({ email: first.email }))
        .expect(409);

      expect(res.body.code).toBe('EMAIL_ALREADY_REGISTERED');
    });

    it('rejects a duplicate document number and leaves no orphan user behind', async () => {
      const first = customerInput();
      await http().post('/v1/auth/register/customer').send(first).expect(201);
      const second = customerInput({ documentNumber: first.documentNumber });

      const res = await http()
        .post('/v1/auth/register/customer')
        .send(second)
        .expect(409);

      expect(res.body.code).toBe('DOCUMENT_ALREADY_REGISTERED');
      // The user row was rolled back together with the failed customer insert.
      const users = await app
        .get(DataSource)
        .query('SELECT 1 FROM users WHERE email = $1', [second.email]);
      expect(users).toHaveLength(0);
    });

    it('creates exactly one account when the same sign-up races', async () => {
      const input = customerInput();

      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          http().post('/v1/auth/register/customer').send(input),
        ),
      );

      const statuses = results.map((r) => r.status).sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409, 409, 409, 409]);
    });

    it('validates the body and rejects unknown properties', async () => {
      const res = await http()
        .post('/v1/auth/register/customer')
        .send({ ...customerInput({ password: 'short' }), role: 'ADMIN' })
        .expect(400);

      expect(res.body.code).toBe('VALIDATION_ERROR');
      expect(res.body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'password' }),
          { field: 'role', messages: ['property role should not exist'] },
        ]),
      );
    });
  });

  describe('merchant registration', () => {
    it('creates a merchant pending approval, without a commission', async () => {
      const input = merchantInput();

      const res = await http()
        .post('/v1/auth/register/merchant')
        .send(input)
        .expect(201);

      expect(res.body).toMatchObject({
        email: input.email,
        status: 'PENDING_APPROVAL',
      });

      const { accessToken } = await login(app, input.email, input.password);
      const me = await http()
        .get('/v1/me')
        .auth(accessToken, { type: 'bearer' })
        .expect(200);
      expect(me.body).toMatchObject({
        role: 'MERCHANT',
        customer: null,
        merchant: {
          status: 'PENDING_APPROVAL',
          commissionBps: null,
          taxId: input.taxId,
        },
      });
    });

    it('rejects a duplicate tax id with 409 TAX_ID_ALREADY_REGISTERED', async () => {
      const first = merchantInput();
      await http().post('/v1/auth/register/merchant').send(first).expect(201);

      const res = await http()
        .post('/v1/auth/register/merchant')
        .send(merchantInput({ taxId: first.taxId }))
        .expect(409);

      expect(res.body.code).toBe('TAX_ID_ALREADY_REGISTERED');
    });
  });

  describe('login', () => {
    it('returns an access token and a refresh token', async () => {
      const customer = await registerCustomer(app);

      expect(customer).toMatchObject({
        accessToken: expect.any(String),
        refreshToken: expect.any(String),
      });
    });

    it('answers a wrong password and an unknown email identically', async () => {
      const customer = await registerCustomer(app);

      const wrongPassword = await http()
        .post('/v1/auth/login')
        .send({ email: customer.email, password: 'not the password at all' })
        .expect(401);
      const unknownEmail = await http()
        .post('/v1/auth/login')
        .send({
          email: 'nobody@example.com',
          password: 'not the password at all',
        })
        .expect(401);

      const comparable = (body: Record<string, unknown>) => {
        const { requestId: _r, ...rest } = body;
        return rest;
      };
      expect(wrongPassword.body.code).toBe('INVALID_CREDENTIALS');
      expect(comparable(unknownEmail.body)).toEqual(
        comparable(wrongPassword.body),
      );
    });
  });

  describe('access token', () => {
    it('opens /v1/me with the caller profile and credit line', async () => {
      const customer = await registerCustomer(app);

      const res = await http()
        .get('/v1/me')
        .auth(customer.accessToken, { type: 'bearer' })
        .expect(200);

      expect(res.body).toEqual({
        id: customer.userId,
        email: customer.email,
        role: 'CUSTOMER',
        customer: {
          id: customer.customerId,
          fullName: customer.fullName,
          documentNumber: customer.documentNumber,
          status: 'ACTIVE',
          blockedReason: null,
          blockedAt: null,
          creditLine: {
            limitCents: 0,
            availableCents: 0,
            usedCents: 0,
            currency: 'USD',
            updatedAt: expect.any(String),
          },
        },
        merchant: null,
      });
    });

    it('answers 401 with WWW-Authenticate when the token is missing', async () => {
      const res = await http().get('/v1/me').expect(401);

      expect(res.body.code).toBe('UNAUTHORIZED');
      expect(res.headers['www-authenticate']).toBe('Bearer');
    });

    it('rejects a tampered token', async () => {
      const customer = await registerCustomer(app);
      const [header, payload] = customer.accessToken.split('.');

      await http()
        .get('/v1/me')
        .auth(`${header}.${payload}.forged-signature`, { type: 'bearer' })
        .expect(401);
    });

    it('rejects a valid token whose user no longer exists', async () => {
      const customer = await registerCustomer(app);
      const db = app.get(DataSource);
      await db.query('DELETE FROM credit_lines WHERE customer_id = $1', [
        customer.customerId,
      ]);
      await db.query('DELETE FROM customers WHERE id = $1', [
        customer.customerId,
      ]);
      await db.query('DELETE FROM users WHERE id = $1', [customer.userId]);

      await http()
        .get('/v1/me')
        .auth(customer.accessToken, { type: 'bearer' })
        .expect(401);
    });
  });

  describe('refresh token rotation', () => {
    it('spends the refresh token and returns a new pair', async () => {
      const customer = await registerCustomer(app);

      const res = await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: customer.refreshToken })
        .expect(200);

      expect(res.body.refreshToken).not.toBe(customer.refreshToken);
      await http()
        .get('/v1/me')
        .auth(res.body.accessToken, { type: 'bearer' })
        .expect(200);
    });

    it('treats reuse of a spent token as theft and revokes the whole family', async () => {
      const customer = await registerCustomer(app);
      const rotated = await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: customer.refreshToken })
        .expect(200);

      // An attacker replays the old token...
      const replay = await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: customer.refreshToken })
        .expect(401);
      expect(replay.body.code).toBe('UNAUTHORIZED');

      // ...and the legitimate, newer token is now dead too.
      await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: rotated.body.refreshToken })
        .expect(401);
    });

    it('lets only one of two concurrent refreshes with the same token win', async () => {
      const customer = await registerCustomer(app);

      const results = await Promise.all([
        http()
          .post('/v1/auth/refresh')
          .send({ refreshToken: customer.refreshToken }),
        http()
          .post('/v1/auth/refresh')
          .send({ refreshToken: customer.refreshToken }),
      ]);

      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 401,
      ]);
    });

    it('rejects an unknown refresh token', async () => {
      await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: 'definitely-not-a-real-token' })
        .expect(401);
    });

    it('stores only hashes of refresh tokens', async () => {
      const customer = await registerCustomer(app);

      const rows: { token_hash: string }[] = await app
        .get(DataSource)
        .query('SELECT token_hash FROM refresh_tokens WHERE user_id = $1', [
          customer.userId,
        ]);

      expect(rows).toHaveLength(1);
      expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[0].token_hash).not.toContain(customer.refreshToken);
    });
  });

  describe('logout', () => {
    it('revokes the refresh token family and answers 204', async () => {
      const customer = await registerCustomer(app);

      await http()
        .post('/v1/auth/logout')
        .send({ refreshToken: customer.refreshToken })
        .expect(204);

      await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: customer.refreshToken })
        .expect(401);
    });

    it('answers 204 for an unknown token too', async () => {
      await http()
        .post('/v1/auth/logout')
        .send({ refreshToken: 'unknown-token' })
        .expect(204);
    });
  });
});
