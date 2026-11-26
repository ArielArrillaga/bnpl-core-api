import { Check, Column, Entity, Index, PrimaryColumn } from 'typeorm';
import { v7 as uuidv7 } from 'uuid';

export const ReconciliationRunStatus = {
  RUNNING: 'RUNNING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
} as const;
export type ReconciliationRunStatus =
  (typeof ReconciliationRunStatus)[keyof typeof ReconciliationRunStatus];
export const RECONCILIATION_RUN_STATUSES = Object.values(
  ReconciliationRunStatus,
);

/** One pass comparing a business day of processor records with our payments. */
@Entity('reconciliation_runs')
// Never two runs of the same day at once: they would race to fix the same payments.
@Index('uq_reconciliation_runs_business_date_running', ['businessDate'], {
  unique: true,
  where: `"status" = 'RUNNING'`,
})
@Index('ix_reconciliation_runs_business_date', ['businessDate'])
@Check(
  'ck_reconciliation_runs_status',
  `"status" IN ('RUNNING', 'COMPLETED', 'FAILED')`,
)
@Check(
  'ck_reconciliation_runs_finished',
  `("status" = 'RUNNING') = ("finished_at" IS NULL)`,
)
export class ReconciliationRunEntity {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_reconciliation_runs',
  })
  id: string = uuidv7();

  /** The day reconciled, in the business time zone. */
  @Column({ name: 'business_date', type: 'date' })
  businessDate: string;

  @Column({ type: 'varchar', length: 16 })
  status: ReconciliationRunStatus;

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt: Date;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;

  /** Processor records created that day. */
  @Column({ name: 'processor_transactions', type: 'int', default: 0 })
  processorTransactions: number;

  /** Our payments that succeeded that day. */
  @Column({ name: 'payments_succeeded', type: 'int', default: 0 })
  paymentsSucceeded: number;

  @Column({ type: 'int', default: 0 })
  matched: number;

  @Column({ name: 'in_flight', type: 'int', default: 0 })
  inFlight: number;

  @Column({ type: 'int', default: 0 })
  discrepancies: number;

  @Column({ name: 'auto_resolved', type: 'int', default: 0 })
  autoResolved: number;

  @Column({ type: 'varchar', length: 500, nullable: true })
  error: string | null;
}
