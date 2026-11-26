import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import {
  DISCREPANCY_TYPES,
  type DiscrepancyType,
} from '../domain/reconciliation.js';
import { ReconciliationRunEntity } from './reconciliation-run.entity.js';

export const Resolution = {
  /** The charge was applied to the customer's debt, with its ledger posting. */
  PAYMENT_APPLIED: 'PAYMENT_APPLIED',
  /** Fixed in the meantime (another run, or the retry worker). */
  ALREADY_RESOLVED: 'ALREADY_RESOLVED',
} as const;
export type Resolution = (typeof Resolution)[keyof typeof Resolution];

/** One discrepancy found by a run. Unresolved items wait for a person. */
@Entity('reconciliation_items')
@Index('ix_reconciliation_items_run_id_id', ['runId', 'id'])
@Index('ix_reconciliation_items_payment_id', ['paymentId'])
@Check(
  'ck_reconciliation_items_type',
  `"type" IN (${DISCREPANCY_TYPES.map((t) => `'${t}'`).join(', ')})`,
)
@Check(
  'ck_reconciliation_items_resolved',
  `"resolved" = ("resolution" IS NOT NULL) AND "resolved" = ("resolved_at" IS NOT NULL)`,
)
export class ReconciliationItemEntity {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_reconciliation_items',
  })
  id: string = uuidv7();

  @Column({ name: 'run_id', type: 'uuid' })
  runId: string;

  @ManyToOne(() => ReconciliationRunEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'run_id',
    foreignKeyConstraintName: 'fk_reconciliation_items_run',
  })
  run?: ReconciliationRunEntity;

  @Column({ type: 'varchar', length: 30 })
  type: DiscrepancyType;

  /** Our payment id, when there is a payment. */
  @Column({ name: 'payment_id', type: 'uuid', nullable: true })
  paymentId: string | null;

  /** The processor's id for the charge, when it has one. */
  @Column({
    name: 'processor_reference',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  processorReference: string | null;

  /** The reference both sides share (our payment id as sent to the processor). */
  @Column({ type: 'varchar', length: 64 })
  reference: string;

  @Column({ type: 'jsonb' })
  details: object;

  @Column({ type: 'boolean', default: false })
  resolved: boolean;

  @Column({ type: 'varchar', length: 30, nullable: true })
  resolution: Resolution | null;

  @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true })
  resolvedAt: Date | null;
}
