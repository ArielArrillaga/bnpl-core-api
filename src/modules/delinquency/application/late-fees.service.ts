import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, Repository } from 'typeorm';
import { Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { CustomersService } from '../../customers/application/customers.service.js';
import {
  LateFeeEntity,
  LateFeeStatus,
} from '../infrastructure/late-fee.entity.js';

export interface LateFeePayment {
  lateFeeId: string;
  amountCents: number;
}

/**
 * The late-fee side of a payment. Runs in the caller's transaction, after the
 * caller locked the customer's credit line (lock order).
 */
@Injectable()
export class LateFeesService {
  constructor(
    @InjectRepository(LateFeeEntity)
    private readonly lateFees: Repository<LateFeeEntity>,
    private readonly customers: CustomersService,
    private readonly clock: Clock,
  ) {}

  async pendingCents(
    manager: EntityManager,
    customerId: string,
  ): Promise<number> {
    const [row] = await manager.query<{ owed: string | null }[]>(
      `SELECT SUM(amount_cents - paid_cents) AS owed
         FROM late_fees WHERE customer_id = $1 AND status = 'PENDING'`,
      [customerId],
    );
    return Number(row.owed ?? 0);
  }

  lockPending(
    manager: EntityManager,
    customerId: string,
  ): Promise<LateFeeEntity[]> {
    return manager
      .getRepository(LateFeeEntity)
      .createQueryBuilder('fee')
      .setLock('pessimistic_write')
      .where('fee.customerId = :customerId', { customerId })
      .andWhere('fee.status = :status', { status: LateFeeStatus.PENDING })
      .orderBy('fee.id', 'ASC')
      .getMany();
  }

  /** Applies allocations to fees the caller locked with {@link lockPending}. */
  async apply(
    manager: EntityManager,
    locked: LateFeeEntity[],
    payments: LateFeePayment[],
  ): Promise<void> {
    if (payments.length === 0) return;
    const byId = new Map(locked.map((fee) => [fee.id, fee]));
    for (const payment of payments) {
      const fee = byId.get(payment.lateFeeId);
      if (!fee) {
        throw new Error(`Late fee ${payment.lateFeeId} is not locked`);
      }
      fee.paidCents += payment.amountCents;
      if (fee.paidCents === fee.amountCents) {
        fee.status = LateFeeStatus.PAID;
        fee.paidAt = this.clock.now();
      }
    }
    await manager.getRepository(LateFeeEntity).save([...byId.values()]);
  }

  async listForCustomerUser(userId: string): Promise<LateFeeEntity[]> {
    const customer = await this.customers.findByUserId(userId);
    if (!customer) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Customer profile not found.');
    }
    return this.lateFees.find({
      where: { customerId: customer.id },
      order: { id: 'DESC' },
      take: 50,
    });
  }
}
