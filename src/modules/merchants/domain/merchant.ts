import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';

export const MerchantStatus = {
  /** Self-registered; cannot sell until an admin sets the commission and approves it. */
  PENDING_APPROVAL: 'PENDING_APPROVAL',
  ACTIVE: 'ACTIVE',
  SUSPENDED: 'SUSPENDED',
} as const;

export type MerchantStatus =
  (typeof MerchantStatus)[keyof typeof MerchantStatus];

export const MAX_COMMISSION_BPS = 10_000;

/** Only a pending merchant can be approved, with a commission between 0 and 100 %. */
export function assertCanApprove(
  status: MerchantStatus,
  commissionBps: number,
): void {
  if (
    !Number.isInteger(commissionBps) ||
    commissionBps < 0 ||
    commissionBps > MAX_COMMISSION_BPS
  ) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      `The commission must be a whole number of basis points between 0 and ${MAX_COMMISSION_BPS}.`,
    );
  }

  if (status !== MerchantStatus.PENDING_APPROVAL) {
    throw new AppError(
      ErrorCode.INVALID_STATE_TRANSITION,
      `Merchant is ${status}; only ${MerchantStatus.PENDING_APPROVAL} merchants can be approved.`,
      { currentStatus: status },
    );
  }
}

/** Only an approved, active merchant can sell: it has an agreed commission. */
export function assertCanSell(status: MerchantStatus): void {
  if (status !== MerchantStatus.ACTIVE) {
    throw new AppError(
      ErrorCode.MERCHANT_NOT_ACTIVE,
      `The merchant is ${status} and cannot sell.`,
      { merchantStatus: status },
    );
  }
}
