import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../../common/auth/authenticated-user.js';
import { CurrentUser, Roles } from '../../../common/auth/decorators.js';
import { Role } from '../../../common/auth/role.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { CreditLineResponse } from '../../credit/api/credit-line.dto.js';
import { CreditLinesService } from '../../credit/application/credit-lines.service.js';
import { CustomersService } from '../../customers/application/customers.service.js';
import { MerchantsService } from '../../merchants/application/merchants.service.js';
import type {
  CustomerProfileResponse,
  MerchantProfileResponse,
} from './me.dto.js';
import { MeResponse } from './me.dto.js';

/** The caller's own data. Everything is scoped by the authenticated user id. */
@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(
    private readonly customers: CustomersService,
    private readonly merchants: MerchantsService,
    private readonly creditLines: CreditLinesService,
  ) {}

  /** Profile, status and, for customers, the credit line. */
  @Get()
  async me(@CurrentUser() user: AuthenticatedUser): Promise<MeResponse> {
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      customer:
        user.role === Role.CUSTOMER
          ? await this.customerProfile(user.id)
          : null,
      merchant:
        user.role === Role.MERCHANT
          ? await this.merchantProfile(user.id)
          : null,
    };
  }

  @Get('credit-line')
  @Roles(Role.CUSTOMER)
  async creditLine(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<CreditLineResponse> {
    const profile = await this.customerProfile(user.id);
    return profile.creditLine;
  }

  private async customerProfile(
    userId: string,
  ): Promise<CustomerProfileResponse> {
    const customer = await this.customers.findByUserId(userId);
    const line = customer
      ? await this.creditLines.findByCustomerId(customer.id)
      : null;
    if (!customer || !line) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Customer profile not found.');
    }

    return {
      id: customer.id,
      fullName: customer.fullName,
      documentNumber: customer.documentNumber,
      status: customer.status,
      blockedReason: customer.blockedReason,
      blockedAt: customer.blockedAt,
      creditLine: CreditLineResponse.from(line),
    };
  }

  private async merchantProfile(
    userId: string,
  ): Promise<MerchantProfileResponse> {
    const merchant = await this.merchants.findByUserId(userId);
    if (!merchant) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Merchant profile not found.');
    }

    return {
      id: merchant.id,
      legalName: merchant.legalName,
      taxId: merchant.taxId,
      status: merchant.status,
      commissionBps: merchant.commissionBps,
    };
  }
}
