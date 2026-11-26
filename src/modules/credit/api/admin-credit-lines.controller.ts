import { Body, Controller, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../../common/auth/decorators.js';
import { Role } from '../../../common/auth/role.js';
import { CreditLinesService } from '../application/credit-lines.service.js';
import { CreditLineResponse, SetCreditLimitDto } from './credit-line.dto.js';

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/customers')
export class AdminCreditLinesController {
  constructor(private readonly creditLines: CreditLinesService) {}

  /**
   * Assign or change a customer's credit limit. Amounts already in use are kept;
   * a limit below them is rejected with CREDIT_LIMIT_BELOW_USED.
   */
  @Put(':customerId/credit-line')
  async setLimit(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() body: SetCreditLimitDto,
  ): Promise<CreditLineResponse> {
    const line = await this.creditLines.setLimit(customerId, body.limitCents);
    return CreditLineResponse.from(line);
  }
}
