import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryColumn,
  type Relation,
  UpdateDateColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { bigintTransformer } from '../../../common/database/bigint.transformer.js';
import { CustomerEntity } from '../../customers/infrastructure/customer.entity.js';
import { MerchantEntity } from '../../merchants/infrastructure/merchant.entity.js';
import type { PurchaseStatus } from '../domain/purchase-status.js';
import { InstallmentEntity } from './installment.entity.js';

/**
 * A financed sale. The commission is a SNAPSHOT of the merchant's rate at the
 * moment of purchase: renegotiating the rate later must not rewrite history.
 */
@Entity('purchases')
// UUID v7 ids are time-ordered, so (owner, id) serves "newest first" pages.
@Index('ix_purchases_customer_id_id', ['customerId', 'id'])
@Index('ix_purchases_merchant_id_id', ['merchantId', 'id'])
@Check('ck_purchases_total_positive', `"total_cents" > 0`)
@Check(
  'ck_purchases_down_payment_range',
  `"down_payment_cents" BETWEEN 0 AND "total_cents"`,
)
@Check(
  'ck_purchases_financed',
  `"financed_cents" = "total_cents" - "down_payment_cents"`,
)
@Check(
  'ck_purchases_commission_bps_range',
  `"commission_bps" BETWEEN 0 AND 10000`,
)
@Check(
  'ck_purchases_commission_range',
  `"commission_cents" BETWEEN 0 AND "total_cents"`,
)
@Check('ck_purchases_installments_count', `"installments_count" > 0`)
@Check(
  'ck_purchases_status',
  `"status" IN ('PENDING_DOWN_PAYMENT', 'ACTIVE', 'PAID_OFF', 'CANCELLED', 'REFUNDED')`,
)
export class PurchaseEntity {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_purchases' })
  id: string = uuidv7();

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  @ManyToOne(() => CustomerEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'customer_id',
    foreignKeyConstraintName: 'fk_purchases_customer',
  })
  customer?: CustomerEntity;

  @Column({ name: 'merchant_id', type: 'uuid' })
  merchantId: string;

  @ManyToOne(() => MerchantEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'merchant_id',
    foreignKeyConstraintName: 'fk_purchases_merchant',
  })
  merchant?: MerchantEntity;

  @Column({
    name: 'total_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  totalCents: number;

  @Column({
    name: 'down_payment_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  downPaymentCents: number;

  @Column({
    name: 'financed_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  financedCents: number;

  @Column({ name: 'commission_bps', type: 'integer' })
  commissionBps: number;

  @Column({
    name: 'commission_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  commissionCents: number;

  @Column({ type: 'char', length: 3, default: 'USD' })
  currency: string;

  @Column({ name: 'installments_count', type: 'smallint' })
  installmentsCount: number;

  @Column({ type: 'varchar', length: 24 })
  status: PurchaseStatus;

  /** The merchant's own ticket or order number. */
  @Column({
    name: 'external_reference',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  externalReference: string | null;

  @OneToMany(() => InstallmentEntity, (installment) => installment.purchase)
  installments?: Relation<InstallmentEntity[]>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
