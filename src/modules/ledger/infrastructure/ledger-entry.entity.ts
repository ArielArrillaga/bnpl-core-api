import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  type Relation,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { bigintTransformer } from '../../../common/database/bigint.transformer.js';
import type { Direction } from '../domain/chart-of-accounts.js';
import { LedgerAccountEntity } from './ledger-account.entity.js';
import { LedgerTransactionEntity } from './ledger-transaction.entity.js';

/**
 * One debit or credit. There is no running balance column: balances are sums
 * of entries, so posting never updates a shared row and busy accounts such as
 * COMMISSION_REVENUE are never a point of lock contention.
 */
@Entity('ledger_entries')
@Index('ix_ledger_entries_transaction_id', ['transactionId'])
@Index('ix_ledger_entries_account_id', ['accountId'])
@Check('ck_ledger_entries_direction', `"direction" IN ('DEBIT', 'CREDIT')`)
@Check('ck_ledger_entries_amount_positive', '"amount_cents" > 0')
export class LedgerEntryEntity {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_ledger_entries',
  })
  id: string = uuidv7();

  @Column({ name: 'transaction_id', type: 'uuid' })
  transactionId: string;

  @ManyToOne(() => LedgerTransactionEntity, (txn) => txn.entries, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'transaction_id',
    foreignKeyConstraintName: 'fk_ledger_entries_transaction',
  })
  transaction?: Relation<LedgerTransactionEntity>;

  @Column({ name: 'account_id', type: 'uuid' })
  accountId: string;

  @ManyToOne(() => LedgerAccountEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'account_id',
    foreignKeyConstraintName: 'fk_ledger_entries_account',
  })
  account?: Relation<LedgerAccountEntity>;

  @Column({ type: 'varchar', length: 6 })
  direction: Direction;

  @Column({
    name: 'amount_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  amountCents: number;

  @Column({ type: 'char', length: 3, default: 'USD' })
  currency: string;
}
