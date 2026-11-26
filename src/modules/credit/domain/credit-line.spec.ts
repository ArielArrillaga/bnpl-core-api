import { AppError } from '../../../common/errors/app-error.js';
import { reassignLimit, release, reserve, usedCents } from './credit-line.js';

describe('credit line', () => {
  describe('reserve', () => {
    it('takes the amount out of available credit', () => {
      expect(
        reserve({ limitCents: 10_000, availableCents: 8000 }, 3000),
      ).toEqual({ limitCents: 10_000, availableCents: 5000 });
    });

    it('allows using the last cent', () => {
      expect(
        reserve({ limitCents: 10_000, availableCents: 3000 }, 3000)
          .availableCents,
      ).toBe(0);
    });

    it('rejects more than available with INSUFFICIENT_CREDIT', () => {
      const error = catchError(() =>
        reserve({ limitCents: 10_000, availableCents: 3000 }, 3001),
      );

      expect(error.code).toBe('INSUFFICIENT_CREDIT');
      expect(error.extensions).toEqual({
        availableCents: 3000,
        requestedCents: 3001,
      });
    });

    it.each([0, -1, 0.5])('rejects a non-positive amount (%s)', (amount) => {
      expect(
        catchError(() => reserve({ limitCents: 1, availableCents: 1 }, amount))
          .code,
      ).toBe('VALIDATION_ERROR');
    });
  });

  it('derives used credit from limit and available', () => {
    expect(usedCents({ limitCents: 100_000, availableCents: 25_000 })).toBe(
      75_000,
    );
  });

  describe('reassignLimit', () => {
    it('raises the limit and keeps the amount in use', () => {
      expect(
        reassignLimit({ limitCents: 100_000, availableCents: 40_000 }, 150_000),
      ).toEqual({ limitCents: 150_000, availableCents: 90_000 });
    });

    it('lowers the limit and keeps the amount in use', () => {
      expect(
        reassignLimit({ limitCents: 100_000, availableCents: 40_000 }, 70_000),
      ).toEqual({ limitCents: 70_000, availableCents: 10_000 });
    });

    it('allows lowering the limit exactly to the amount in use', () => {
      expect(
        reassignLimit({ limitCents: 100_000, availableCents: 40_000 }, 60_000),
      ).toEqual({ limitCents: 60_000, availableCents: 0 });
    });

    it('assigns a first limit to a new line', () => {
      expect(
        reassignLimit({ limitCents: 0, availableCents: 0 }, 50_000),
      ).toEqual({ limitCents: 50_000, availableCents: 50_000 });
    });

    it('rejects a limit below the amount in use', () => {
      const error = catchError(() =>
        reassignLimit({ limitCents: 100_000, availableCents: 40_000 }, 59_999),
      );

      expect(error.code).toBe('CREDIT_LIMIT_BELOW_USED');
      expect(error.extensions).toEqual({
        usedCents: 60_000,
        requestedLimitCents: 59_999,
      });
    });

    it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 2, Number.NaN])(
      'rejects an invalid amount (%s)',
      (amount) => {
        const error = catchError(() =>
          reassignLimit({ limitCents: 0, availableCents: 0 }, amount),
        );
        expect(error.code).toBe('VALIDATION_ERROR');
      },
    );
  });
});

function catchError(fn: () => unknown): AppError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected an AppError');
}

describe('release', () => {
  it('gives repaid principal back to available credit', () => {
    expect(release({ limitCents: 1000, availableCents: 200 }, 300)).toEqual({
      limitCents: 1000,
      availableCents: 500,
    });
  });

  it('never releases more than is in use', () => {
    expect(() =>
      release({ limitCents: 1000, availableCents: 900 }, 101),
    ).toThrow(/only 100 are in use/);
  });

  it('rejects non-positive amounts', () => {
    expect(() => release({ limitCents: 1000, availableCents: 0 }, 0)).toThrow(
      AppError,
    );
  });
});
