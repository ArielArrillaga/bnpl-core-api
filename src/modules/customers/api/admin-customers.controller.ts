import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../../common/auth/decorators.js';
import { Role } from '../../../common/auth/role.js';
import { CustomersService } from '../application/customers.service.js';
import { CustomerSummaryResponse, FindCustomersQuery } from './customer.dto.js';

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/customers')
export class AdminCustomersController {
  constructor(private readonly customers: CustomersService) {}

  /** Look up customers by email (an empty list when there is no match). */
  @Get()
  async find(
    @Query() query: FindCustomersQuery,
  ): Promise<CustomerSummaryResponse[]> {
    const customer = await this.customers.findByEmail(query.email);
    return customer
      ? [CustomerSummaryResponse.from(customer, query.email)]
      : [];
  }
}
