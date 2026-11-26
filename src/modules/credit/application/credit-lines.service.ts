import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, Repository } from 'typeorm';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { reassignLimit } from '../domain/credit-line.js';
import { CreditLineEntity } from '../infrastructure/credit-line.entity.js';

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
   * Locks the row (SELECT ... FOR UPDATE) for the read-modify-write, so a
   * purchase reserving credit at the same moment is serialized with this change.
   */
  setLimit(
    customerId: string,
    newLimitCents: number,
  ): Promise<CreditLineEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(CreditLineEntity);
      const line = await repo
        .createQueryBuilder('line')
        .setLock('pessimistic_write')
        .where('line.customerId = :customerId', { customerId })
        .getOne();

      if (!line) {
        throw new AppError(ErrorCode.NOT_FOUND, 'Customer not found.');
      }

      const next = reassignLimit(line, newLimitCents);
      line.limitCents = next.limitCents;
      line.availableCents = next.availableCents;
      return repo.save(line);
    });
  }
}
