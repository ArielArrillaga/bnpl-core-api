import { ApiProperty } from '@nestjs/swagger';
import {
  LATE_FEE_STATUSES,
  type LateFeeEntity,
  type LateFeeStatus,
} from '../infrastructure/late-fee.entity.js';

export class DelinquencyRunResponse {
  /** The business date (America/Caracas) the run evaluated. */
  businessDate: string;
  customersChecked: number;
  installmentsMarkedOverdue: number;
  customersBlocked: number;
  lateFeesCharged: number;
}

export class LateFeeResponse {
  id: string;
  amountCents: number;
  paidCents: number;
  currency: string;
  reason: string;
  @ApiProperty({ enum: LATE_FEE_STATUSES })
  status: LateFeeStatus;
  triggeredByInstallmentId: string;
  chargedOn: string;
  paidAt: Date | null;

  static from(fee: LateFeeEntity): LateFeeResponse {
    return Object.assign(new LateFeeResponse(), {
      id: fee.id,
      amountCents: fee.amountCents,
      paidCents: fee.paidCents,
      currency: fee.currency,
      reason: fee.reason,
      status: fee.status,
      triggeredByInstallmentId: fee.triggeredByInstallmentId,
      chargedOn: fee.chargedOn,
      paidAt: fee.paidAt,
    });
  }
}
