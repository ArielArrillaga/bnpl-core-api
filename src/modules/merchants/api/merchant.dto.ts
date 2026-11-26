import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { MAX_COMMISSION_BPS, MerchantStatus } from '../domain/merchant.js';
import type { MerchantEntity } from '../infrastructure/merchant.entity.js';

export class ApproveMerchantDto {
  /** Merchant discount rate in basis points (350 = 3.50 %). */
  @IsInt()
  @Min(0)
  @Max(MAX_COMMISSION_BPS)
  commissionBps: number;
}

export class ListMerchantsQuery {
  @IsOptional()
  @IsIn(Object.values(MerchantStatus))
  status?: MerchantStatus;
}

export class MerchantResponse {
  id: string;
  userId: string;
  legalName: string;
  taxId: string;
  /** @example "PENDING_APPROVAL" */
  status: MerchantStatus;
  /** Null until approved. @example 350 */
  commissionBps: number | null;
  approvedAt: Date | null;
  createdAt: Date;

  static from(merchant: MerchantEntity): MerchantResponse {
    return {
      id: merchant.id,
      userId: merchant.userId,
      legalName: merchant.legalName,
      taxId: merchant.taxId,
      status: merchant.status,
      commissionBps: merchant.commissionBps,
      approvedAt: merchant.approvedAt,
      createdAt: merchant.createdAt,
    };
  }
}
