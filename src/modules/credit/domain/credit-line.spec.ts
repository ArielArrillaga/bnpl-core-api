import { AppError } from '../../../common/errors/app-error.js';
import { reassignLimit, usedCents } from './credit-line.js';

describe('credit line', () => {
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
