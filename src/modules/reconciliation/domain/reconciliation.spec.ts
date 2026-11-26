import type { ProcessorRecord } from '../../payments/application/payment-processor.js';
import {
  type PaymentStatus,
  PaymentStatus as S,
} from '../../payments/domain/payment-status.js';
import {
  type BookedPayment,
  DiscrepancyType,
  reconcile,
  type ReconciliationEntry,
} from './reconciliation.js';

const ref = 'pay-1';
const processor = (
  status: ProcessorRecord['status'],
  amountCents = 2500,
): ProcessorRecord => ({
  processorReference: 'proc-1',
  reference: ref,
  amountCents,
  currency: 'USD',
  status,
  createdAt: new Date('2026-11-25T15:00:00Z'),
});
const payment = (status: PaymentStatus, amountCents = 2500): BookedPayment => ({
  id: ref,
  amountCents,
  currency: 'USD',
  status,
});
const entry = (
  p: ProcessorRecord | null,
  b: BookedPayment | null,
): ReconciliationEntry => ({ reference: ref, processor: p, payment: b });

describe('reconcile', () => {
  it('matches agreeing records: charged and succeeded, declined and failed', () => {
    const result = reconcile([
      entry(processor('SUCCEEDED'), payment(S.SUCCEEDED)),
      entry(processor('DECLINED'), payment(S.FAILED)),
    ]);
    expect(result).toEqual({ matched: 2, inFlight: 0, discrepancies: [] });
  });

  it('charged but we gave up: MISSING_IN_LEDGER, auto-resolvable', () => {
    const [d] = reconcile([
      entry(processor('SUCCEEDED'), payment(S.FAILED)),
    ]).discrepancies;
    expect(d).toMatchObject({
      type: DiscrepancyType.MISSING_IN_LEDGER,
      paymentId: ref,
      processorReference: 'proc-1',
      autoResolvable: true,
    });
  });

  it('a charge with a reference we never issued needs a person', () => {
    const [d] = reconcile([entry(processor('SUCCEEDED'), null)]).discrepancies;
    expect(d).toMatchObject({
      type: DiscrepancyType.MISSING_IN_LEDGER,
      paymentId: null,
      autoResolvable: false,
    });
  });

  it('booked as succeeded, unknown to the processor: MISSING_IN_PROCESSOR', () => {
    const [d] = reconcile([entry(null, payment(S.SUCCEEDED))]).discrepancies;
    expect(d).toMatchObject({
      type: DiscrepancyType.MISSING_IN_PROCESSOR,
      processorReference: null,
      autoResolvable: false,
    });
  });

  it('different amounts: AMOUNT_MISMATCH, whatever the statuses', () => {
    const [d] = reconcile([
      entry(processor('SUCCEEDED', 2500), payment(S.SUCCEEDED, 2400)),
    ]).discrepancies;
    expect(d).toMatchObject({
      type: DiscrepancyType.AMOUNT_MISMATCH,
      autoResolvable: false,
      details: {
        ours: { amountCents: 2400 },
        processor: { amountCents: 2500 },
      },
    });
  });

  it('declined by the processor, succeeded in our books: STATUS_MISMATCH', () => {
    const [d] = reconcile([
      entry(processor('DECLINED'), payment(S.SUCCEEDED)),
    ]).discrepancies;
    expect(d).toMatchObject({
      type: DiscrepancyType.STATUS_MISMATCH,
      autoResolvable: false,
    });
  });

  it.each([S.CREATED, S.PROCESSING, S.REQUIRES_RETRY])(
    'leaves payments still in flight (%s) to the retry worker',
    (status) => {
      expect(
        reconcile([entry(processor('SUCCEEDED'), payment(status))]),
      ).toEqual({ matched: 0, inFlight: 1, discrepancies: [] });
    },
  );
});
