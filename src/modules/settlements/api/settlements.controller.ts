import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../../common/auth/authenticated-user.js';
import { CurrentUser, Roles } from '../../../common/auth/decorators.js';
import { Role } from '../../../common/auth/role.js';
import { SettlementsService } from '../application/settlements.service.js';
import { SettlementResponse, SettlementsQueryDto } from './settlement.dto.js';

@ApiTags('merchants')
@ApiBearerAuth()
@Roles(Role.MERCHANT)
@Controller('merchants/me/settlements')
export class MerchantSettlementsController {
  constructor(private readonly settlements: SettlementsService) {}

  /** What I am owed (PENDING) and have been paid (PAID) for my sales. */
  @Get()
  async list(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<SettlementResponse[]> {
    const rows = await this.settlements.listForMerchantUser(user.id);
    return rows.map((s) => SettlementResponse.from(s));
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/settlements')
export class AdminSettlementsController {
  constructor(private readonly settlements: SettlementsService) {}

  /** Settlements, e.g. the PENDING payout queue. */
  @Get()
  async list(
    @Query() query: SettlementsQueryDto,
  ): Promise<SettlementResponse[]> {
    const rows = await this.settlements.list(query.status);
    return rows.map((s) => SettlementResponse.from(s));
  }

  /** Pay a merchant (bank transfer simulated) and book it in the ledger. */
  @Post(':settlementId/pay')
  @HttpCode(200)
  async pay(
    @Param('settlementId', ParseUUIDPipe) settlementId: string,
  ): Promise<SettlementResponse> {
    return SettlementResponse.from(await this.settlements.pay(settlementId));
  }
}
