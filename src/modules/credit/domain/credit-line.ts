import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';

/** Revolving credit: `used` is derived, never stored, so it cannot drift. */
export interface CreditBalance {
  limitCents: number;
  availableCents: number;
}

export function usedCents(balance: CreditBalance): number {
  return balance.limitCents - balance.availableCents;
}

/**
 * Moves the limit while keeping what is already in use. A new limit below the
 * amount in use is rejected rather than clamped: clamping `available` to 0
 * would break `used = limit - available` and silently lose debt information.
 */
export function reassignLimit(
  current: CreditBalance,
  newLimitCents: number,
): CreditBalance {
  if (!Number.isSafeInteger(newLimitCents) || newLimitCents < 0) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      'The credit limit must be a non-negative whole number of cents.',
    );
  }

  const used = usedCents(current);
  const availableCents = newLimitCents - used;

  if (availableCents < 0) {
    throw new AppError(
      ErrorCode.CREDIT_LIMIT_BELOW_USED,
      `The new limit is below the ${used} cents already in use.`,
      { usedCents: used, requestedLimitCents: newLimitCents },
    );
  }

  return { limitCents: newLimitCents, availableCents };
}

/** Takes `amountCents` out of available credit for a purchase. */
export function reserve(
  current: CreditBalance,
  amountCents: number,
): CreditBalance {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      'A credit reservation must be a positive whole number of cents.',
    );
  }

  if (amountCents > current.availableCents) {
    throw new AppError(
      ErrorCode.INSUFFICIENT_CREDIT,
      'Available credit is lower than the financed amount.',
      { availableCents: current.availableCents, requestedCents: amountCents },
    );
  }

  return {
    limitCents: current.limitCents,
    availableCents: current.availableCents - amountCents,
  };
}
