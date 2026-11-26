import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsUUID, Matches } from 'class-validator';
import {
  ACCOUNT_TYPES,
  type AccountType,
} from '../domain/chart-of-accounts.js';
import { TRANSACTION_KINDS, type TransactionKind } from '../domain/posting.js';

export class BalancesQueryDto {
  /**
   * Only accounts whose code starts with this, e.g. `CUSTOMER_RECEIVABLE` or
   * `MERCHANT_PAYABLE:<merchantId>`.
   * @example CUSTOMER_RECEIVABLE
   */
  @IsOptional()
  @Matches(/^[A-Z_]+(:[0-9a-f-]*)?$/, {
    message: 'prefix must look like an account code',
  })
  prefix?: string;
}

export class TransactionsQueryDto {
  /** The purchase (or later payment, settlement...) whose postings to show. */
  @IsUUID()
  referenceId: string;
}

export class AccountBalanceResponse {
  /** @example COMMISSION_REVENUE */
  code: string;
  @ApiProperty({ enum: ACCOUNT_TYPES, example: 'REVENUE' })
  type: AccountType;
  /** @example USD */
  currency: string;
  debitsCents: number;
  creditsCents: number;
  /** In the account's natural sign (positive receivable, positive revenue). */
  balanceCents: number;
}

export class LedgerTotalsResponse {
  debitsCents: number;
  creditsCents: number;
  /** Always true: every transaction balances, so the whole ledger does. */
  balanced: boolean;
}

export class LedgerBalancesResponse {
  accounts: AccountBalanceResponse[];
  /** Over the whole ledger, regardless of `prefix`. */
  totals: LedgerTotalsResponse;
}

export class LedgerEntryResponse {
  accountCode: string;
  @ApiProperty({ enum: ['DEBIT', 'CREDIT'] })
  direction: 'DEBIT' | 'CREDIT';
  amountCents: number;
  currency: string;
}

export class LedgerTransactionResponse {
  id: string;
  @ApiProperty({ enum: TRANSACTION_KINDS })
  kind: TransactionKind;
  referenceId: string;
  description: string;
  createdAt: Date;
  entries: LedgerEntryResponse[];
}
