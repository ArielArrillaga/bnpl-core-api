import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PaymentProcessorSimModule } from '../payment-processor-sim/payment-processor-sim.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { ReconciliationController } from './api/reconciliation.controller.js';
import { ReconciliationScheduler } from './application/reconciliation.scheduler.js';
import { ReconciliationService } from './application/reconciliation.service.js';
import { ReconciliationItemEntity } from './infrastructure/reconciliation-item.entity.js';
import { ReconciliationRunEntity } from './infrastructure/reconciliation-run.entity.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ReconciliationRunEntity,
      ReconciliationItemEntity,
    ]),
    PaymentsModule,
    PaymentProcessorSimModule,
  ],
  controllers: [ReconciliationController],
  providers: [ReconciliationService, ReconciliationScheduler],
  exports: [ReconciliationService],
})
export class ReconciliationModule {}
