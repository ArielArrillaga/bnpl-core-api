import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../../common/auth/decorators.js';
import { Role } from '../../../common/auth/role.js';
import { LedgerService } from '../application/ledger.service.js';
import {
  BalancesQueryDto,
  LedgerBalancesResponse,
  LedgerTransactionResponse,
  TransactionsQueryDto,
} from './ledger.dto.js';

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/ledger')
export class AdminLedgerController {
  constructor(private readonly ledger: LedgerService) {}

  /**
   * Balance of each account, computed from its entries, plus whole-ledger
   * totals (debits always equal credits).
   */
  @Get('balances')
  async balances(
    @Query() query: BalancesQueryDto,
  ): Promise<LedgerBalancesResponse> {
    const [accounts, totals] = await Promise.all([
      this.ledger.balances(query.prefix),
      this.ledger.totals(),
    ]);
    return {
      accounts,
      totals: {
        ...totals,
        balanced: totals.debitsCents === totals.creditsCents,
      },
    };
  }

  /** The postings of one business event (e.g. a purchase) and their reversals. */
  @Get('transactions')
  transactions(
    @Query() query: TransactionsQueryDto,
  ): Promise<LedgerTransactionResponse[]> {
    return this.ledger.transactionsFor(query.referenceId);
  }
}
