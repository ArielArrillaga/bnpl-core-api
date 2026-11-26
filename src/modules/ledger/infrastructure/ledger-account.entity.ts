import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import type { AccountType } from '../domain/chart-of-accounts.js';

/** Accounts are created on first use and never change afterwards. */
@Entity('ledger_accounts')
@Unique('uq_ledger_accounts_code', ['code'])
@Check(
  'ck_ledger_accounts_type',
  `"type" IN ('ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE')`,
)
export class LedgerAccountEntity {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_ledger_accounts',
  })
  id: string = uuidv7();

  /** e.g. `COMMISSION_REVENUE` or `CUSTOMER_RECEIVABLE:<customerId>` */
  @Column({ type: 'varchar', length: 100 })
  code: string;

  @Column({ type: 'varchar', length: 16 })
  type: AccountType;

  @Column({ type: 'char', length: 3, default: 'USD' })
  currency: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
