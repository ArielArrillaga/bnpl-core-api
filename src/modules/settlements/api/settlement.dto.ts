import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import {
  type MerchantSettlementEntity,
  SETTLEMENT_STATUSES,
  type SettlementStatus,
} from '../infrastructure/merchant-settlement.entity.js';

export class SettlementResponse {
  id: string;
  merchantId: string;
  purchaseId: string;
  grossCents: number;
  commissionCents: number;
  /** gross - commission: what the merchant receives. */
  netCents: number;
  currency: string;
  @ApiProperty({ enum: SETTLEMENT_STATUSES })
  status: SettlementStatus;
  createdAt: Date;
  paidAt: Date | null;

  static from(s: MerchantSettlementEntity): SettlementResponse {
    return Object.assign(new SettlementResponse(), {
      id: s.id,
      merchantId: s.merchantId,
      purchaseId: s.purchaseId,
      grossCents: s.grossCents,
      commissionCents: s.commissionCents,
      netCents: s.netCents,
      currency: s.currency,
      status: s.status,
      createdAt: s.createdAt,
      paidAt: s.paidAt,
    });
  }
}

export class SettlementsQueryDto {
  @IsOptional()
  @IsIn(SETTLEMENT_STATUSES)
  @ApiProperty({ enum: SETTLEMENT_STATUSES, required: false })
  status?: SettlementStatus;
}
