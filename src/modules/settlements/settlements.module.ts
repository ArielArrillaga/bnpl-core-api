import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LedgerModule } from '../ledger/ledger.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import {
  AdminSettlementsController,
  MerchantSettlementsController,
} from './api/settlements.controller.js';
import { SettlementsService } from './application/settlements.service.js';
import { MerchantSettlementEntity } from './infrastructure/merchant-settlement.entity.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([MerchantSettlementEntity]),
    LedgerModule,
    MerchantsModule,
  ],
  controllers: [MerchantSettlementsController, AdminSettlementsController],
  providers: [SettlementsService],
  exports: [SettlementsService],
})
export class SettlementsModule {}
