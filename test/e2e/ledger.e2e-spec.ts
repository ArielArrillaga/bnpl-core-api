import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppError } from '../../src/common/errors/app-error.js';
import { Money } from '../../src/common/money/money.js';
import { LedgerService } from '../../src/modules/ledger/application/ledger.service.js';
import { purchasePosting } from '../../src/modules/ledger/domain/posting.js';
import {
  activeMerchant,
  createAdmin,
  customerWithCredit,
} from '../helpers/fixtures.js';
import { createMigratedTestApp } from '../helpers/test-app.js';

type Session = { accessToken: string };
type Customer = Session & { customerId: string };
type Entry = { accountCode: string; direction: string; amountCents: number };

describe('Double-entry ledger (e2e)', () => {
  let app: NestExpressApplication;
  let db: DataSource;
  let ledger: LedgerService;
  let admin: Session;
  let merchant: Session & { merchantId: string };

  const as = (session: Session) => ({
    get: (url: string) =>
      request(app.getHttpServer())
        .get(url)
        .auth(session.accessToken, { type: 'bearer' }),
  });
  const buy = (customer: Customer, totalCents: number, key = randomUUID()) =>
    request(app.getHttpServer())
      .post('/v1/purchases')
      .auth(customer.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send({
        merchantId: merchant.merchantId,
        totalCents,
        installmentsCount: 3,
      });
  const transactionsOf = async (referenceId: string) =>
    (
      await as(admin)
        .get(`/v1/admin/ledger/transactions?referenceId=${referenceId}`)
        .expect(200)
    ).body as { kind: string; entries: Entry[] }[];
  const balanceOf = async (code: string) => {
    const res = await as(admin)
      .get(`/v1/admin/ledger/balances?prefix=${code}`)
      .expect(200);
    const account = (
      res.body.accounts as { code: string; balanceCents: number }[]
    ).find((a) => a.code === code);
    return account?.balanceCents ?? 0;
  };
  const summary = (entries: Entry[]) =>
    entries.map((e) => [e.direction, e.accountCode, e.amountCents]);

  beforeAll(async () => {
    app = await createMigratedTestApp();
    db = app.get(DataSource);
    ledger = app.get(LedgerService);
    admin = await createAdmin(app);
    merchant = await activeMerchant(app, 350);
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('purchase posting', () => {
    it('books the purchase: receivable = total, payable = net, revenue = commission', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const revenueBefore = await balanceOf('COMMISSION_REVENUE');

      const purchase = (await buy(customer, 10_000).expect(201)).body as {
        id: string;
      };

      const [txn] = await transactionsOf(purchase.id);
      expect(txn.kind).toBe('PURCHASE');
      expect(summary(txn.entries)).toEqual([
        ['DEBIT', `CUSTOMER_RECEIVABLE:${customer.customerId}`, 10_000],
        ['CREDIT', `MERCHANT_PAYABLE:${merchant.merchantId}`, 9650],
        ['CREDIT', 'COMMISSION_REVENUE', 350],
      ]);
      expect(
        await balanceOf(`CUSTOMER_RECEIVABLE:${customer.customerId}`),
      ).toBe(10_000);
      expect(await balanceOf('COMMISSION_REVENUE')).toBe(revenueBefore + 350);
    });

    it('keeps each receivable equal to the unpaid installments of that customer', async () => {
      const customer = await customerWithCredit(app, 100_000);
      await buy(customer, 10_001).expect(201);
      await buy(customer, 33_333).expect(201);

      const [{ owed }] = await db.query<{ owed: string }[]>(
        'SELECT SUM(amount_cents - paid_cents) AS owed FROM installments WHERE customer_id = $1',
        [customer.customerId],
      );
      expect(
        await balanceOf(`CUSTOMER_RECEIVABLE:${customer.customerId}`),
      ).toBe(Number(owed));
    });

    it('books nothing for a rejected purchase, and once for a replayed one', async () => {
      const customer = await customerWithCredit(app, 1000);
      const before = await ledger.totals();

      await buy(customer, 50_000).expect(422);
      expect(await ledger.totals()).toEqual(before);

      await db.query(
        'UPDATE credit_lines SET limit_cents = 100000, available_cents = 100000 WHERE customer_id = $1',
        [customer.customerId],
      );
      const key = randomUUID();
      const first = await buy(customer, 10_000, key).expect(201);
      await buy(customer, 10_000, key).expect(201);

      expect(await transactionsOf(first.body.id as string)).toHaveLength(1);
    });

    it('refuses to post the same purchase twice', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const purchase = (await buy(customer, 10_000).expect(201)).body as {
        id: string;
      };

      const again = db.transaction((manager) =>
        ledger.post(
          manager,
          purchasePosting({
            purchaseId: purchase.id,
            customerId: customer.customerId,
            merchantId: merchant.merchantId,
            total: Money.of(10_000),
            commission: Money.of(350),
          }),
        ),
      );

      await expect(again).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
    });
  });

  describe('invariants', () => {
    it('sums to zero globally after a burst of concurrent purchases', async () => {
      const customers = await Promise.all(
        Array.from({ length: 4 }, () => customerWithCredit(app, 30_000)),
      );

      const results = await Promise.all(
        customers.flatMap((customer) =>
          Array.from({ length: 5 }, (_, i) => buy(customer, 7_777 + i * 1001)),
        ),
      );
      expect(results.some((r) => r.status === 201)).toBe(true);
      expect(results.some((r) => r.status === 422)).toBe(true);

      const totals = await ledger.totals();
      expect(totals.debitsCents).toBe(totals.creditsCents);
      expect(totals.debitsCents).toBeGreaterThan(0);

      const [{ net }] = await db.query<{ net: string }[]>(
        `SELECT COALESCE(SUM(CASE direction WHEN 'DEBIT' THEN amount_cents ELSE -amount_cents END), 0) AS net
           FROM ledger_entries`,
      );
      expect(Number(net)).toBe(0);

      const unbalanced = await db.query(
        `SELECT transaction_id FROM ledger_entries
          GROUP BY transaction_id
         HAVING SUM(CASE direction WHEN 'DEBIT' THEN amount_cents ELSE -amount_cents END) <> 0`,
      );
      expect(unbalanced).toEqual([]);

      // Every purchase that succeeded is booked exactly once.
      const [{ purchases, postings }] = await db.query<
        { purchases: string; postings: string }[]
      >(
        `SELECT (SELECT count(*) FROM purchases) AS purchases,
                (SELECT count(*) FROM ledger_transactions WHERE kind = 'PURCHASE') AS postings`,
      );
      expect(Number(postings)).toBe(Number(purchases));
    });

    it('reports balanced totals on the admin endpoint, and only to admins', async () => {
      const res = await as(admin).get('/v1/admin/ledger/balances').expect(200);
      expect(res.body.totals.balanced).toBe(true);
      expect(res.body.totals.debitsCents).toBe(res.body.totals.creditsCents);

      const customer = await customerWithCredit(app, 0);
      await as(customer).get('/v1/admin/ledger/balances').expect(403);
      await as(admin)
        .get('/v1/admin/ledger/balances?prefix=bad%20prefix')
        .expect(400);
    });

    it('rejects an unbalanced transaction at COMMIT, even when written by hand', async () => {
      const [account] = await db.query<{ id: string }[]>(
        `SELECT id FROM ledger_accounts WHERE code = 'COMMISSION_REVENUE'`,
      );

      const write = db.transaction(async (manager) => {
        const txnId = randomUUID();
        await manager.query(
          `INSERT INTO ledger_transactions (id, kind, reference_id, description)
           VALUES ($1, 'WRITE_OFF', $2, 'hand-made')`,
          [txnId, randomUUID()],
        );
        await manager.query(
          `INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_cents)
           VALUES ($1, $2, $3, 'DEBIT', 100)`,
          [randomUUID(), txnId, account.id],
        );
      });

      await expect(write).rejects.toThrow(/unbalanced/);
      const [{ n }] = await db.query<{ n: string }[]>(
        `SELECT count(*) AS n FROM ledger_transactions WHERE description = 'hand-made'`,
      );
      expect(Number(n)).toBe(0);
    });

    it.each([
      'UPDATE ledger_entries SET amount_cents = amount_cents + 1',
      'DELETE FROM ledger_entries',
      'UPDATE ledger_transactions SET description = $$edited$$',
      'DELETE FROM ledger_accounts',
      'TRUNCATE ledger_entries',
    ])('is append-only: %s fails', async (sql) => {
      await expect(db.query(sql)).rejects.toThrow(/append-only/);
    });
  });

  describe('reversals', () => {
    it('undoes a purchase posting with its mirror image', async () => {
      const customer = await customerWithCredit(app, 100_000);
      const purchase = (await buy(customer, 20_000).expect(201)).body as {
        id: string;
      };
      const receivable = `CUSTOMER_RECEIVABLE:${customer.customerId}`;
      const revenueBefore = await balanceOf('COMMISSION_REVENUE');
      const [original] = await db.query<{ id: string }[]>(
        `SELECT id FROM ledger_transactions WHERE kind = 'PURCHASE' AND reference_id = $1`,
        [purchase.id],
      );

      await db.transaction((manager) => ledger.reverse(manager, original.id));

      expect(await balanceOf(receivable)).toBe(0);
      expect(await balanceOf('COMMISSION_REVENUE')).toBe(revenueBefore - 700);
      const txns = await transactionsOf(purchase.id);
      expect(txns.map((t) => t.kind)).toEqual(['PURCHASE', 'REVERSAL']);
      expect(summary(txns[1].entries)).toEqual([
        ['CREDIT', receivable, 20_000],
        ['DEBIT', `MERCHANT_PAYABLE:${merchant.merchantId}`, 19_300],
        ['DEBIT', 'COMMISSION_REVENUE', 700],
      ]);

      // Not twice, and a reversal is not itself reversible.
      await expect(
        db.transaction((manager) => ledger.reverse(manager, original.id)),
      ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
      const [reversal] = await db.query<{ id: string }[]>(
        `SELECT id FROM ledger_transactions WHERE kind = 'REVERSAL' AND reference_id = $1`,
        [original.id],
      );
      await expect(
        db.transaction((manager) => ledger.reverse(manager, reversal.id)),
      ).rejects.toBeInstanceOf(AppError);
    });
  });
});
