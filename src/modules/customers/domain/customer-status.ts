import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';

export const CustomerStatus = {
  ACTIVE: 'ACTIVE',
  /** Delinquent: cannot purchase until overdue installments and the late fee are paid. */
  BLOCKED: 'BLOCKED',
  CLOSED: 'CLOSED',
} as const;

export type CustomerStatus =
  (typeof CustomerStatus)[keyof typeof CustomerStatus];

/** Blocked (delinquent) and closed accounts cannot take on new credit. */
export function assertCanPurchase(status: CustomerStatus): void {
  if (status !== CustomerStatus.ACTIVE) {
    throw new AppError(
      ErrorCode.CUSTOMER_BLOCKED,
      status === CustomerStatus.BLOCKED
        ? 'The account is blocked for late payment. Pay the overdue installments and the late fee to unblock it.'
        : 'The account is closed.',
      { customerStatus: status },
    );
  }
}
