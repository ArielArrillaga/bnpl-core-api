import { addDays, type IsoDate } from '../../../common/clock/business-date.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { Money } from '../../../common/money/money.js';

/** What the business offers; comes from configuration. */
export interface PlanPolicy {
  allowedInstallmentCounts: readonly number[];
  intervalDays: number;
  /** Share of the total collected at checkout, in basis points (2500 = 25 %). */
  downPaymentBps: number;
}

export interface PlanRequest {
  total: Money;
  installmentsCount: number;
  /** The merchant's commission at the moment of purchase (snapshot). */
  commissionBps: number;
  /** Business date of the purchase; the down payment is due that day. */
  purchaseDate: IsoDate;
}

export interface PlannedInstallment {
  /** 0 is the down payment; 1..n are the financed installments. */
  number: number;
  amount: Money;
  dueDate: IsoDate;
}

export interface PurchasePlan {
  total: Money;
  downPayment: Money;
  /** What the customer owes after checkout; this is what consumes credit. */
  financed: Money;
  commissionBps: number;
  commission: Money;
  installments: PlannedInstallment[];
}

/**
 * Turns a purchase into its full schedule. Pure and deterministic.
 *
 * Invariants (property-tested): installment amounts sum exactly to the total;
 * financed installments differ by at most one cent, with leftover cents on the
 * last ones; due dates are `purchaseDate + k × intervalDays`.
 */
export function buildPurchasePlan(
  request: PlanRequest,
  policy: PlanPolicy,
): PurchasePlan {
  const { total, installmentsCount, commissionBps, purchaseDate } = request;

  if (!total.isPositive()) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      'The purchase total must be positive.',
    );
  }

  if (!policy.allowedInstallmentCounts.includes(installmentsCount)) {
    throw new AppError(
      ErrorCode.INVALID_PLAN,
      `${installmentsCount} installments is not an available plan.`,
      { allowedInstallmentCounts: [...policy.allowedInstallmentCounts] },
    );
  }

  const downPayment = total.percentageBps(policy.downPaymentBps);
  const financed = total.subtract(downPayment);
  const financedParts = financed.allocate(installmentsCount);

  if (financedParts.some((part) => part.isZero())) {
    throw new AppError(
      ErrorCode.INVALID_PLAN,
      'The amount is too small to split into that many installments.',
      { minimumFinancedCents: installmentsCount },
    );
  }

  const installments: PlannedInstallment[] = [
    ...(downPayment.isPositive()
      ? [{ number: 0, amount: downPayment, dueDate: purchaseDate }]
      : []),
    ...financedParts.map((amount, index) => ({
      number: index + 1,
      amount,
      dueDate: addDays(purchaseDate, policy.intervalDays * (index + 1)),
    })),
  ];

  return {
    total,
    downPayment,
    financed,
    commissionBps,
    commission: total.percentageBps(commissionBps),
    installments,
  };
}
