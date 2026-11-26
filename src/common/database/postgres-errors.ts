import { QueryFailedError } from 'typeorm';

const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';

interface PgDriverError {
  code?: string;
  constraint?: string;
}

function driverError(error: unknown): PgDriverError | undefined {
  return error instanceof QueryFailedError
    ? (error.driverError as PgDriverError)
    : undefined;
}

/**
 * True when `error` is a unique violation, optionally of one named constraint.
 * Insert-and-catch is the only race-free way to enforce uniqueness: a
 * "look it up first" check lets two concurrent requests both pass.
 */
export function isUniqueViolation(
  error: unknown,
  constraint?: string,
): boolean {
  const pg = driverError(error);
  return (
    pg?.code === UNIQUE_VIOLATION &&
    (constraint === undefined || pg.constraint === constraint)
  );
}

export function isCheckViolation(error: unknown, constraint?: string): boolean {
  const pg = driverError(error);
  return (
    pg?.code === CHECK_VIOLATION &&
    (constraint === undefined || pg.constraint === constraint)
  );
}
