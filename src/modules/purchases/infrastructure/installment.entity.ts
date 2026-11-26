import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  type Relation,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import type { IsoDate } from '../../../common/clock/business-date.js';
import { bigintTransformer } from '../../../common/database/bigint.transformer.js';
import { CustomerEntity } from '../../customers/infrastructure/customer.entity.js';
import type { InstallmentStatus } from '../domain/purchase-status.js';
import { PurchaseEntity } from './purchase.entity.js';

@Entity('installments')
@Unique('uq_installments_purchase_id_number', ['purchaseId', 'number'])
// Serves the delinquency job: "unpaid installments due before today".
@Index('ix_installments_status_due_date', ['status', 'dueDate'])
// Serves "my installments, by due date" (customer_id is denormalized for it).
@Index('ix_installments_customer_id_due_date', ['customerId', 'dueDate'])
@Check('ck_installments_number', `"number" >= 0`)
@Check('ck_installments_amount_positive', `"amount_cents" > 0`)
@Check(
  'ck_installments_paid_range',
  `"paid_cents" BETWEEN 0 AND "amount_cents"`,
)
@Check(
  'ck_installments_status',
  `"status" IN ('PENDING', 'PARTIALLY_PAID', 'PAID', 'OVERDUE')`,
)
// PAID exactly when fully paid, and only then does it carry paid_at.
@Check(
  'ck_installments_paid_consistency',
  `("status" = 'PAID') = ("paid_cents" = "amount_cents") AND ("status" = 'PAID') = ("paid_at" IS NOT NULL)`,
)
export class InstallmentEntity {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_installments' })
  id: string = uuidv7();

  @Column({ name: 'purchase_id', type: 'uuid' })
  purchaseId: string;

  @ManyToOne(() => PurchaseEntity, (purchase) => purchase.installments, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'purchase_id',
    foreignKeyConstraintName: 'fk_installments_purchase',
  })
  // Relation<> keeps decorator metadata from referencing PurchaseEntity eagerly:
  // the two entity files import each other, and ESM would hit a TDZ error.
  purchase?: Relation<PurchaseEntity>;

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  @ManyToOne(() => CustomerEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'customer_id',
    foreignKeyConstraintName: 'fk_installments_customer',
  })
  customer?: CustomerEntity;

  /** 0 is the down payment. */
  @Column({ type: 'smallint' })
  number: number;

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

  /** A calendar date in the business time zone, not an instant. */
  @Column({ name: 'due_date', type: 'date' })
  dueDate: IsoDate;

  @Column({ type: 'varchar', length: 16, default: 'PENDING' })
  status: InstallmentStatus;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
