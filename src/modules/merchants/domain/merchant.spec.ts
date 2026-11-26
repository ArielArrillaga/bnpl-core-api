import { AppError } from '../../../common/errors/app-error.js';
import { assertCanApprove, MerchantStatus } from './merchant.js';

function errorOf(fn: () => void): AppError | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error as AppError;
  }
}

describe('assertCanApprove', () => {
  it('accepts a pending merchant with a valid commission', () => {
    expect(() =>
      assertCanApprove(MerchantStatus.PENDING_APPROVAL, 350),
    ).not.toThrow();
  });

  it.each([0, 10_000])('accepts the boundary commission %i bps', (bps) => {
    expect(() =>
      assertCanApprove(MerchantStatus.PENDING_APPROVAL, bps),
    ).not.toThrow();
  });

  it.each([MerchantStatus.ACTIVE, MerchantStatus.SUSPENDED])(
    'rejects approving a %s merchant',
    (status) => {
      const error = errorOf(() => assertCanApprove(status, 350));
      expect(error?.code).toBe('INVALID_STATE_TRANSITION');
      expect(error?.extensions).toEqual({ currentStatus: status });
    },
  );

  it.each([-1, 10_001, 3.5])('rejects a commission of %s bps', (bps) => {
    const error = errorOf(() =>
      assertCanApprove(MerchantStatus.PENDING_APPROVAL, bps),
    );
    expect(error?.code).toBe('VALIDATION_ERROR');
  });
});
