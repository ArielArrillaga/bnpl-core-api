import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { bigintTransformer } from '../../common/database/bigint.transformer.js';

/**
 * The simulated processor's own records: its version of the truth, which
 * reconciliation (Stage 7) compares against our payments. A real processor
 * would keep this in its own systems.
 */
@Entity('processor_transactions')
@Unique('uq_processor_transactions_reference', ['reference'])
@Check(
  'ck_processor_transactions_status',
  `"status" IN ('SUCCEEDED', 'DECLINED')`,
)
@Check('ck_processor_transactions_amount_positive', '"amount_cents" > 0')
export class ProcessorTransactionEntity {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_processor_transactions',
  })
  id: string = uuidv7();

  /** The merchant-side idempotency key (our payment id). */
  @Column({ type: 'varchar', length: 64 })
  reference: string;

  @Column({
    name: 'amount_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  amountCents: number;

  @Column({ type: 'char', length: 3 })
  currency: string;

  @Column({ type: 'varchar', length: 16 })
  status: 'SUCCEEDED' | 'DECLINED';

  @Column({ name: 'decline_code', type: 'varchar', length: 40, nullable: true })
  declineCode: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
