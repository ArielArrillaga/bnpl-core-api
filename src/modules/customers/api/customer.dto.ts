import { IsEmail } from 'class-validator';
import { normalizeEmail } from '../../../common/validation/transforms.js';
import type { CustomerStatus } from '../domain/customer-status.js';
import type { CustomerEntity } from '../infrastructure/customer.entity.js';

export class FindCustomersQuery {
  @normalizeEmail()
  @IsEmail()
  email: string;
}

export class CustomerSummaryResponse {
  id: string;
  userId: string;
  email: string;
  fullName: string;
  documentNumber: string;
  /** @example "ACTIVE" */
  status: CustomerStatus;
  createdAt: Date;

  static from(
    customer: CustomerEntity,
    email: string,
  ): CustomerSummaryResponse {
    return {
      id: customer.id,
      userId: customer.userId,
      email,
      fullName: customer.fullName,
      documentNumber: customer.documentNumber,
      status: customer.status,
      createdAt: customer.createdAt,
    };
  }
}
