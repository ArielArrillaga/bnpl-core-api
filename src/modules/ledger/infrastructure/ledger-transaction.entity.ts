import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  OneToMany,
  PrimaryColumn,
  type Relation,
  Unique,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import type { TransactionKind } from '../domain/posting.js';
import { LedgerEntryEntity } from './ledger-entry.entity.js';

/**
 * Groups the entries of one business event. Append-only: database triggers
 * reject UPDATE and DELETE, and a deferred constraint trigger rejects, at
 * commit, any transaction whose debits and credits differ.
 */
@Entity('ledger_transactions')
// One posting per business event: a purchase cannot be booked twice, nor a
// transaction reversed twice.
@Unique('uq_ledger_transactions_kind_reference_id', ['kind', 'referenceId'])
@Check(
  'ck_ledger_transactions_kind',
  `"kind" IN ('PURCHASE', 'PAYMENT', 'SETTLEMENT', 'LATE_FEE', 'WRITE_OFF', 'REVERSAL')`,
)
export class LedgerTransactionEntity {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_ledger_transactions',
  })
  id: string = uuidv7();

  @Column({ type: 'varchar', length: 16 })
  kind: TransactionKind;

  /** The purchase, payment, settlement... or, for a REVERSAL, the reversed transaction. */
  @Column({ name: 'reference_id', type: 'uuid' })
  referenceId: string;

  @Column({ type: 'varchar', length: 200 })
  description: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @OneToMany(() => LedgerEntryEntity, (entry) => entry.transaction)
  entries?: Relation<LedgerEntryEntity[]>;
}
