import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PaymentProcessor } from '../payments/application/payment-processor.js';
import { OutcomePolicy, RandomOutcomePolicy } from './outcome-policy.js';
import { ProcessorTransactionEntity } from './processor-transaction.entity.js';
import { SimulatedPaymentProcessor } from './simulated-payment-processor.js';

/**
 * Binds the PaymentProcessor port to the simulator. Swapping in a real
 * processor means providing another adapter here; payments do not change.
 */
@Module({
  imports: [TypeOrmModule.forFeature([ProcessorTransactionEntity])],
  providers: [
    { provide: OutcomePolicy, useClass: RandomOutcomePolicy },
    { provide: PaymentProcessor, useClass: SimulatedPaymentProcessor },
  ],
  exports: [PaymentProcessor],
})
export class PaymentProcessorSimModule {}
