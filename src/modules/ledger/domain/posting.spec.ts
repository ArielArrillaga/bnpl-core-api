import fc from 'fast-check';
import { AppError } from '../../../common/errors/app-error.js';
import { Money } from '../../../common/money/money.js';
import {
  AccountType,
  accountTypeOf,
  Direction,
  naturalBalance,
} from './chart-of-accounts.js';
import {
  assertBalanced,
  type Posting,
  type PostingLine,
  lateFeePosting,
  paymentPosting,
  purchasePosting,
  reversalPosting,
  settlementPosting,
  TransactionKind,
} from './posting.js';

const C = '01900000-0000-7000-8000-00000000000c';
const M = '01900000-0000-7000-8000-00000000000a';
const P = '01900000-0000-7000-8000-00000000000b';
const usd = (cents: number) => Money.of(cents);
const summary = (lines: PostingLine[]) =>
  lines.map((l) => [l.direction, l.accountCode, l.amount.cents]);
const posting = (lines: PostingLine[]): Posting => ({
  kind: TransactionKind.PURCHASE,
  referenceId: P,
  description: 'test',
  lines,
});
const debit = (accountCode: string, amount: Money) => ({
  accountCode,
  direction: Direction.DEBIT,
  amount,
});
const credit = (accountCode: string, amount: Money) => ({
  accountCode,
  direction: Direction.CREDIT,
  amount,
});

describe('chart of accounts', () => {
  it('types global and per-party accounts', () => {
    expect(accountTypeOf(`CUSTOMER_RECEIVABLE:${C}`)).toBe(AccountType.ASSET);
    expect(accountTypeOf(`MERCHANT_PAYABLE:${M}`)).toBe(AccountType.LIABILITY);
    expect(accountTypeOf('CASH_CLEARING')).toBe(AccountType.ASSET);
    expect(accountTypeOf('COMMISSION_REVENUE')).toBe(AccountType.REVENUE);
    expect(accountTypeOf('BAD_DEBT_EXPENSE')).toBe(AccountType.EXPENSE);
  });

  it.each([
    'NOPE',
    'CUSTOMER_RECEIVABLE',
    'CUSTOMER_RECEIVABLE:',
    'CASH_CLEARING:x',
    `MERCHANT_PAYABLE:${M}:extra`,
  ])('rejects the malformed code %s', (code) => {
    expect(() => accountTypeOf(code)).toThrow(/Unknown ledger account/);
  });

  it('reports balances in the natural sign of the account', () => {
    expect(naturalBalance(AccountType.ASSET, 10_000, 2500)).toBe(7500);
    expect(naturalBalance(AccountType.EXPENSE, 300, 0)).toBe(300);
    expect(naturalBalance(AccountType.LIABILITY, 0, 9650)).toBe(9650);
    expect(naturalBalance(AccountType.REVENUE, 0, 350)).toBe(350);
  });
});

describe('assertBalanced', () => {
  it('accepts debits equal to credits', () => {
    expect(() =>
      assertBalanced(
        posting([
          debit('CASH_CLEARING', usd(500)),
          credit(`CUSTOMER_RECEIVABLE:${C}`, usd(500)),
        ]),
      ),
    ).not.toThrow();
  });

  it('rejects an unbalanced posting', () => {
    expect(() =>
      assertBalanced(
        posting([
          debit('CASH_CLEARING', usd(500)),
          credit(`CUSTOMER_RECEIVABLE:${C}`, usd(499)),
        ]),
      ),
    ).toThrow(/unbalanced/);
  });

  it('rejects a single line, zero amounts, mixed currencies and unknown accounts', () => {
    expect(() =>
      assertBalanced(posting([debit('CASH_CLEARING', usd(1))])),
    ).toThrow(/two lines/);
    expect(() =>
      assertBalanced(
        posting([
          debit('CASH_CLEARING', usd(0)),
          credit('COMMISSION_REVENUE', usd(0)),
        ]),
      ),
    ).toThrow(/non-positive/);
    expect(() =>
      assertBalanced(
        posting([
          debit('CASH_CLEARING', usd(1)),
          credit('COMMISSION_REVENUE', Money.of(1, 'VES')),
        ]),
      ),
    ).toThrow(/currencies/);
    expect(() =>
      assertBalanced(
        posting([
          debit('SOMEWHERE', usd(1)),
          credit('COMMISSION_REVENUE', usd(1)),
        ]),
      ),
    ).toThrow(/Unknown ledger account/);
  });
});

