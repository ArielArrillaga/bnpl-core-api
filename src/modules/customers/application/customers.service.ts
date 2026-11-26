import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, Repository } from 'typeorm';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { CreditLinesService } from '../../credit/application/credit-lines.service.js';
import { CustomerStatus } from '../domain/customer-status.js';
import { CustomerEntity } from '../infrastructure/customer.entity.js';

export interface NewCustomer {
  userId: string;
  fullName: string;
  documentNumber: string;
}

@Injectable()
export class CustomersService {
  constructor(
    @InjectRepository(CustomerEntity)
    private readonly customers: Repository<CustomerEntity>,
    private readonly creditLines: CreditLinesService,
  ) {}

  /**
   * Creates the customer with its (zero) credit line, inside the caller's
   * transaction: either both rows exist or neither does.
   */
  async create(
    manager: EntityManager,
    input: NewCustomer,
  ): Promise<CustomerEntity> {
    const repo = manager.getRepository(CustomerEntity);
    const customer = await repo.save(
      repo.create({ ...input, status: CustomerStatus.ACTIVE }),
    );
    await this.creditLines.openFor(manager, customer.id);
    return customer;
  }

  findByUserId(userId: string): Promise<CustomerEntity | null> {
    return this.customers.findOneBy({ userId });
  }

  findByEmail(email: string): Promise<CustomerEntity | null> {
    return this.customers.findOne({
      where: { user: { email } },
      relations: { user: true },
    });
  }

  /** Reads the customer inside the caller's transaction (after the caller took its locks). */
  async getInTransaction(
    manager: EntityManager,
    id: string,
  ): Promise<CustomerEntity> {
    const customer = await manager.findOneBy(CustomerEntity, { id });
    if (!customer) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Customer not found.');
    }
    return customer;
  }
}
