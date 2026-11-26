import fc from 'fast-check';
import type { AppError } from '../../../common/errors/app-error.js';
import { Money } from '../../../common/money/money.js';
import { buildPurchasePlan, type PlanPolicy } from './purchase-plan.js';

const policy: PlanPolicy = {
  allowedInstallmentCounts: [3, 6],
  intervalDays: 14,
  downPaymentBps: 2500,
};

const plan = (totalCents: number, installmentsCount = 3, commissionBps = 350) =>
  buildPurchasePlan(
    {
      total: Money.of(totalCents),
      installmentsCount,
      commissionBps,
      purchaseDate: '2026-11-25',
    },
    policy,
  );

const summary = (p: ReturnType<typeof plan>) =>
  p.installments.map((i) => [i.number, i.amount.cents, i.dueDate]);

function errorOf(fn: () => unknown): AppError {
  try {
    fn();
  } catch (error) {
    return error as AppError;
  }
  throw new Error('expected an error');
}

describe('buildPurchasePlan', () => {
  it('builds the reference example: USD 100, 25 % down, 3 × 14 days, 3.5 % commission', () => {
    const result = plan(10_000);

    expect(result.downPayment.cents).toBe(2500);
    expect(result.financed.cents).toBe(7500);
    expect(result.commission.cents).toBe(350);
    expect(summary(result)).toEqual([
      [0, 2500, '2026-11-25'],
      [1, 2500, '2026-12-09'],
      [2, 2500, '2026-12-23'],
      [3, 2500, '2027-01-06'],
    ]);
  });

  it('puts leftover cents on the last installments', () => {
    // 1001 → down 250 (250.25 rounded), financed 751 → 250, 250, 251
    const result = plan(1001);

    expect(result.downPayment.cents).toBe(250);
    expect(summary(result).map(([, cents]) => cents)).toEqual([
      250, 250, 250, 251,
    ]);
  });

  it('supports the 6-installment plan', () => {
    const result = plan(60_000, 6);

    expect(result.installments).toHaveLength(7);
    // 2026-11-25 + 6 × 14 = 84 days
    expect(result.installments.at(-1)?.dueDate).toBe('2027-02-17');
  });

  it('skips installment 0 when there is no down payment', () => {
    const result = buildPurchasePlan(
      {
        total: Money.of(900),
        installmentsCount: 3,
        commissionBps: 0,
        purchaseDate: '2026-11-25',
      },
      { ...policy, downPaymentBps: 0 },
    );

    expect(summary(result)).toEqual([
      [1, 300, '2026-12-09'],
      [2, 300, '2026-12-23'],
      [3, 300, '2027-01-06'],
    ]);
  });

  it('rounds the commission half-even', () => {
    // 4500 × 350 / 10000 = 157.5 → 158 (tie, 158 is even)
    expect(plan(4500).commission.cents).toBe(158);
    // 1500 × 350 / 10000 = 52.5 → 52 (tie, 52 is even)
    expect(plan(1500).commission.cents).toBe(52);
  });

  it('rejects a plan that is not offered (422 INVALID_PLAN)', () => {
    const error = errorOf(() => plan(10_000, 4));

    expect(error.code).toBe('INVALID_PLAN');
    expect(error.extensions).toEqual({ allowedInstallmentCounts: [3, 6] });
  });

  it('rejects an amount too small to split', () => {
    // total 3 → down 1 (0.75 rounded), financed 2 over 3 installments → a zero installment
    expect(errorOf(() => plan(3)).code).toBe('INVALID_PLAN');
  });

  it.each([0, -100])('rejects a non-positive total (%i)', (cents) => {
    expect(errorOf(() => plan(cents)).code).toBe('VALIDATION_ERROR');
  });

  // For ANY total and plan: no cent is lost, and the schedule is well formed.
  it('always schedules exactly the total (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 1_000_000_000 }),
        fc.constantFrom(3, 6),
        fc.integer({ min: 0, max: 9999 }),
        (totalCents, count, downPaymentBps) => {
          const build = () =>
            buildPurchasePlan(
              {
                total: Money.of(totalCents),
                installmentsCount: count,
                commissionBps: 350,
                purchaseDate: '2026-11-25',
              },
              { ...policy, downPaymentBps },
            );

          // A financed amount below one cent per installment must be refused,
          // never turned into a zero installment.
          const financedCents =
            totalCents -
            Money.of(totalCents).percentageBps(downPaymentBps).cents;
          if (financedCents < count) {
            return errorOf(build).code === 'INVALID_PLAN';
          }

          const result = build();
          const financed = result.installments.filter((i) => i.number > 0);
          const sum = (xs: typeof financed) =>
            xs.reduce((acc, i) => acc + i.amount.cents, 0);
          const amounts = financed.map((i) => i.amount.cents);

          return (
            sum(result.installments) === totalCents &&
            sum(financed) === result.financed.cents &&
            financed.length === count &&
            Math.max(...amounts) - Math.min(...amounts) <= 1 &&
            amounts.every((c) => c > 0)
          );
        },
      ),
    );
  });
});
