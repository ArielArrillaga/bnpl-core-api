import fc from 'fast-check';
import { AppError } from '../../../common/errors/app-error.js';
import { Money } from '../../../common/money/money.js';
import { retryDelayMs } from '../../../common/retry/backoff.js';
import {
  assertTransition,
  canTransition,
  PAYMENT_STATUSES,
  type PaymentStatus,
} from './payment-status.js';
import { allocatePayment, AllocationTarget, type Debt } from './waterfall.js';

describe('payment state machine', () => {
  const allowed = new Set([
    'CREATED>PROCESSING',
    'PROCESSING>SUCCEEDED',
    'PROCESSING>FAILED',
    'PROCESSING>REQUIRES_RETRY',
    'PROCESSING>PROCESSING',
    'REQUIRES_RETRY>PROCESSING',
    'SUCCEEDED>REVERSED',
    'FAILED>SUCCEEDED', // reconciliation only
  ]);
  const pairs = PAYMENT_STATUSES.flatMap((from) =>
    PAYMENT_STATUSES.map((to) => [from, to] as [PaymentStatus, PaymentStatus]),
  );

  it.each(pairs)('%s -> %s', (from, to) => {
    const ok = allowed.has(`${from}>${to}`);
    expect(canTransition(from, to)).toBe(ok);
    if (ok) {
      expect(() => assertTransition(from, to)).not.toThrow();
    } else {
      expect(() => assertTransition(from, to)).toThrow(AppError);
    }
  });
});

describe('retryDelayMs', () => {
  const policy = { baseDelayMs: 1000, maxDelayMs: 60_000 };

  it('doubles per attempt, between half and all of the ceiling', () => {
    expect(retryDelayMs(1, policy, () => 0)).toBe(500);
    expect(retryDelayMs(1, policy, () => 0.999_999)).toBe(1000);
    expect(retryDelayMs(2, policy, () => 0)).toBe(1000);
    expect(retryDelayMs(3, policy, () => 0)).toBe(2000);
    expect(retryDelayMs(4, policy, () => 0.5)).toBe(6000);
  });

  it('never exceeds the cap, even after many attempts', () => {
    expect(retryDelayMs(50, policy, () => 0.999_999)).toBe(60_000);
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.double({ min: 0, max: 0.999_999, noNaN: true }),
        (attempt, r) => {
          const delay = retryDelayMs(attempt, policy, () => r);
          expect(delay).toBeGreaterThanOrEqual(250);
          expect(delay).toBeLessThanOrEqual(60_000);
        },
      ),
    );
  });

  it('rejects attempt numbers below 1', () => {
    expect(() => retryDelayMs(0, policy)).toThrow();
  });
});

describe('allocatePayment (waterfall)', () => {
  const usd = (cents: number) => Money.of(cents);
  const installment = (
    id: string,
    dueDate: string,
    cents: number,
    sortKey = id,
  ): Debt => ({
    targetType: AllocationTarget.INSTALLMENT,
    targetId: id,
    outstanding: usd(cents),
    dueDate,
    sortKey,
  });
  const fee = (id: string, cents: number): Debt => ({
    targetType: AllocationTarget.LATE_FEE,
    targetId: id,
    outstanding: usd(cents),
    dueDate: '2026-12-31',
    sortKey: id,
  });
  const summary = (allocations: ReturnType<typeof allocatePayment>) =>
    allocations.map((a) => [a.targetId, a.amount.cents]);

  it('pays late fees, then the oldest overdue, then the nearest upcoming', () => {
    const debts = [
      installment('upcoming', '2026-12-09', 2500),
      installment('overdue-new', '2026-11-20', 2500),
      fee('fee', 500),
      installment('overdue-old', '2026-11-06', 2500),
    ];

    expect(summary(allocatePayment(usd(6000), debts))).toEqual([
      ['fee', 500],
      ['overdue-old', 2500],
      ['overdue-new', 2500],
      ['upcoming', 500],
    ]);
  });

  it('breaks ties on the same due date with the sort key', () => {
    const debts = [
      installment('b', '2026-12-09', 100, 'p2#1'),
      installment('a', '2026-12-09', 100, 'p1#1'),
    ];
    expect(summary(allocatePayment(usd(150), debts))).toEqual([
      ['a', 100],
      ['b', 50],
    ]);
  });

  it('skips debts already settled', () => {
    expect(
      summary(
        allocatePayment(usd(100), [
          installment('paid', '2026-11-01', 0),
          installment('open', '2026-11-15', 300),
        ]),
      ),
    ).toEqual([['open', 100]]);
  });

  it('rejects paying more than is owed', () => {
    expect(() =>
      allocatePayment(usd(301), [installment('a', '2026-11-15', 300)]),
    ).toThrow(
      expect.objectContaining({
        code: 'PAYMENT_EXCEEDS_BALANCE',
        extensions: { outstandingCents: 300, requestedCents: 301 },
      }),
    );
  });

  it('allocates exactly the amount paid, never more than each debt', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 100_000 }), {
          minLength: 1,
          maxLength: 12,
        }),
        fc.double({ min: 0.000_001, max: 1, noNaN: true }),
        (amounts, share) => {
          const debts = amounts.map((cents, i) =>
            installment(
              `i${i}`,
              `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
              cents,
            ),
          );
          const owed = amounts.reduce((a, b) => a + b, 0);
          const paid = Math.max(1, Math.floor(owed * share));
          const allocations = allocatePayment(usd(paid), debts);

          expect(allocations.reduce((s, a) => s + a.amount.cents, 0)).toBe(
            paid,
          );
          for (const a of allocations) {
            const debt = debts.find((d) => d.targetId === a.targetId)!;
            expect(a.amount.cents).toBeLessThanOrEqual(debt.outstanding.cents);
            expect(a.amount.isPositive()).toBe(true);
          }
        },
      ),
    );
  });
});
