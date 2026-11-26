import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminLedgerController } from './api/admin-ledger.controller.js';
import { LedgerService } from './application/ledger.service.js';
import { LedgerAccountEntity } from './infrastructure/ledger-account.entity.js';
import { LedgerEntryEntity } from './infrastructure/ledger-entry.entity.js';
import { LedgerTransactionEntity } from './infrastructure/ledger-transaction.entity.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      LedgerAccountEntity,
      LedgerTransactionEntity,
      LedgerEntryEntity,
    ]),
  ],
  controllers: [AdminLedgerController],
  providers: [LedgerService],
  exports: [LedgerService],
})
export class LedgerModule {}
