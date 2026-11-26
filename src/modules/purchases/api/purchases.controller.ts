import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../../common/auth/authenticated-user.js';
import { CurrentUser, Roles } from '../../../common/auth/decorators.js';
import { Role } from '../../../common/auth/role.js';
import {
  CurrentIdempotencyClaim,
  Idempotent,
} from '../../../common/idempotency/idempotent.decorator.js';
import type { IdempotencyClaim } from '../../../common/idempotency/idempotency.service.js';
import { PurchasesService } from '../application/purchases.service.js';
import {
  CreatePurchaseDto,
  CustomerPurchasePageResponse,
  CustomerPurchaseResponse,
  InstallmentsQueryDto,
  MerchantPurchasePageResponse,
  MerchantPurchaseResponse,
  MyInstallmentResponse,
  PageQueryDto,
} from './purchase.dto.js';

@ApiTags('purchases')
@ApiBearerAuth()
@ApiExtraModels(CustomerPurchaseResponse, MerchantPurchaseResponse)
@Controller('purchases')
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  /**
   * Finance a purchase at an active merchant. Reserves the financed amount
   * (total − down payment) from the customer's credit line and creates the
   * installment plan.
   *
   * Requires an `Idempotency-Key`: a retry with the same key returns the
   * original response (`Idempotent-Replayed: true`) and never buys twice.
   */
  @Post()
  @Roles(Role.CUSTOMER)
  @Idempotent()
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreatePurchaseDto,
    @CurrentIdempotencyClaim() claim: IdempotencyClaim,
  ): Promise<CustomerPurchaseResponse> {
    const purchase = await this.purchases.create(user.id, body, {
      // The stored response commits in the same transaction as the purchase:
      // there is never a purchase without its key, nor a key without it.
      beforeCommit: (manager, created) =>
        claim.complete(manager, CustomerPurchaseResponse.from(created)),
    });
    return CustomerPurchaseResponse.from(purchase);
  }

  /**
   * One purchase. Customers see their own, merchants their sales (with the
   * commission), admins any. Someone else's purchase is a 404, not a 403, so
   * its existence is not revealed.
   */
  @Get(':purchaseId')
  @ApiOkResponse({
    schema: {
      oneOf: [
        { $ref: getSchemaPath(CustomerPurchaseResponse) },
        { $ref: getSchemaPath(MerchantPurchaseResponse) },
      ],
    },
  })
  async findOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('purchaseId', ParseUUIDPipe) purchaseId: string,
  ): Promise<CustomerPurchaseResponse | MerchantPurchaseResponse> {
    switch (user.role) {
      case Role.CUSTOMER:
        return CustomerPurchaseResponse.from(
          await this.purchases.findForCustomerUser(user.id, purchaseId),
        );
      case Role.MERCHANT:
        return MerchantPurchaseResponse.fromEntity(
          await this.purchases.findForMerchantUser(user.id, purchaseId),
        );
      case Role.ADMIN:
        return MerchantPurchaseResponse.fromEntity(
          await this.purchases.findById(purchaseId),
        );
    }
  }
}

@ApiTags('me')
@ApiBearerAuth()
@Roles(Role.CUSTOMER)
@Controller('me')
export class MyPurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  /** My purchases, newest first, with cursor pagination. */
  @Get('purchases')
  async list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PageQueryDto,
  ): Promise<CustomerPurchasePageResponse> {
    const page = await this.purchases.listForCustomerUser(user.id, query);
    return {
      items: page.items.map((p) => CustomerPurchaseResponse.from(p)),
      nextCursor: page.nextCursor,
    };
  }

  /** My installments across all purchases, by due date. */
  @Get('installments')
  async installments(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: InstallmentsQueryDto,
  ): Promise<MyInstallmentResponse[]> {
    const installments = await this.purchases.listInstallmentsForCustomerUser(
      user.id,
      query.status,
    );
    return installments.map((i) => MyInstallmentResponse.fromEntity(i));
  }
}

@ApiTags('merchants')
@ApiBearerAuth()
@Roles(Role.MERCHANT)
@Controller('merchants/me')
export class MerchantPurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  /** My sales, newest first, with the commission and net amount of each. */
  @Get('purchases')
  async list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PageQueryDto,
  ): Promise<MerchantPurchasePageResponse> {
    const page = await this.purchases.listForMerchantUser(user.id, query);
    return {
      items: page.items.map((p) => MerchantPurchaseResponse.fromEntity(p)),
      nextCursor: page.nextCursor,
    };
  }
}
