import type { IsoDate } from '../../../common/clock/business-date.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { Money } from '../../../common/money/money.js';

export const AllocationTarget = {
  LATE_FEE: 'LATE_FEE',
  INSTALLMENT: 'INSTALLMENT',
} as const;
export type AllocationTarget =
  (typeof AllocationTarget)[keyof typeof AllocationTarget];
export const ALLOCATION_TARGETS = Object.values(AllocationTarget);

export interface Debt {
  targetType: AllocationTarget;
  targetId: string;
  /** What is still owed on it. */
  outstanding: Money;
  /** Installments: the due date. Late fees: when they were charged. */
  dueDate: IsoDate;
  /** Stable tie-breaker for debts due the same day (purchase id + number). */
  sortKey: string;
}

export interface Allocation {
  targetType: AllocationTarget;
  targetId: string;
  amount: Money;
}

/**
 * The payment waterfall:
 *   1. late fees,
 *   2. overdue installments, oldest first,
 *   3. upcoming installments, nearest first.
 * Overdue installments are by definition due before upcoming ones, so (2)
 * and (3) are one ordering by due date. Each debt is paid in full before the
 * next one gets anything; the last one paid may be partial.
 */
export function allocatePayment(amount: Money, debts: Debt[]): Allocation[] {
  if (!amount.isPositive()) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      'A payment must be a positive amount.',
    );
  }
  const ordered = [...debts]
    .filter((debt) => debt.outstanding.isPositive())
    .sort(
      (a, b) =>
        rank(a.targetType) - rank(b.targetType) ||
        compare(a.dueDate, b.dueDate) ||
        compare(a.sortKey, b.sortKey),
    );

  const owed = ordered.reduce(
    (total, debt) => total.add(debt.outstanding),
    Money.zero(amount.currency),
  );
  if (amount.greaterThan(owed)) {
    throw new AppError(
      ErrorCode.PAYMENT_EXCEEDS_BALANCE,
      'The payment is larger than what is owed.',
      { outstandingCents: owed.cents, requestedCents: amount.cents },
    );
  }

  const allocations: Allocation[] = [];
  let remaining = amount;
  for (const debt of ordered) {
    if (remaining.isZero()) break;
    const portion = remaining.lessThan(debt.outstanding)
      ? remaining
      : debt.outstanding;
    allocations.push({
      targetType: debt.targetType,
      targetId: debt.targetId,
      amount: portion,
    });
    remaining = remaining.subtract(portion);
  }
  return allocations;
}

const rank = (target: AllocationTarget) =>
  target === AllocationTarget.LATE_FEE ? 0 : 1;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
