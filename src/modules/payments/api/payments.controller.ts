import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../../../common/auth/authenticated-user.js';
import { CurrentUser, Roles } from '../../../common/auth/decorators.js';
import { Role } from '../../../common/auth/role.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import {
  CurrentIdempotencyClaim,
  Idempotent,
} from '../../../common/idempotency/idempotent.decorator.js';
import type { IdempotencyClaim } from '../../../common/idempotency/idempotency.service.js';
import { PaymentsService } from '../application/payments.service.js';
import { PaymentStatus } from '../domain/payment-status.js';
import { CreatePaymentDto, PaymentResponse } from './payment.dto.js';

@ApiTags('payments')
@ApiBearerAuth()
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /**
   * Pay towards my installments. The first attempt runs immediately:
   * 201 if it succeeded, 202 if the processor must be retried (poll
   * `Location`), 422 PAYMENT_DECLINED if it was declined.
   */
  @Post()
  @Roles(Role.CUSTOMER)
  @Idempotent()
  @ApiCreatedResponse({ type: PaymentResponse, description: 'Succeeded' })
  @ApiAcceptedResponse({
    type: PaymentResponse,
    description: 'Still processing: retried in the background',
  })
  @ApiUnprocessableEntityResponse({
    description: 'PAYMENT_DECLINED, or PAYMENT_EXCEEDS_BALANCE',
  })
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreatePaymentDto,
    @CurrentIdempotencyClaim() claim: IdempotencyClaim,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PaymentResponse> {
    const payment = await this.payments.create(
      user.id,
      body.amountCents,
      claim.key,
    );

    if (payment.status === PaymentStatus.FAILED) {
      throw new AppError(ErrorCode.PAYMENT_DECLINED, 'The payment failed.', {
        paymentId: payment.id,
        failureCode: payment.failureCode,
      });
    }
    if (payment.status !== PaymentStatus.SUCCEEDED) {
      res.status(202).location(`/v1/payments/${payment.id}`);
    }
    return PaymentResponse.from(payment);
  }

  /** One payment: customers see their own, admins any. */
  @Get(':paymentId')
  @Roles(Role.CUSTOMER, Role.ADMIN)
  async findOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
  ): Promise<PaymentResponse> {
    const payment =
      user.role === Role.ADMIN
        ? await this.payments.getById(paymentId)
        : await this.payments.getForCustomerUser(user.id, paymentId);
    return PaymentResponse.from(payment);
  }
}

@ApiTags('me')
@ApiBearerAuth()
@Roles(Role.CUSTOMER)
@Controller('me/payments')
export class MyPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /** My latest payments, newest first. */
  @Get()
  async list(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<PaymentResponse[]> {
    const payments = await this.payments.listForCustomerUser(user.id);
    return payments.map((p) => PaymentResponse.from(p));
  }
}
