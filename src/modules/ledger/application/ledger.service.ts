import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import { bigintTransformer } from '../../../common/database/bigint.transformer.js';
import { isUniqueViolation } from '../../../common/database/postgres-errors.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { Money } from '../../../common/money/money.js';
import {
  type AccountType,
  accountTypeOf,
  type Direction,
  naturalBalance,
} from '../domain/chart-of-accounts.js';
import {
  assertBalanced,
  type Posting,
  reversalPosting,
  type TransactionKind,
} from '../domain/posting.js';
import { LedgerAccountEntity } from '../infrastructure/ledger-account.entity.js';
import { LedgerEntryEntity } from '../infrastructure/ledger-entry.entity.js';
import { LedgerTransactionEntity } from '../infrastructure/ledger-transaction.entity.js';

export interface AccountBalance {
  code: string;
  type: AccountType;
  currency: string;
  debitsCents: number;
  creditsCents: number;
  /** In the account's natural sign: positive receivables, positive revenue. */
  balanceCents: number;
}

export interface LedgerTotals {
  debitsCents: number;
  creditsCents: number;
}

export interface PostedEntry {
  accountCode: string;
  direction: Direction;
  amountCents: number;
  currency: string;
}

export interface PostedTransactionView {
  id: string;
  kind: TransactionKind;
  referenceId: string;
  description: string;
  createdAt: Date;
  entries: PostedEntry[];
}

const sum = (value: string | null) => bigintTransformer.from(value) ?? 0;

function accountIdOf(
  accounts: Map<string, LedgerAccountEntity>,
  code: string,
): string {
  const account = accounts.get(code);
  if (!account) throw new Error(`Ledger account ${code} was not created`);
  return account.id;
}

