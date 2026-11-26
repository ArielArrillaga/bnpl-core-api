import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, Repository } from 'typeorm';
import { Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { Money } from '../../../common/money/money.js';
import { LedgerService } from '../../ledger/application/ledger.service.js';
import { settlementPosting } from '../../ledger/domain/posting.js';
import { MerchantsService } from '../../merchants/application/merchants.service.js';
import type { PurchaseEntity } from '../../purchases/infrastructure/purchase.entity.js';
import {
  MerchantSettlementEntity,
  SettlementStatus,
} from '../infrastructure/merchant-settlement.entity.js';

const LIST_LIMIT = 100;

@Injectable()
export class SettlementsService {
  constructor(
    @InjectRepository(MerchantSettlementEntity)
    private readonly settlements: Repository<MerchantSettlementEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly merchants: MerchantsService,
    private readonly ledger: LedgerService,
    private readonly clock: Clock,
  ) {}

  /**
   * Owes the merchant `total - commission` for a purchase that just became
   * ACTIVE. Runs in the caller's transaction; one settlement per purchase.
   */
  async createForPurchase(
    manager: EntityManager,
    purchase: PurchaseEntity,
  ): Promise<void> {
    await manager
      .createQueryBuilder()
      .insert()
      .into(MerchantSettlementEntity)
      .values(
        manager.getRepository(MerchantSettlementEntity).create({
          merchantId: purchase.merchantId,
          purchaseId: purchase.id,
          grossCents: purchase.totalCents,
          commissionCents: purchase.commissionCents,
          netCents: purchase.totalCents - purchase.commissionCents,
          currency: purchase.currency,
          status: SettlementStatus.PENDING,
          paidAt: null,
        }),
      )
      .orIgnore()
      .execute();
  }

  /**
   * Pays a pending settlement out (the bank transfer is simulated) and books
   * it. One conditional UPDATE: two concurrent payouts cannot both win.
   */
  pay(settlementId: string): Promise<MerchantSettlementEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(MerchantSettlementEntity);
      const result = await repo.update(
        { id: settlementId, status: SettlementStatus.PENDING },
        { status: SettlementStatus.PAID, paidAt: this.clock.now() },
      );
      const settlement = await repo.findOneBy({ id: settlementId });
      if (!settlement) {
        throw new AppError(ErrorCode.NOT_FOUND, 'Settlement not found.');
      }
      if (result.affected !== 1) {
        throw new AppError(
          ErrorCode.INVALID_STATE_TRANSITION,
          `Only a PENDING settlement can be paid; this one is ${settlement.status}.`,
          { settlementStatus: settlement.status },
        );
      }
      await this.ledger.post(
        manager,
        settlementPosting({
          settlementId: settlement.id,
          merchantId: settlement.merchantId,
          net: Money.of(settlement.netCents, settlement.currency),
        }),
      );
      return settlement;
    });
  }

  async listForMerchantUser(
    userId: string,
  ): Promise<MerchantSettlementEntity[]> {
    const merchant = await this.merchants.findByUserId(userId);
    if (!merchant) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Merchant profile not found.');
    }
    return this.settlements.find({
      where: { merchantId: merchant.id },
      order: { id: 'DESC' },
      take: LIST_LIMIT,
    });
  }

  list(status?: SettlementStatus): Promise<MerchantSettlementEntity[]> {
    return this.settlements.find({
      where: status ? { status } : {},
      order: { id: 'ASC' },
      take: LIST_LIMIT,
    });
  }
}
