import { IsInt, Max, Min } from 'class-validator';
import { usedCents } from '../domain/credit-line.js';
import type { CreditLineEntity } from '../infrastructure/credit-line.entity.js';

export class SetCreditLimitDto {
  /** New credit limit in cents (100000 = USD 1,000.00). */
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  limitCents: number;
}

export class CreditLineResponse {
  /** @example 100000 */
  limitCents: number;
  /** @example 75000 */
  availableCents: number;
  /** @example 25000 */
  usedCents: number;
  /** @example "USD" */
  currency: string;
  updatedAt: Date;

  static from(line: CreditLineEntity): CreditLineResponse {
    return {
      limitCents: line.limitCents,
      availableCents: line.availableCents,
      usedCents: usedCents(line),
      currency: line.currency,
      updatedAt: line.updatedAt,
    };
  }
}
