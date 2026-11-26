import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { bigintTransformer } from '../../../common/database/bigint.transformer.js';
import { MerchantEntity } from '../../merchants/infrastructure/merchant.entity.js';
import { PurchaseEntity } from '../../purchases/infrastructure/purchase.entity.js';

export const SettlementStatus = {
  PENDING: 'PENDING',
  PAID: 'PAID',
  FAILED: 'FAILED',
} as const;
export type SettlementStatus =
  (typeof SettlementStatus)[keyof typeof SettlementStatus];
export const SETTLEMENT_STATUSES = Object.values(SettlementStatus);

/**
 * What we pay a merchant for one sale: gross minus commission. Created when
 * the purchase becomes ACTIVE and owed regardless of whether the customer
 * pays the rest (the BNPL guarantee).
 */
@Entity('merchant_settlements')
@Unique('uq_merchant_settlements_purchase_id', ['purchaseId'])
@Index('ix_merchant_settlements_merchant_id_id', ['merchantId', 'id'])
@Index('ix_merchant_settlements_status', ['status'])
@Check(
  'ck_merchant_settlements_net',
  '"net_cents" = "gross_cents" - "commission_cents"',
)
@Check(
  'ck_merchant_settlements_amounts',
  '"gross_cents" > 0 AND "commission_cents" BETWEEN 0 AND "gross_cents"',
)
@Check(
  'ck_merchant_settlements_status',
  `"status" IN ('PENDING', 'PAID', 'FAILED')`,
)
@Check(
  'ck_merchant_settlements_paid_at',
  `("status" = 'PAID') = ("paid_at" IS NOT NULL)`,
)
export class MerchantSettlementEntity {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_merchant_settlements',
  })
  id: string = uuidv7();

  @Column({ name: 'merchant_id', type: 'uuid' })
  merchantId: string;

  @ManyToOne(() => MerchantEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'merchant_id',
    foreignKeyConstraintName: 'fk_merchant_settlements_merchant',
  })
  merchant?: MerchantEntity;

  @Column({ name: 'purchase_id', type: 'uuid' })
  purchaseId: string;

  @ManyToOne(() => PurchaseEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'purchase_id',
    foreignKeyConstraintName: 'fk_merchant_settlements_purchase',
  })
  purchase?: PurchaseEntity;

  @Column({
    name: 'gross_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  grossCents: number;

  @Column({
    name: 'commission_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  commissionCents: number;

  @Column({ name: 'net_cents', type: 'bigint', transformer: bigintTransformer })
  netCents: number;

  @Column({ type: 'char', length: 3, default: 'USD' })
  currency: string;

  @Column({ type: 'varchar', length: 16 })
  status: SettlementStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt: Date | null;
}
