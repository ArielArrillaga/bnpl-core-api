import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from '../../../common/auth/authenticated-user.js';
import { CurrentUser, Roles } from '../../../common/auth/decorators.js';
import { Role } from '../../../common/auth/role.js';
import { DelinquencyService } from '../application/delinquency.service.js';
import { LateFeesService } from '../application/late-fees.service.js';
import { DelinquencyRunResponse, LateFeeResponse } from './delinquency.dto.js';

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/jobs')
export class AdminJobsController {
  constructor(private readonly delinquency: DelinquencyService) {}

  /**
   * Run the delinquency job now (it also runs on a schedule). Idempotent:
   * a second run the same day reports nothing new.
   */
  @Post('delinquency/run')
  @HttpCode(200)
  run(): Promise<DelinquencyRunResponse> {
    return this.delinquency.run();
  }
}

@ApiTags('me')
@ApiBearerAuth()
@Roles(Role.CUSTOMER)
@Controller('me/late-fees')
export class MyLateFeesController {
  constructor(private readonly lateFees: LateFeesService) {}

  /** My late fees, newest first. */
  @Get()
  async list(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<LateFeeResponse[]> {
    const fees = await this.lateFees.listForCustomerUser(user.id);
    return fees.map((fee) => LateFeeResponse.from(fee));
  }
}
