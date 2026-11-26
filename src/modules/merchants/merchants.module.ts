import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminMerchantsController } from './api/admin-merchants.controller.js';
import { MerchantsService } from './application/merchants.service.js';
import { MerchantEntity } from './infrastructure/merchant.entity.js';

@Module({
  imports: [TypeOrmModule.forFeature([MerchantEntity])],
  controllers: [AdminMerchantsController],
  providers: [MerchantsService],
  exports: [MerchantsService],
})
export class MerchantsModule {}
