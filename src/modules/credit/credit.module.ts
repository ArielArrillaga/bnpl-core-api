import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminCreditLinesController } from './api/admin-credit-lines.controller.js';
import { CreditLinesService } from './application/credit-lines.service.js';
import { CreditLineEntity } from './infrastructure/credit-line.entity.js';

@Module({
  imports: [TypeOrmModule.forFeature([CreditLineEntity])],
  controllers: [AdminCreditLinesController],
  providers: [CreditLinesService],
  exports: [CreditLinesService],
})
export class CreditModule {}
