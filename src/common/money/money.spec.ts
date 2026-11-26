import fc from 'fast-check';
import { divideHalfEven, Money } from './money.js';

const usd = (cents: number) => Money.of(cents);
const centsOf = (amounts: Money[]) => amounts.map((m) => m.cents);

describe('Money', () => {
  describe('construction', () => {
    it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
      'rejects a non-integer or unsafe amount (%s)',
      (cents) => {
        expect(() => Money.of(cents)).toThrow(RangeError);
      },
    );

    it('rejects a currency that is not an ISO code', () => {
      expect(() => Money.of(100, 'usd')).toThrow(RangeError);
    });

    it('defaults to USD', () => {
      expect(Money.of(100).currency).toBe('USD');
    });
  });

  describe('arithmetic', () => {
    it('adds and subtracts', () => {
      expect(usd(1050).add(usd(250)).cents).toBe(1300);
      expect(usd(1050).subtract(usd(2000)).cents).toBe(-950);
    });

    it('refuses to mix currencies', () => {
      expect(() => usd(100).add(Money.of(100, 'VES'))).toThrow(TypeError);
      expect(() => usd(100).lessThan(Money.of(100, 'VES'))).toThrow(TypeError);
    });

    it('compares', () => {
      expect(usd(2).greaterThan(usd(1))).toBe(true);
      expect(usd(1).lessThan(usd(2))).toBe(true);
      expect(usd(1).equals(usd(1))).toBe(true);
      expect(usd(1).equals(Money.of(1, 'VES'))).toBe(false);
    });

    it('formats for humans', () => {
      expect(usd(123_456).toString()).toBe('1234.56 USD');
      expect(usd(-5).toString()).toBe('-0.05 USD');
    });
  });

  describe('percentageBps (half-even rounding)', () => {
    it('computes a commission: 3.50 % of USD 100.00 is USD 3.50', () => {
      expect(usd(10_000).percentageBps(350).cents).toBe(350);
    });

    it.each([
      // amount × bps / 10000 = exact value → rounded
      [50, 5000, 25], // 25.0 exact
      [1, 5000, 0], //   0.5 → 0 (tie, 0 is even)
      [3, 5000, 2], //   1.5 → 2 (tie, 2 is even)
      [5, 5000, 2], //   2.5 → 2 (tie, 2 is even)
      [7, 5000, 4], //   3.5 → 4 (tie, 4 is even)
      [1, 6000, 1], //   0.6 → 1 (not a tie)
      [1, 4000, 0], //   0.4 → 0
      [-5, 5000, -2], // -2.5 → -2 (symmetric)
      [-7, 5000, -4], // -3.5 → -4
      [999, 2500, 250], // 249.75 → 250
    ])('%i cents × %i bps → %i cents', (cents, bps, expected) => {
      expect(usd(cents).percentageBps(bps).cents).toBe(expected);
    });

    it('stays exact when amount × bps exceeds 2^53', () => {
      const huge = usd(Number.MAX_SAFE_INTEGER);

      expect(huge.percentageBps(10_000).cents).toBe(Number.MAX_SAFE_INTEGER);
      expect(huge.percentageBps(5000).cents).toBe(4_503_599_627_370_496);
    });

    it('does not drift: ties round up as often as down', () => {
      const ties = [1, 3, 5, 7, 9, 11, 13, 15].map(
        (cents) => usd(cents).percentageBps(5000).cents * 2 - cents,
      );
      expect(ties.reduce((sum, error) => sum + error, 0)).toBe(0);
    });
  });

  describe('allocate', () => {
    it('puts leftover cents on the last parts: 1000 / 3 = 333, 333, 334', () => {
      expect(centsOf(usd(1000).allocate(3))).toEqual([333, 333, 334]);
    });

    it('spreads two leftover cents over the last two parts', () => {
      expect(centsOf(usd(1001).allocate(3))).toEqual([333, 334, 334]);
    });

    it('splits evenly when it can', () => {
      expect(centsOf(usd(7500).allocate(3))).toEqual([2500, 2500, 2500]);
    });

    it('handles fewer cents than parts', () => {
      expect(centsOf(usd(2).allocate(3))).toEqual([0, 1, 1]);
    });

    it.each([0, -1, 1.5])('rejects %s parts', (parts) => {
      expect(() => usd(100).allocate(parts)).toThrow(RangeError);
    });

    it('rejects a negative amount', () => {
      expect(() => usd(-100).allocate(2)).toThrow(RangeError);
    });

    // Property-based: for ANY amount and number of parts, no cent is lost or
    // created, and no two parts differ by more than one cent.
    it('always sums exactly to the original amount (property)', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
          fc.integer({ min: 1, max: 500 }),
          (cents, parts) => {
            const split = centsOf(usd(cents).allocate(parts));
            const sum = split.reduce((a, b) => a + b, 0);
            return (
              split.length === parts &&
              sum === cents &&
              Math.max(...split) - Math.min(...split) <= 1
            );
          },
        ),
      );
    });

    it('never makes an earlier part larger than a later one (property)', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 10_000_000 }),
          fc.integer({ min: 1, max: 24 }),
          (cents, parts) => {
            const split = centsOf(usd(cents).allocate(parts));
            return split.every((c, i) => i === 0 || split[i - 1] <= c);
          },
        ),
      );
    });
  });
});

describe('divideHalfEven', () => {
  it('matches exact rational rounding for random operands (property)', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 12n), max: 10n ** 12n }),
        fc.bigInt({ min: 1n, max: 10n ** 6n }),
        (numerator, divisor) => {
          const result = BigInt(divideHalfEven(numerator, divisor));
          // |numerator - result × divisor| ≤ divisor / 2: the nearest integer.
          const error = numerator - result * divisor;
          const absError = error < 0n ? -error : error;
          if (absError * 2n < divisor) return true;
          // Exact tie: result must be even.
          return absError * 2n === divisor && result % 2n === 0n;
        },
      ),
    );
  });

  it('rejects a non-positive divisor', () => {
    expect(() => divideHalfEven(10n, 0n)).toThrow(RangeError);
  });
});
