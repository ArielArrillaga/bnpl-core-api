import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CreditModule } from '../credit/credit.module.js';
import { AdminCustomersController } from './api/admin-customers.controller.js';
import { CustomersService } from './application/customers.service.js';
import { CustomerEntity } from './infrastructure/customer.entity.js';

@Module({
  imports: [TypeOrmModule.forFeature([CustomerEntity]), CreditModule],
  controllers: [AdminCustomersController],
  providers: [CustomersService],
  exports: [CustomersService],
})
export class CustomersModule {}
