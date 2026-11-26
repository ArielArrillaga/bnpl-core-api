import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../../common/auth/decorators.js';
import { Role } from '../../../common/auth/role.js';
import { MerchantsService } from '../application/merchants.service.js';
import {
  ApproveMerchantDto,
  ListMerchantsQuery,
  MerchantResponse,
} from './merchant.dto.js';

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/merchants')
export class AdminMerchantsController {
  constructor(private readonly merchants: MerchantsService) {}

  /** List merchants, optionally by status (e.g. the approval queue). */
  @Get()
  async list(@Query() query: ListMerchantsQuery): Promise<MerchantResponse[]> {
    const merchants = await this.merchants.list(query.status);
    return merchants.map((merchant) => MerchantResponse.from(merchant));
  }

  /** Approve a pending merchant with its negotiated commission. */
  @Post(':merchantId/approve')
  @HttpCode(200)
  async approve(
    @Param('merchantId', ParseUUIDPipe) merchantId: string,
    @Body() body: ApproveMerchantDto,
  ): Promise<MerchantResponse> {
    const merchant = await this.merchants.approve(
      merchantId,
      body.commissionBps,
    );
    return MerchantResponse.from(merchant);
  }
}
