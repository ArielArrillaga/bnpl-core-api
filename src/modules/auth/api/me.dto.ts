import type { Role } from '../../../common/auth/role.js';
import { CreditLineResponse } from '../../credit/api/credit-line.dto.js';
import type { CustomerStatus } from '../../customers/domain/customer-status.js';
import type { MerchantStatus } from '../../merchants/domain/merchant.js';

export class CustomerProfileResponse {
  id: string;
  fullName: string;
  documentNumber: string;
  /** @example "ACTIVE" */
  status: CustomerStatus;
  /** Why the account is blocked, e.g. DELINQUENCY (null unless BLOCKED). */
  blockedReason: string | null;
  blockedAt: Date | null;
  creditLine: CreditLineResponse;
}

export class MerchantProfileResponse {
  id: string;
  legalName: string;
  taxId: string;
  /** @example "ACTIVE" */
  status: MerchantStatus;
  /** @example 350 */
  commissionBps: number | null;
}

export class MeResponse {
  id: string;
  email: string;
  /** @example "CUSTOMER" */
  role: Role;
  /** Present for customers. */
  customer: CustomerProfileResponse | null;
  /** Present for merchants. */
  merchant: MerchantProfileResponse | null;
}
