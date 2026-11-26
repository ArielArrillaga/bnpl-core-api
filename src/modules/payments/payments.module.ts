import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CreditModule } from '../credit/credit.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { DelinquencyModule } from '../delinquency/delinquency.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { PaymentProcessorSimModule } from '../payment-processor-sim/payment-processor-sim.module.js';
import { PurchasesModule } from '../purchases/purchases.module.js';
import { SettlementsModule } from '../settlements/settlements.module.js';
import {
  MyPaymentsController,
  PaymentsController,
} from './api/payments.controller.js';
import { PaymentRetryWorker } from './application/payment-retry.worker.js';
import { PaymentsService } from './application/payments.service.js';
import { PaymentAllocationEntity } from './infrastructure/payment-allocation.entity.js';
import { PaymentEntity } from './infrastructure/payment.entity.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([PaymentEntity, PaymentAllocationEntity]),
    CustomersModule,
    CreditModule,
    PurchasesModule,
    SettlementsModule,
    LedgerModule,
    OutboxModule,
    DelinquencyModule,
    PaymentProcessorSimModule,
  ],
  controllers: [PaymentsController, MyPaymentsController],
  providers: [PaymentsService, PaymentRetryWorker],
  exports: [PaymentsService, PaymentRetryWorker],
})
export class PaymentsModule {}
