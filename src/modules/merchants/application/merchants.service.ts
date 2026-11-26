import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, Repository } from 'typeorm';
import { Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { assertCanApprove, MerchantStatus } from '../domain/merchant.js';
import { MerchantEntity } from '../infrastructure/merchant.entity.js';

export interface NewMerchant {
  userId: string;
  legalName: string;
  taxId: string;
}

const LIST_LIMIT = 100;

@Injectable()
export class MerchantsService {
  constructor(
    @InjectRepository(MerchantEntity)
    private readonly merchants: Repository<MerchantEntity>,
    private readonly clock: Clock,
  ) {}

  /** Runs inside the caller's transaction. */
  create(manager: EntityManager, input: NewMerchant): Promise<MerchantEntity> {
    const repo = manager.getRepository(MerchantEntity);
    return repo.save(
      repo.create({ ...input, status: MerchantStatus.PENDING_APPROVAL }),
    );
  }

  findByUserId(userId: string): Promise<MerchantEntity | null> {
    return this.merchants.findOneBy({ userId });
  }

  findById(id: string): Promise<MerchantEntity | null> {
    return this.merchants.findOneBy({ id });
  }

  list(status?: MerchantStatus): Promise<MerchantEntity[]> {
    return this.merchants.find({
      where: status ? { status } : {},
      order: { createdAt: 'ASC' },
      take: LIST_LIMIT,
    });
  }

  /**
   * A single conditional UPDATE (`... WHERE status = 'PENDING_APPROVAL'`): two
   * admins approving at once cannot both win, and no lock is held.
   */
  async approve(id: string, commissionBps: number): Promise<MerchantEntity> {
    assertCanApprove(MerchantStatus.PENDING_APPROVAL, commissionBps);

    const result = await this.merchants.update(
      { id, status: MerchantStatus.PENDING_APPROVAL },
      {
        status: MerchantStatus.ACTIVE,
        commissionBps,
        approvedAt: this.clock.now(),
      },
    );

    const merchant = await this.merchants.findOneBy({ id });
    if (!merchant) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Merchant not found.');
    }
    if (!result.affected) {
      // It exists but was not pending: let the domain explain why.
      assertCanApprove(merchant.status, commissionBps);
    }
    return merchant;
  }
}