describe('purchasePosting', () => {
  it('books the reference example: USD 100.00 at 3.50 %', () => {
    const result = purchasePosting({
      purchaseId: P,
      customerId: C,
      merchantId: M,
      total: usd(10_000),
      commission: usd(350),
    });

    expect(result).toMatchObject({
      kind: 'PURCHASE',
      referenceId: P,
    });
    expect(summary(result.lines)).toEqual([
      ['DEBIT', `CUSTOMER_RECEIVABLE:${C}`, 10_000],
      ['CREDIT', `MERCHANT_PAYABLE:${M}`, 9650],
      ['CREDIT', 'COMMISSION_REVENUE', 350],
    ]);
    expect(() => assertBalanced(result)).not.toThrow();
  });

  it('omits the commission line when the commission is zero', () => {
    const result = purchasePosting({
      purchaseId: P,
      customerId: C,
      merchantId: M,
      total: usd(10_000),
      commission: usd(0),
    });

    expect(summary(result.lines)).toEqual([
      ['DEBIT', `CUSTOMER_RECEIVABLE:${C}`, 10_000],
      ['CREDIT', `MERCHANT_PAYABLE:${M}`, 10_000],
    ]);
  });

  it('always balances, for any total and commission rate', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000_000 }),
        fc.integer({ min: 0, max: 9999 }),
        (cents, bps) => {
          const total = usd(cents);
          const result = purchasePosting({
            purchaseId: P,
            customerId: C,
            merchantId: M,
            total,
            commission: total.percentageBps(bps),
          });
          expect(() => assertBalanced(result)).not.toThrow();
        },
      ),
    );
  });
});

describe('reversalPosting', () => {
  it('mirrors every line and references the original transaction', () => {
    const original = purchasePosting({
      purchaseId: P,
      customerId: C,
      merchantId: M,
      total: usd(10_000),
      commission: usd(350),
    });

    const reversal = reversalPosting({
      id: 'txn-1',
      kind: original.kind,
      lines: original.lines,
    });

    expect(reversal).toMatchObject({ kind: 'REVERSAL', referenceId: 'txn-1' });
    expect(summary(reversal.lines)).toEqual([
      ['CREDIT', `CUSTOMER_RECEIVABLE:${C}`, 10_000],
      ['DEBIT', `MERCHANT_PAYABLE:${M}`, 9650],
      ['DEBIT', 'COMMISSION_REVENUE', 350],
    ]);
    expect(() => assertBalanced(reversal)).not.toThrow();
  });

  it('refuses to reverse a reversal', () => {
    expect(() =>
      reversalPosting({
        id: 'txn-2',
        kind: TransactionKind.REVERSAL,
        lines: [],
      }),
    ).toThrow(AppError);
  });
});

describe('paymentPosting and settlementPosting', () => {
  it('moves a payment from the receivable into cash', () => {
    const result = paymentPosting({
      paymentId: P,
      customerId: C,
      amount: usd(2500),
    });
    expect(result.kind).toBe('PAYMENT');
    expect(summary(result.lines)).toEqual([
      ['DEBIT', 'CASH_CLEARING', 2500],
      ['CREDIT', `CUSTOMER_RECEIVABLE:${C}`, 2500],
    ]);
    expect(() => assertBalanced(result)).not.toThrow();
  });

  it('pays the merchant out of cash', () => {
    const result = settlementPosting({
      settlementId: P,
      merchantId: M,
      net: usd(9650),
    });
    expect(result.kind).toBe('SETTLEMENT');
    expect(summary(result.lines)).toEqual([
      ['DEBIT', `MERCHANT_PAYABLE:${M}`, 9650],
      ['CREDIT', 'CASH_CLEARING', 9650],
    ]);
  });
});

describe('lateFeePosting', () => {
  it('adds the fee to the receivable and books it as revenue', () => {
    const result = lateFeePosting({
      lateFeeId: P,
      customerId: C,
      amount: usd(500),
    });
    expect(result.kind).toBe('LATE_FEE');
    expect(summary(result.lines)).toEqual([
      ['DEBIT', `CUSTOMER_RECEIVABLE:${C}`, 500],
      ['CREDIT', 'LATE_FEE_REVENUE', 500],
    ]);
    expect(() => assertBalanced(result)).not.toThrow();
  });
});
