import type { ProcessorRecord } from '../../payments/application/payment-processor.js';
import {
  IN_FLIGHT_STATUSES,
  PaymentStatus,
} from '../../payments/domain/payment-status.js';

export const DiscrepancyType = {
  /** The processor charged, and our books don't show it. */
  MISSING_IN_LEDGER: 'MISSING_IN_LEDGER',
  /** We booked a payment the processor has no record of. */
  MISSING_IN_PROCESSOR: 'MISSING_IN_PROCESSOR',
  AMOUNT_MISMATCH: 'AMOUNT_MISMATCH',
  /** Both have it, with outcomes that contradict each other. */
  STATUS_MISMATCH: 'STATUS_MISMATCH',
} as const;
export type DiscrepancyType =
  (typeof DiscrepancyType)[keyof typeof DiscrepancyType];
export const DISCREPANCY_TYPES = Object.values(DiscrepancyType);

/** Our side of a charge: what reconciliation needs from a payment. */
export interface BookedPayment {
  id: string;
  amountCents: number;
  currency: string;
  status: PaymentStatus;
}

/** One reference (our payment id), as each side has it. */
export interface ReconciliationEntry {
  reference: string;
  processor: ProcessorRecord | null;
  payment: BookedPayment | null;
}

export interface Discrepancy {
  type: DiscrepancyType;
  reference: string;
  paymentId: string | null;
  processorReference: string | null;
  /**
   * Safe to fix without a person: the processor charged a payment we gave
   * up on (an ambiguous timeout, then retries exhausted). The fix is to
   * apply the payment as if the processor had answered.
   */
  autoResolvable: boolean;
  details: Record<string, unknown>;
}

export interface ReconciliationResult {
  matched: number;
  /** Still being attempted: the retry worker settles them, not reconciliation. */
  inFlight: number;
  discrepancies: Discrepancy[];
}

/**
 * Compares the processor's records with ours, reference by reference. Pure:
 * the service gathers both sides, this decides what doesn't add up.
 */
export function reconcile(
  entries: ReconciliationEntry[],
): ReconciliationResult {
  const result: ReconciliationResult = {
    matched: 0,
    inFlight: 0,
    discrepancies: [],
  };

  for (const { reference, processor, payment } of entries) {
    const found = (
      type: DiscrepancyType,
      details: Record<string, unknown>,
      autoResolvable = false,
    ) =>
      result.discrepancies.push({
        type,
        reference,
        paymentId: payment?.id ?? null,
        processorReference: processor?.processorReference ?? null,
        autoResolvable,
        details,
      });

    if (!processor) {
      // Only payments we booked as SUCCEEDED are looked up on our side.
      if (payment?.status === PaymentStatus.SUCCEEDED) {
        found(DiscrepancyType.MISSING_IN_PROCESSOR, {
          paymentStatus: payment.status,
          amountCents: payment.amountCents,
        });
      }
      continue;
    }
    if (!payment) {
      // A charge with a reference we never issued: needs investigating.
      found(DiscrepancyType.MISSING_IN_LEDGER, {
        processorStatus: processor.status,
        amountCents: processor.amountCents,
        note: 'No payment with this reference',
      });
      continue;
    }
    if (IN_FLIGHT_STATUSES.includes(payment.status)) {
      result.inFlight++;
      continue;
    }
    if (
      payment.amountCents !== processor.amountCents ||
      payment.currency !== processor.currency
    ) {
      found(DiscrepancyType.AMOUNT_MISMATCH, {
        ours: { amountCents: payment.amountCents, currency: payment.currency },
        processor: {
          amountCents: processor.amountCents,
          currency: processor.currency,
        },
      });
      continue;
    }

    const charged = processor.status === 'SUCCEEDED';
    if (charged && payment.status === PaymentStatus.SUCCEEDED) {
      result.matched++;
    } else if (!charged && payment.status === PaymentStatus.FAILED) {
      result.matched++;
    } else if (charged && payment.status === PaymentStatus.FAILED) {
      found(
        DiscrepancyType.MISSING_IN_LEDGER,
        {
          paymentStatus: payment.status,
          processorStatus: processor.status,
          amountCents: processor.amountCents,
        },
        true,
      );
    } else {
      found(DiscrepancyType.STATUS_MISMATCH, {
        paymentStatus: payment.status,
        processorStatus: processor.status,
      });
    }
  }
  return result;
}
