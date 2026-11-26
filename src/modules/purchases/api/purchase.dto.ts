import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import { trim } from '../../../common/validation/transforms.js';
import {
  INSTALLMENT_STATUSES,
  type InstallmentStatus,
  type PurchaseStatus,
} from '../domain/purchase-status.js';
import type { InstallmentEntity } from '../infrastructure/installment.entity.js';
import type { PurchaseEntity } from '../infrastructure/purchase.entity.js';

export class CreatePurchaseDto {
  @IsUUID()
  merchantId: string;

  /** Total price in cents (10000 = USD 100.00). */
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  totalCents: number;

  /** Number of financed installments after the down payment. @example 3 */
  @IsInt()
  @Min(1)
  installmentsCount: number;

  /** The merchant's ticket or order number. @example "TICKET-000123" */
  @IsOptional()
  @trim()
  @IsString()
  @Length(1, 100)
  externalReference?: string;
}

export class PageQueryDto {
  /** Page size, 1-100. @example 20 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  /** `nextCursor` from the previous page. */
  @IsOptional()
  @IsUUID()
  cursor?: string;
}

export class InstallmentsQueryDto {
  @IsOptional()
  @IsIn(INSTALLMENT_STATUSES)
  status?: InstallmentStatus;
}

export class InstallmentResponse {
  /** 0 is the down payment. */
  number: number;
  amountCents: number;
  paidCents: number;
  /** Calendar date in the business time zone. @example "2026-12-09" */
  dueDate: string;
  /** @example "PENDING" */
  status: InstallmentStatus;
  paidAt: Date | null;

  static from(installment: InstallmentEntity): InstallmentResponse {
    return {
      number: installment.number,
      amountCents: installment.amountCents,
      paidCents: installment.paidCents,
      dueDate: installment.dueDate,
      status: installment.status,
      paidAt: installment.paidAt,
    };
  }
}

export class MyInstallmentResponse extends InstallmentResponse {
  purchaseId: string;

  static fromEntity(installment: InstallmentEntity): MyInstallmentResponse {
    return Object.assign(InstallmentResponse.from(installment), {
      purchaseId: installment.purchaseId,
    });
  }
}

/** What the customer sees. The merchant's commission is none of the customer's business. */
export class CustomerPurchaseResponse {
  id: string;
  merchantId: string;
  /** @example "Electro Hogar C.A." */
  merchantName: string;
  /** @example "PENDING_DOWN_PAYMENT" */
  status: PurchaseStatus;
  totalCents: number;
  downPaymentCents: number;
  financedCents: number;
  /** @example "USD" */
  currency: string;
  installmentsCount: number;
  externalReference: string | null;
  createdAt: Date;
  installments: InstallmentResponse[];

  static from(purchase: PurchaseEntity): CustomerPurchaseResponse {
    return {
      id: purchase.id,
      merchantId: purchase.merchantId,
      merchantName: purchase.merchant?.legalName ?? '',
      status: purchase.status,
      totalCents: purchase.totalCents,
      downPaymentCents: purchase.downPaymentCents,
      financedCents: purchase.financedCents,
      currency: purchase.currency,
      installmentsCount: purchase.installmentsCount,
      externalReference: purchase.externalReference,
      createdAt: purchase.createdAt,
      installments: sortedInstallments(purchase).map((i) =>
        InstallmentResponse.from(i),
      ),
    };
  }
}

/** What the merchant (and admins) see: the commission and the net settlement. */
export class MerchantPurchaseResponse extends CustomerPurchaseResponse {
  customerId: string;
  /** Snapshot of the merchant's rate at purchase time. @example 350 */
  commissionBps: number;
  commissionCents: number;
  /** What the merchant is paid: total − commission. Guaranteed even if the customer defaults. */
  netCents: number;

  static fromEntity(purchase: PurchaseEntity): MerchantPurchaseResponse {
    return Object.assign(CustomerPurchaseResponse.from(purchase), {
      customerId: purchase.customerId,
      commissionBps: purchase.commissionBps,
      commissionCents: purchase.commissionCents,
      netCents: purchase.totalCents - purchase.commissionCents,
    });
  }
}

export class CustomerPurchasePageResponse {
  items: CustomerPurchaseResponse[];
  nextCursor: string | null;
}

export class MerchantPurchasePageResponse {
  items: MerchantPurchaseResponse[];
  nextCursor: string | null;
}

function sortedInstallments(purchase: PurchaseEntity): InstallmentEntity[] {
  return [...(purchase.installments ?? [])].sort((a, b) => a.number - b.number);
}
