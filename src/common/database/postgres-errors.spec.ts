import { QueryFailedError } from 'typeorm';
import { isCheckViolation, isUniqueViolation } from './postgres-errors.js';

function queryError(code: string, constraint: string) {
  return new QueryFailedError(
    'INSERT ...',
    [],
    Object.assign(new Error('pg'), { code, constraint }),
  );
}

describe('postgres error helpers', () => {
  it('detects a unique violation, optionally by constraint name', () => {
    const error = queryError('23505', 'uq_users_email');

    expect(isUniqueViolation(error)).toBe(true);
    expect(isUniqueViolation(error, 'uq_users_email')).toBe(true);
    expect(isUniqueViolation(error, 'uq_other')).toBe(false);
  });

  it('detects a check violation', () => {
    const error = queryError('23514', 'ck_credit_lines_available_le_limit');

    expect(isCheckViolation(error, 'ck_credit_lines_available_le_limit')).toBe(
      true,
    );
    expect(isUniqueViolation(error)).toBe(false);
  });

  it('ignores errors that do not come from the database', () => {
    expect(isUniqueViolation(new Error('23505'))).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
  });
});