@Injectable()
export class LedgerService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Books a posting inside the caller's transaction, so the entries commit or
   * roll back with the business change they describe (ADR 0005). Takes no row
   * locks: entries are only ever inserted, never updated.
   */
  async post(
    manager: EntityManager,
    posting: Posting,
  ): Promise<LedgerTransactionEntity> {
    assertBalanced(posting);
    const currency = posting.lines[0].amount.currency;
    const accounts = await this.ensureAccounts(
      manager,
      posting.lines.map((line) => line.accountCode),
      currency,
    );

    const txnRepo = manager.getRepository(LedgerTransactionEntity);
    const txn = txnRepo.create({
      kind: posting.kind,
      referenceId: posting.referenceId,
      description: posting.description,
    });
    try {
      await txnRepo.insert(txn);
    } catch (error) {
      if (
        isUniqueViolation(error, 'uq_ledger_transactions_kind_reference_id')
      ) {
        throw new AppError(
          ErrorCode.INVALID_STATE_TRANSITION,
          `${posting.kind} ${posting.referenceId} is already posted.`,
        );
      }
      throw error;
    }

    const entryRepo = manager.getRepository(LedgerEntryEntity);
    await entryRepo.insert(
      posting.lines.map((line) =>
        entryRepo.create({
          transactionId: txn.id,
          accountId: accountIdOf(accounts, line.accountCode),
          direction: line.direction,
          amountCents: line.amount.cents,
          currency: line.amount.currency,
        }),
      ),
    );
    return txn;
  }

  /** Undoes a transaction with its mirror image; the original stays untouched. */
  async reverse(
    manager: EntityManager,
    transactionId: string,
  ): Promise<LedgerTransactionEntity> {
    const original = await this.findTransaction(manager, transactionId);
    return this.post(
      manager,
      reversalPosting({
        id: original.id,
        kind: original.kind,
        lines: original.entries.map((entry) => ({
          accountCode: entry.accountCode,
          direction: entry.direction,
          amount: Money.of(entry.amountCents, entry.currency),
        })),
      }),
    );
  }

  /** Balance of every account (optionally those whose code starts with `prefix`). */
  async balances(prefix?: string): Promise<AccountBalance[]> {
    const rows = await this.dataSource.query<
      {
        code: string;
        type: AccountType;
        currency: string;
        debits: string;
        credits: string;
      }[]
    >(
      `SELECT a.code, a.type, a.currency,
              COALESCE(SUM(e.amount_cents) FILTER (WHERE e.direction = 'DEBIT'), 0) AS debits,
              COALESCE(SUM(e.amount_cents) FILTER (WHERE e.direction = 'CREDIT'), 0) AS credits
         FROM ledger_accounts a
         LEFT JOIN ledger_entries e ON e.account_id = a.id
        WHERE $1::text IS NULL OR starts_with(a.code, $1::text)
        GROUP BY a.id
        ORDER BY a.code`,
      [prefix ?? null],
    );
    return rows.map((row) => {
      const debitsCents = sum(row.debits);
      const creditsCents = sum(row.credits);
      return {
        code: row.code,
        type: row.type,
        currency: row.currency,
        debitsCents,
        creditsCents,
        balanceCents: naturalBalance(row.type, debitsCents, creditsCents),
      };
    });
  }

  /** Sums over the whole ledger. Double entry means they are always equal. */
  async totals(): Promise<LedgerTotals> {
    const [row] = await this.dataSource.query<
      { debits: string | null; credits: string | null }[]
    >(
      `SELECT SUM(amount_cents) FILTER (WHERE direction = 'DEBIT') AS debits,
              SUM(amount_cents) FILTER (WHERE direction = 'CREDIT') AS credits
         FROM ledger_entries`,
    );
    return { debitsCents: sum(row.debits), creditsCents: sum(row.credits) };
  }

  /** Transactions booked for a business reference (a purchase, a payment...). */
  async transactionsFor(referenceId: string): Promise<PostedTransactionView[]> {
    const txns = await this.dataSource
      .getRepository(LedgerTransactionEntity)
      .find({
        where: { referenceId },
        order: { id: 'ASC' },
      });
    // Reversals reference the transaction they undo, so include them too.
    const reversals = await this.dataSource
      .getRepository(LedgerTransactionEntity)
      .find({
        where: { referenceId: In(txns.map((t) => t.id)) },
        order: { id: 'ASC' },
      });
    return Promise.all(
      [...txns, ...reversals].map((t) =>
        this.findTransaction(this.dataSource.manager, t.id),
      ),
    );
  }

  private async findTransaction(
    manager: EntityManager,
    id: string,
  ): Promise<PostedTransactionView> {
    const txn = await manager
      .getRepository(LedgerTransactionEntity)
      .findOneBy({ id });
    if (!txn) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Ledger transaction not found.');
    }
    // A separate query: entries in insertion order (UUID v7), with their account.
    const entries = await manager.getRepository(LedgerEntryEntity).find({
      where: { transactionId: id },
      relations: { account: true },
      order: { id: 'ASC' },
    });
    return {
      id: txn.id,
      kind: txn.kind,
      referenceId: txn.referenceId,
      description: txn.description,
      createdAt: txn.createdAt,
      entries: entries.map((entry) => ({
        accountCode: entry.account?.code ?? entry.accountId,
        direction: entry.direction,
        amountCents: entry.amountCents,
        currency: entry.currency,
      })),
    };
  }

  /**
   * Creates missing accounts with INSERT ... ON CONFLICT DO NOTHING, so two
   * first-time postings to the same account cannot collide. Codes are sorted:
   * concurrent inserts take the unique-index locks in the same order and
   * cannot deadlock.
   */
  private async ensureAccounts(
    manager: EntityManager,
    codes: string[],
    currency: string,
  ): Promise<Map<string, LedgerAccountEntity>> {
    const unique = [...new Set(codes)].sort();
    await manager
      .createQueryBuilder()
      .insert()
      .into(LedgerAccountEntity)
      .values(
        unique.map((code) =>
          manager.getRepository(LedgerAccountEntity).create({
            code,
            type: accountTypeOf(code),
            currency,
          }),
        ),
      )
      .orIgnore()
      .execute();

    const accounts = await manager
      .getRepository(LedgerAccountEntity)
      .findBy({ code: In(unique) });
    for (const account of accounts) {
      if (account.currency !== currency) {
        throw new Error(
          `Account ${account.code} is in ${account.currency}, not ${currency}`,
        );
      }
    }
    return new Map(accounts.map((account) => [account.code, account]));
  }
}
