import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';

export const PaymentStatus = {
  /** Recorded, not yet sent to the processor. */
  CREATED: 'CREATED',
  /** An attempt is in flight (or its owner crashed: the lease tells). */
  PROCESSING: 'PROCESSING',
  SUCCEEDED: 'SUCCEEDED',
  /**
   * Declined, or retries exhausted. Never retried; reconciliation may still
   * find the charge went through (ambiguous timeout) and move it to SUCCEEDED.
   */
  FAILED: 'FAILED',
  /** Transient failure or ambiguous timeout: the worker tries again. */
  REQUIRES_RETRY: 'REQUIRES_RETRY',
  /** Only by an explicit reversal. */
  REVERSED: 'REVERSED',
} as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];
export const PAYMENT_STATUSES = Object.values(PaymentStatus);

const { CREATED, PROCESSING, SUCCEEDED, FAILED, REQUIRES_RETRY, REVERSED } =
  PaymentStatus;

/**
 * Every allowed move. PROCESSING -> PROCESSING is crash recovery: the lease of
 * an attempt expired with no outcome recorded, so it is attempted again with
 * the same processor reference (the processor deduplicates it).
 */
const TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  [CREATED]: [PROCESSING],
  [PROCESSING]: [SUCCEEDED, FAILED, REQUIRES_RETRY, PROCESSING],
  [REQUIRES_RETRY]: [PROCESSING],
  [SUCCEEDED]: [REVERSED],
  // Only reconciliation: the processor's records show the charge went through.
  [FAILED]: [SUCCEEDED],
  [REVERSED]: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: PaymentStatus, to: PaymentStatus): void {
  if (!canTransition(from, to)) {
    throw new AppError(
      ErrorCode.INVALID_STATE_TRANSITION,
      `A payment cannot go from ${from} to ${to}.`,
      { from, to },
    );
  }
}

/** Statuses in which money may still move: they count against the balance. */
export const IN_FLIGHT_STATUSES: readonly PaymentStatus[] = [
  CREATED,
  PROCESSING,
  REQUIRES_RETRY,
];
