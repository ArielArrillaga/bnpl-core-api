import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, Repository } from 'typeorm';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { reassignLimit, release, reserve } from '../domain/credit-line.js';
import { CreditLineEntity } from '../infrastructure/credit-line.entity.js';

/**
 * Lock order rule: every flow that moves credit locks the customer's credit
 * line FIRST, before touching purchases, installments or other rows. A single
 * global order means two transactions can never wait on each other in a cycle
 * (no deadlocks).
 */
@Injectable()
export class CreditLinesService {
  constructor(
    @InjectRepository(CreditLineEntity)
    private readonly creditLines: Repository<CreditLineEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** Every customer starts with a zero line; an admin assigns the limit. Runs in the caller's transaction. */
  openFor(
    manager: EntityManager,
    customerId: string,
  ): Promise<CreditLineEntity> {
    const repo = manager.getRepository(CreditLineEntity);
    return repo.save(
      repo.create({ customerId, limitCents: 0, availableCents: 0 }),
    );
  }

  findByCustomerId(customerId: string): Promise<CreditLineEntity | null> {
    return this.creditLines.findOneBy({ customerId });
  }

  /**
   * SELECT ... FOR UPDATE on the customer's line, inside the caller's
   * transaction. Until it commits, any other writer of this line waits.
   */
  async lockForCustomer(
    manager: EntityManager,
    customerId: string,
  ): Promise<CreditLineEntity> {
    const line = await manager
      .getRepository(CreditLineEntity)
      .createQueryBuilder('line')
      .setLock('pessimistic_write')
      .where('line.customerId = :customerId', { customerId })
      .getOne();

    if (!line) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Customer not found.');
    }
    return line;
  }

  /** Takes credit from a line the caller already locked with {@link lockForCustomer}. */
  reserveOnLocked(
    manager: EntityManager,
    line: CreditLineEntity,
    amountCents: number,
  ): Promise<CreditLineEntity> {
    const next = reserve(line, amountCents);
    line.availableCents = next.availableCents;
    return manager.getRepository(CreditLineEntity).save(line);
  }

  /** Gives repaid principal back, on a line the caller already locked. */
  releaseOnLocked(
    manager: EntityManager,
    line: CreditLineEntity,
    amountCents: number,
  ): Promise<CreditLineEntity> {
    const next = release(line, amountCents);
    line.availableCents = next.availableCents;
    return manager.getRepository(CreditLineEntity).save(line);
  }

  setLimit(
    customerId: string,
    newLimitCents: number,
  ): Promise<CreditLineEntity> {
    return this.dataSource.transaction(async (manager) => {
      const line = await this.lockForCustomer(manager, customerId);
      const next = reassignLimit(line, newLimitCents);
      line.limitCents = next.limitCents;
      line.availableCents = next.availableCents;
      return manager.getRepository(CreditLineEntity).save(line);
    });
  }
}
