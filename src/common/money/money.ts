/**
 * An amount of money in minor units (cents) and a currency. Immutable.
 *
 * - Amounts are integers: floating point never touches money.
 * - Multiplications run in BigInt, so `amount × rate` cannot lose precision
 *   even when the product exceeds 2^53; results are range-checked back.
 * - Rounding is half-even (banker's rounding): ties go to the even cent, so
 *   rounding errors do not drift in one direction over many operations.
 * - Every operation between two amounts requires the same currency.
 */
export class Money {
  private constructor(
    readonly cents: number,
    readonly currency: string,
  ) {}

  static of(cents: number, currency = 'USD'): Money {
    if (!Number.isSafeInteger(cents)) {
      throw new RangeError(`Money needs a safe integer of cents, got ${cents}`);
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new RangeError(
        `Currency must be an ISO 4217 code, got ${currency}`,
      );
    }
    return new Money(cents, currency);
  }

  static zero(currency = 'USD'): Money {
    return Money.of(0, currency);
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.cents + other.cents, this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.cents - other.cents, this.currency);
  }

  /** `this × bps / 10 000`, rounded half-even. 350 bps = 3.50 %. */
  percentageBps(bps: number): Money {
    if (!Number.isSafeInteger(bps)) {
      throw new RangeError(`Basis points must be an integer, got ${bps}`);
    }
    return Money.of(
      divideHalfEven(BigInt(this.cents) * BigInt(bps), 10_000n),
      this.currency,
    );
  }

  /**
   * Splits into `parts` amounts that always sum exactly to this one and differ
   * by at most one cent. Leftover cents go to the LAST parts, so earlier
   * installments are never larger than later ones (e.g. 1000 / 3 = 333, 333, 334).
   */
  allocate(parts: number): Money[] {
    if (!Number.isSafeInteger(parts) || parts < 1) {
      throw new RangeError(`Cannot allocate into ${parts} parts`);
    }
    if (this.cents < 0) {
      throw new RangeError('Cannot allocate a negative amount');
    }
    const base = Math.floor(this.cents / parts);
    const remainder = this.cents - base * parts;
    return Array.from({ length: parts }, (_, i) =>
      Money.of(base + (i >= parts - remainder ? 1 : 0), this.currency),
    );
  }

  isZero(): boolean {
    return this.cents === 0;
  }

  isNegative(): boolean {
    return this.cents < 0;
  }

  isPositive(): boolean {
    return this.cents > 0;
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.cents === other.cents;
  }

  greaterThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.cents > other.cents;
  }

  lessThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.cents < other.cents;
  }

  toString(): string {
    const sign = this.cents < 0 ? '-' : '';
    const abs = Math.abs(this.cents);
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')} ${this.currency}`;
  }

  toJSON(): { cents: number; currency: string } {
    return { cents: this.cents, currency: this.currency };
  }

  private assertSameCurrency(other: Money): void {
    if (other.currency !== this.currency) {
      throw new TypeError(
        `Currency mismatch: ${this.currency} vs ${other.currency}`,
      );
    }
  }
}

/** Integer division rounding half to even, exact for any BigInt operands (divisor > 0). */
export function divideHalfEven(numerator: bigint, divisor: bigint): number {
  if (divisor <= 0n) throw new RangeError('Divisor must be positive');

  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  let quotient = abs / divisor;
  const twiceRemainder = (abs % divisor) * 2n;

  if (
    twiceRemainder > divisor ||
    (twiceRemainder === divisor && quotient % 2n === 1n)
  ) {
    quotient += 1n;
  }

  const result = negative ? -quotient : quotient;
  if (
    result > BigInt(Number.MAX_SAFE_INTEGER) ||
    result < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    throw new RangeError('Result exceeds the safe integer range');
  }
  return Number(result);
}
