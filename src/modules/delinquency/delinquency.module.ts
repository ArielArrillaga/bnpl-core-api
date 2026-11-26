import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CreditModule } from '../credit/credit.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import {
  AdminJobsController,
  MyLateFeesController,
} from './api/delinquency.controller.js';
import { DelinquencyScheduler } from './application/delinquency.scheduler.js';
import { DelinquencyService } from './application/delinquency.service.js';
import { LateFeesService } from './application/late-fees.service.js';
import { LateFeeEntity } from './infrastructure/late-fee.entity.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([LateFeeEntity]),
    CustomersModule,
    CreditModule,
    LedgerModule,
    OutboxModule,
  ],
  controllers: [AdminJobsController, MyLateFeesController],
  providers: [DelinquencyService, LateFeesService, DelinquencyScheduler],
  exports: [DelinquencyService, LateFeesService],
})
export class DelinquencyModule {}
