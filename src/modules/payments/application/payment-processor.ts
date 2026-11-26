/**
 * The port to the external payment processor (Spring: an interface the
 * adapter implements). Implementations MUST be idempotent on `reference`:
 * charging the same reference twice returns the first result and moves money
 * once. That is what makes retrying after an ambiguous timeout safe.
 */
export abstract class PaymentProcessor {
  abstract charge(request: ChargeRequest): Promise<ChargeResult>;

  /**
   * The processor's own records created in [from, to): the daily report a
   * real processor offers for download, which reconciliation checks us against.
   */
  abstract listTransactions(from: Date, to: Date): Promise<ProcessorRecord[]>;

  /** The processor's records for these references (our payment ids), whatever their date. */
  abstract findTransactions(references: string[]): Promise<ProcessorRecord[]>;
}

/** One charge as the processor recorded it: its version of the truth. */
export interface ProcessorRecord {
  /** The processor's id for the charge. */
  processorReference: string;
  /** Ours: the payment id sent as idempotency key. */
  reference: string;
  amountCents: number;
  currency: string;
  status: 'SUCCEEDED' | 'DECLINED';
  createdAt: Date;
}

export interface ChargeRequest {
  /** Our payment id: the idempotency key on the processor's side. */
  reference: string;
  amountCents: number;
  currency: string;
}

export type ChargeResult =
  | { status: 'SUCCEEDED'; processorReference: string }
  | { status: 'DECLINED'; code: string; message: string };

/** Transient and unambiguous: the processor did not charge. Retry. */
export class ProcessorUnavailableError extends Error {
  readonly name = 'ProcessorUnavailableError';
}

/** Ambiguous: the charge may or may not have happened. Retry with the same reference. */
export class ProcessorTimeoutError extends Error {
  readonly name = 'ProcessorTimeoutError';
}
