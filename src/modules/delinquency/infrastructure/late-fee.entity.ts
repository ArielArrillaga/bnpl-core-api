import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { bigintTransformer } from '../../../common/database/bigint.transformer.js';
import { CustomerEntity } from '../../customers/infrastructure/customer.entity.js';
import { InstallmentEntity } from '../../purchases/infrastructure/installment.entity.js';

export const LateFeeStatus = {
  PENDING: 'PENDING',
  PAID: 'PAID',
  WAIVED: 'WAIVED',
} as const;
export type LateFeeStatus = (typeof LateFeeStatus)[keyof typeof LateFeeStatus];
export const LATE_FEE_STATUSES = Object.values(LateFeeStatus);

/**
 * Charged once per block. The partial unique index is the guarantee: at most
 * one PENDING fee per customer, even if the delinquency job runs twice, or on
 * two replicas at the same moment.
 */
@Entity('late_fees')
@Index('uq_late_fees_customer_id_pending', ['customerId'], {
  unique: true,
  where: `"status" = 'PENDING'`,
})
@Index('ix_late_fees_customer_id_id', ['customerId', 'id'])
@Check('ck_late_fees_amount_positive', '"amount_cents" > 0')
@Check('ck_late_fees_paid_range', '"paid_cents" BETWEEN 0 AND "amount_cents"')
@Check('ck_late_fees_status', `"status" IN ('PENDING', 'PAID', 'WAIVED')`)
@Check(
  'ck_late_fees_paid_consistency',
  `("status" = 'PAID') = ("paid_cents" = "amount_cents") AND ("status" = 'PAID') = ("paid_at" IS NOT NULL)`,
)
export class LateFeeEntity {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_late_fees' })
  id: string = uuidv7();

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  @ManyToOne(() => CustomerEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'customer_id',
    foreignKeyConstraintName: 'fk_late_fees_customer',
  })
  customer?: CustomerEntity;

  @Column({
    name: 'amount_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  amountCents: number;

  @Column({
    name: 'paid_cents',
    type: 'bigint',
    transformer: bigintTransformer,
    default: 0,
  })
  paidCents: number;

  @Column({ type: 'char', length: 3, default: 'USD' })
  currency: string;

  @Column({ type: 'varchar', length: 200 })
  reason: string;

  @Column({ type: 'varchar', length: 16 })
  status: LateFeeStatus;

  /** The oldest overdue installment when the customer was blocked. */
  @Column({ name: 'triggered_by_installment_id', type: 'uuid' })
  triggeredByInstallmentId: string;

  @ManyToOne(() => InstallmentEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'triggered_by_installment_id',
    foreignKeyConstraintName: 'fk_late_fees_triggered_by_installment',
  })
  triggeredByInstallment?: InstallmentEntity;

  /** The business date the fee was charged; orders fees in the waterfall. */
  @Column({ name: 'charged_on', type: 'date' })
  chargedOn: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt: Date | null;
}
