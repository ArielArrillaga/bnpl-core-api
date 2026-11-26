import type { INestApplicationContext } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RegistrationService } from '../modules/auth/application/registration.service.js';
import { CreditLinesService } from '../modules/credit/application/credit-lines.service.js';
import { MerchantsService } from '../modules/merchants/application/merchants.service.js';
import { MerchantStatus } from '../modules/merchants/domain/merchant.js';
import { PurchasesService } from '../modules/purchases/application/purchases.service.js';
import { UsersService } from '../modules/users/application/users.service.js';

/** Local demo accounts. Never used outside development (the seed refuses to run in production). */
export const DEMO_USERS = {
  admin: { email: 'admin@bnpl.local', password: 'admin-demo-password' },
  customer: {
    email: 'customer@bnpl.local',
    password: 'customer-demo-password',
    fullName: 'Ana Demo',
    documentNumber: 'V-10000001',
    limitCents: 100_000,
  },
  merchant: {
    email: 'merchant@bnpl.local',
    password: 'merchant-demo-password',
    legalName: 'Demo Electronics C.A.',
    taxId: 'J-40000001-1',
    commissionBps: 350,
  },
  /** Bought 20 days ago and never paid: the delinquency job blocks this one. */
  lateCustomer: {
    email: 'late@bnpl.local',
    password: 'late-demo-password',
    fullName: 'Luis Moroso',
    documentNumber: 'V-10000002',
    limitCents: 100_000,
    purchaseCents: 20_000,
    daysAgo: 20,
  },
} as const;

/** Idempotent: running it twice creates nothing new. Goes through the same services as the API. */
export async function seedDemoData(
  app: INestApplicationContext,
): Promise<string[]> {
  const users = app.get(UsersService);
  const registration = app.get(RegistrationService);
  const done: string[] = [];
  const { admin, customer, merchant, lateCustomer } = DEMO_USERS;

  if (!(await users.findByEmail(admin.email))) {
    await registration.registerAdmin(admin);
    done.push(`admin ${admin.email}`);
  }

  if (!(await users.findByEmail(customer.email))) {
    const { customerId } = await registration.registerCustomer(customer);
    await app.get(CreditLinesService).setLimit(customerId, customer.limitCents);
    done.push(
      `customer ${customer.email} (limit ${customer.limitCents} cents)`,
    );
  }

  if (!(await users.findByEmail(merchant.email))) {
    const { merchantId } = await registration.registerMerchant(merchant);
    await app.get(MerchantsService).approve(merchantId, merchant.commissionBps);
    done.push(`merchant ${merchant.email} (${merchant.commissionBps} bps)`);
  }

  // Sanity check that the demo merchant ended up sellable, even if seeded earlier.
  const merchantUser = await users.findByEmail(merchant.email);
  const merchantRow = merchantUser
    ? await app.get(MerchantsService).findByUserId(merchantUser.id)
    : null;
  if (merchantRow?.status !== MerchantStatus.ACTIVE) {
    throw new Error('Demo merchant exists but is not ACTIVE');
  }

  if (!(await users.findByEmail(lateCustomer.email))) {
    const { customerId, userId } =
      await registration.registerCustomer(lateCustomer);
    await app
      .get(CreditLinesService)
      .setLimit(customerId, lateCustomer.limitCents);
    const purchase = await app.get(PurchasesService).create(userId, {
      merchantId: merchantRow.id,
      totalCents: lateCustomer.purchaseCents,
      installmentsCount: 3,
      externalReference: 'DEMO-LATE',
    });
    // Demo only: move the plan into the past so it is already overdue.
    await app
      .get(DataSource)
      .query(
        'UPDATE installments SET due_date = due_date - $2::int WHERE purchase_id = $1',
        [purchase.id, lateCustomer.daysAgo],
      );
    done.push(
      `customer ${lateCustomer.email} with a purchase ${lateCustomer.daysAgo} days overdue`,
    );
  }

  return done;
}
