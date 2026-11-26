import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Role } from '../../../common/auth/role.js';
import { isUniqueViolation } from '../../../common/database/postgres-errors.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { CustomersService } from '../../customers/application/customers.service.js';
import type { CustomerStatus } from '../../customers/domain/customer-status.js';
import { UQ_CUSTOMERS_DOCUMENT_NUMBER } from '../../customers/infrastructure/customer.entity.js';
import { MerchantsService } from '../../merchants/application/merchants.service.js';
import type { MerchantStatus } from '../../merchants/domain/merchant.js';
import { UQ_MERCHANTS_TAX_ID } from '../../merchants/infrastructure/merchant.entity.js';
import { UsersService } from '../../users/application/users.service.js';
import { UQ_USERS_EMAIL } from '../../users/infrastructure/user.entity.js';
import { PasswordHasher } from './password-hasher.js';

interface Credentials {
  email: string;
  password: string;
}

export interface RegisterCustomerInput extends Credentials {
  fullName: string;
  documentNumber: string;
}

export interface RegisterMerchantInput extends Credentials {
  legalName: string;
  taxId: string;
}

export interface RegisteredCustomer {
  userId: string;
  customerId: string;
  email: string;
  status: CustomerStatus;
}

export interface RegisteredMerchant {
  userId: string;
  merchantId: string;
  email: string;
  status: MerchantStatus;
}

const CONFLICTS: [constraint: string, code: ErrorCode, message: string][] = [
  [
    UQ_USERS_EMAIL,
    ErrorCode.EMAIL_ALREADY_REGISTERED,
    'This email is already registered.',
  ],
  [
    UQ_CUSTOMERS_DOCUMENT_NUMBER,
    ErrorCode.DOCUMENT_ALREADY_REGISTERED,
    'This document number is already registered.',
  ],
  [
    UQ_MERCHANTS_TAX_ID,
    ErrorCode.TAX_ID_ALREADY_REGISTERED,
    'This tax id is already registered.',
  ],
];

/**
 * Creates the user and its profile in one transaction. Duplicates are detected
 * by the database's unique constraints (insert, then map the violation), which
 * stays correct when two identical sign-ups race.
 */
@Injectable()
export class RegistrationService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly hasher: PasswordHasher,
    private readonly users: UsersService,
    private readonly customers: CustomersService,
    private readonly merchants: MerchantsService,
  ) {}

  async registerCustomer(
    input: RegisterCustomerInput,
  ): Promise<RegisteredCustomer> {
    // Hash before opening the transaction: it is slow, and a transaction must stay short.
    const passwordHash = await this.hasher.hash(input.password);

    return this.mapConflicts(() =>
      this.dataSource.transaction(async (manager) => {
        const user = await this.users.create(manager, {
          email: input.email,
          passwordHash,
          role: Role.CUSTOMER,
        });
        const customer = await this.customers.create(manager, {
          userId: user.id,
          fullName: input.fullName,
          documentNumber: input.documentNumber,
        });
        return {
          userId: user.id,
          customerId: customer.id,
          email: user.email,
          status: customer.status,
        };
      }),
    );
  }

  async registerMerchant(
    input: RegisterMerchantInput,
  ): Promise<RegisteredMerchant> {
    const passwordHash = await this.hasher.hash(input.password);

    return this.mapConflicts(() =>
      this.dataSource.transaction(async (manager) => {
        const user = await this.users.create(manager, {
          email: input.email,
          passwordHash,
          role: Role.MERCHANT,
        });
        const merchant = await this.merchants.create(manager, {
          userId: user.id,
          legalName: input.legalName,
          taxId: input.taxId,
        });
        return {
          userId: user.id,
          merchantId: merchant.id,
          email: user.email,
          status: merchant.status,
        };
      }),
    );
  }

  /** Not exposed over HTTP: admins are created by the seed or an operator. */
  async registerAdmin(input: Credentials): Promise<{ userId: string }> {
    const passwordHash = await this.hasher.hash(input.password);
    const user = await this.mapConflicts(() =>
      this.users.create(this.dataSource.manager, {
        email: input.email,
        passwordHash,
        role: Role.ADMIN,
      }),
    );
    return { userId: user.id };
  }

  private async mapConflicts<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      for (const [constraint, code, message] of CONFLICTS) {
        if (isUniqueViolation(error, constraint))
          throw new AppError(code, message);
      }
      throw error;
    }
  }
}
