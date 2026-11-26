import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  type Relation,
  Unique,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { bigintTransformer } from '../../../common/database/bigint.transformer.js';
import type { AllocationTarget } from '../domain/waterfall.js';
import { PaymentEntity } from './payment.entity.js';

/** How much of a payment went to which installment (or late fee). */
@Entity('payment_allocations')
@Unique('uq_payment_allocations_payment_id_target', [
  'paymentId',
  'targetType',
  'targetId',
])
@Index('ix_payment_allocations_target', ['targetType', 'targetId'])
@Check(
  'ck_payment_allocations_target_type',
  `"target_type" IN ('INSTALLMENT', 'LATE_FEE')`,
)
@Check('ck_payment_allocations_amount_positive', '"amount_cents" > 0')
export class PaymentAllocationEntity {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_payment_allocations',
  })
  id: string = uuidv7();

  @Column({ name: 'payment_id', type: 'uuid' })
  paymentId: string;

  @ManyToOne(() => PaymentEntity, (p) => p.allocations, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'payment_id',
    foreignKeyConstraintName: 'fk_payment_allocations_payment',
  })
  payment?: Relation<PaymentEntity>;

  @Column({ name: 'target_type', type: 'varchar', length: 16 })
  targetType: AllocationTarget;

  /** An installment id, or a late fee id (Stage 6). Polymorphic: no FK. */
  @Column({ name: 'target_id', type: 'uuid' })
  targetId: string;

  @Column({
    name: 'amount_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  amountCents: number;
}
