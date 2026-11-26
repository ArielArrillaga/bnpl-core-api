import { randomBytes } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { RegistrationService } from '../../src/modules/auth/application/registration.service.js';
import { CreditLinesService } from '../../src/modules/credit/application/credit-lines.service.js';
import { MerchantsService } from '../../src/modules/merchants/application/merchants.service.js';
import { login } from './test-app.js';

export const PASSWORD = 'correct horse battery staple';

const unique = () => randomBytes(4).toString('hex').toUpperCase();

export function customerInput(overrides: Record<string, unknown> = {}) {
  const id = unique();
  return {
    email: `customer-${id.toLowerCase()}@example.com`,
    password: PASSWORD,
    fullName: 'Ana Pérez',
    documentNumber: `V-${id}`,
    ...overrides,
  };
}

export function merchantInput(overrides: Record<string, unknown> = {}) {
  const id = unique();
  return {
    email: `merchant-${id.toLowerCase()}@example.com`,
    password: PASSWORD,
    legalName: 'Electro Hogar C.A.',
    taxId: `J-${id}-1`,
    ...overrides,
  };
}

export async function registerCustomer(app: NestExpressApplication) {
  const input = customerInput();
  const res = await request(app.getHttpServer())
    .post('/v1/auth/register/customer')
    .send(input)
    .expect(201);
  const tokens = await login(app, input.email, input.password);
  return {
    ...input,
    ...(res.body as { customerId: string; userId: string }),
    ...tokens,
  };
}

export async function registerMerchant(app: NestExpressApplication) {
  const input = merchantInput();
  const res = await request(app.getHttpServer())
    .post('/v1/auth/register/merchant')
    .send(input)
    .expect(201);
  const tokens = await login(app, input.email, input.password);
  return {
    ...input,
    ...(res.body as { merchantId: string; userId: string }),
    ...tokens,
  };
}

/** Admins have no sign-up endpoint: created through the service, like the seed does. */
export async function createAdmin(app: NestExpressApplication) {
  const email = `admin-${unique().toLowerCase()}@example.com`;
  await app
    .get(RegistrationService)
    .registerAdmin({ email, password: PASSWORD });
  return { email, ...(await login(app, email, PASSWORD)) };
}

/** A customer with a credit limit already assigned. */
export async function customerWithCredit(
  app: NestExpressApplication,
  limitCents: number,
) {
  const customer = await registerCustomer(app);
  await app.get(CreditLinesService).setLimit(customer.customerId, limitCents);
  return customer;
}

/** An approved merchant, ready to sell. */
export async function activeMerchant(
  app: NestExpressApplication,
  commissionBps = 350,
) {
  const merchant = await registerMerchant(app);
  await app.get(MerchantsService).approve(merchant.merchantId, commissionBps);
  return merchant;
}
