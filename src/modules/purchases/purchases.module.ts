import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CreditModule } from '../credit/credit.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import {
  MerchantPurchasesController,
  MyPurchasesController,
  PurchasesController,
} from './api/purchases.controller.js';
import { PurchasesService } from './application/purchases.service.js';
import { InstallmentEntity } from './infrastructure/installment.entity.js';
import { PurchaseEntity } from './infrastructure/purchase.entity.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([PurchaseEntity, InstallmentEntity]),
    CustomersModule,
    MerchantsModule,
    CreditModule,
    LedgerModule,
  ],
  controllers: [
    PurchasesController,
    MyPurchasesController,
    MerchantPurchasesController,
  ],
  providers: [PurchasesService],
  exports: [PurchasesService],
})
export class PurchasesModule {}
