import { IsEmail, IsString, Length, Matches, MaxLength } from 'class-validator';
import {
  normalizeEmail,
  normalizeIdentifier,
  trim,
} from '../../../common/validation/transforms.js';
import type { CustomerStatus } from '../../customers/domain/customer-status.js';
import type { MerchantStatus } from '../../merchants/domain/merchant.js';

// NIST SP 800-63B: length over composition rules. The upper bound keeps a
// huge "password" from being an expensive hashing request.
const PASSWORD_MIN = 12;
const PASSWORD_MAX = 128;

class CredentialsDto {
  /** @example "ana@example.com" */
  @normalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email: string;

  /** 12 to 128 characters. @example "correct horse battery staple" */
  @IsString()
  @Length(PASSWORD_MIN, PASSWORD_MAX)
  password: string;
}

export class RegisterCustomerDto extends CredentialsDto {
  /** @example "Ana Pérez" */
  @trim()
  @IsString()
  @Length(2, 200)
  fullName: string;

  /** National id, letters, digits and dashes. @example "V-12345678" */
  @normalizeIdentifier()
  @IsString()
  @Matches(/^[A-Z0-9-]{5,32}$/, {
    message: 'documentNumber must be 5-32 letters, digits or dashes',
  })
  documentNumber: string;
}

export class RegisterMerchantDto extends CredentialsDto {
  /** @example "Electro Hogar C.A." */
  @trim()
  @IsString()
  @Length(2, 200)
  legalName: string;

  /** Tax registration number (RIF). @example "J-40123456-7" */
  @normalizeIdentifier()
  @IsString()
  @Matches(/^[A-Z0-9-]{5,32}$/, {
    message: 'taxId must be 5-32 letters, digits or dashes',
  })
  taxId: string;
}

export class LoginDto {
  /** @example "ana@example.com" */
  @normalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email: string;

  // No minimum here: login must not reveal the password policy, only the upper bound.
  @IsString()
  @MaxLength(PASSWORD_MAX)
  password: string;
}

export class RefreshTokenDto {
  @IsString()
  @MaxLength(128)
  refreshToken: string;
}

export class TokenPairResponse {
  /** @example "Bearer" */
  tokenType: 'Bearer';
  accessToken: string;
  /** Access token lifetime in seconds. @example 900 */
  expiresIn: number;
  /** Single-use: every refresh returns a new one and spends the old one. */
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

export class RegisteredCustomerResponse {
  userId: string;
  customerId: string;
  email: string;
  /** @example "ACTIVE" */
  status: CustomerStatus;
}

export class RegisteredMerchantResponse {
  userId: string;
  merchantId: string;
  email: string;
  /** @example "PENDING_APPROVAL" */
  status: MerchantStatus;
}
