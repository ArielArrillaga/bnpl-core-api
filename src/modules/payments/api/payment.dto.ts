import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import {
  PAYMENT_STATUSES,
  type PaymentStatus,
} from '../domain/payment-status.js';
import {
  ALLOCATION_TARGETS,
  type AllocationTarget,
} from '../domain/waterfall.js';
import type { PaymentEntity } from '../infrastructure/payment.entity.js';

export class CreatePaymentDto {
  /**
   * Amount to pay, in cents. Applied by the waterfall: late fees, then the
   * oldest overdue installments, then the nearest upcoming ones.
   * @example 2500
   */
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  amountCents: number;
}

export class PaymentAllocationResponse {
  @ApiProperty({ enum: ALLOCATION_TARGETS })
  targetType: AllocationTarget;
  targetId: string;
  amountCents: number;
}

export class PaymentResponse {
  id: string;
  @ApiProperty({ enum: PAYMENT_STATUSES })
  status: PaymentStatus;
  amountCents: number;
  currency: string;
  /** Attempts made so far against the processor. */
  attempts: number;
  /** When the next attempt is due (REQUIRES_RETRY), or the current one times out. */
  nextAttemptAt: Date | null;
  /** e.g. INSUFFICIENT_FUNDS, PROCESSOR_UNAVAILABLE, RETRIES_EXHAUSTED */
  failureCode: string | null;
  failureMessage: string | null;
  succeededAt: Date | null;
  createdAt: Date;
  /** How the payment was applied (empty until it succeeds). */
  allocations: PaymentAllocationResponse[];

  static from(p: PaymentEntity): PaymentResponse {
    return Object.assign(new PaymentResponse(), {
      id: p.id,
      status: p.status,
      amountCents: p.amountCents,
      currency: p.currency,
      attempts: p.attempts,
      nextAttemptAt: p.nextAttemptAt,
      failureCode: p.failureCode,
      failureMessage: p.failureMessage,
      succeededAt: p.succeededAt,
      createdAt: p.createdAt,
      allocations: (p.allocations ?? []).map((a) =>
        Object.assign(new PaymentAllocationResponse(), {
          targetType: a.targetType,
          targetId: a.targetId,
          amountCents: a.amountCents,
        }),
      ),
    });
  }
}
