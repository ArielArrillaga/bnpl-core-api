import type { IsoDate } from '../../../common/clock/business-date.js';
import { CustomerStatus } from '../../customers/domain/customer-status.js';

/** Why a customer was blocked. Only delinquency blocks are lifted automatically. */
export const BlockReason = {
  DELINQUENCY: 'DELINQUENCY',
} as const;

const MS_PER_DAY = 86_400_000;

/** Whole calendar days from `from` to `to` (negative if `to` is earlier). */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      MS_PER_DAY,
  );
}

/** 0 on the due date itself and before it; 1 the day after, and so on. */
export function daysOverdue(dueDate: IsoDate, today: IsoDate): number {
  return Math.max(0, daysBetween(dueDate, today));
}

/**
 * An installment is overdue the day after its due date. The customer is
 * blocked once the oldest one is overdue MORE than `blockAfterDays` days:
 * with 3, day 3 is still a grace day and day 4 blocks.
 */
export function shouldBlock(
  oldestOverdueDueDate: IsoDate,
  today: IsoDate,
  blockAfterDays: number,
): boolean {
  return daysOverdue(oldestOverdueDueDate, today) > blockAfterDays;
}

export interface DelinquencyState {
  status: CustomerStatus;
  blockedReason: string | null;
  /** Installments due before today and not fully paid. */
  overdueInstallments: number;
  /** Late fees still owed. */
  pendingLateFees: number;
}

/**
 * A delinquency block is lifted when nothing overdue and no late fee is left.
 * Blocks for any other reason (or closed accounts) stay as they are.
 */
export function canUnblock(state: DelinquencyState): boolean {
  return (
    state.status === CustomerStatus.BLOCKED &&
    state.blockedReason === BlockReason.DELINQUENCY &&
    state.overdueInstallments === 0 &&
    state.pendingLateFees === 0
  );
}
