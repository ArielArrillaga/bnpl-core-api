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
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { bigintTransformer } from '../../../common/database/bigint.transformer.js';
import { CustomerEntity } from '../../customers/infrastructure/customer.entity.js';
import type { PaymentStatus } from '../domain/payment-status.js';
import { PaymentAllocationEntity } from './payment-allocation.entity.js';

@Entity('payments')
// A retried request (its Idempotency-Key taken over after a crash) finds the
// payment it already created instead of creating a second one.
@Unique('uq_payments_customer_id_idempotency_key', [
  'customerId',
  'idempotencyKey',
])
@Unique('uq_payments_processor_reference', ['processorReference'])
// The worker's queue: payments due for an attempt.
@Index('ix_payments_status_next_attempt_at', ['status', 'nextAttemptAt'])
@Index('ix_payments_customer_id_id', ['customerId', 'id'])
@Check('ck_payments_amount_positive', '"amount_cents" > 0')
@Check(
  'ck_payments_status',
  `"status" IN ('CREATED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'REQUIRES_RETRY', 'REVERSED')`,
)
@Check('ck_payments_attempts', '"attempts" >= 0')
// Only payments still in flight are scheduled; a success carries its proof.
@Check(
  'ck_payments_schedule',
  `("status" IN ('CREATED', 'PROCESSING', 'REQUIRES_RETRY')) = ("next_attempt_at" IS NOT NULL)`,
)
@Check(
  'ck_payments_succeeded',
  `("status" IN ('SUCCEEDED', 'REVERSED')) = ("succeeded_at" IS NOT NULL AND "processor_reference" IS NOT NULL)`,
)
export class PaymentEntity {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_payments' })
  id: string = uuidv7();

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  @ManyToOne(() => CustomerEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'customer_id',
    foreignKeyConstraintName: 'fk_payments_customer',
  })
  customer?: CustomerEntity;

  @Column({
    name: 'amount_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  amountCents: number;

  @Column({ type: 'char', length: 3, default: 'USD' })
  currency: string;

  @Column({ type: 'varchar', length: 16 })
  status: PaymentStatus;

  /** Attempts started so far. Also the fencing token of the current attempt. */
  @Column({ type: 'integer', default: 0 })
  attempts: number;

  /**
   * When the worker may pick the payment up: the backoff for REQUIRES_RETRY,
   * the lease of the attempt in flight for PROCESSING.
   */
  @Column({ name: 'next_attempt_at', type: 'timestamptz', nullable: true })
  nextAttemptAt: Date | null;

  @Column({
    name: 'processor_reference',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  processorReference: string | null;

  @Column({ name: 'failure_code', type: 'varchar', length: 40, nullable: true })
  failureCode: string | null;

  @Column({
    name: 'failure_message',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  failureMessage: string | null;

  @Column({ name: 'idempotency_key', type: 'varchar', length: 255 })
  idempotencyKey: string;

  @Column({ name: 'succeeded_at', type: 'timestamptz', nullable: true })
  succeededAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @OneToMany(() => PaymentAllocationEntity, (a) => a.payment)
  allocations?: Relation<PaymentAllocationEntity[]>;
}
