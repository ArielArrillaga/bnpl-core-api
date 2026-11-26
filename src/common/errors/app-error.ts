import { ERROR_STATUS, type ErrorCode } from './error-code.js';

/**
 * An expected failure with a stable code. Framework-free on purpose: domain
 * code throws it without knowing about HTTP; the status comes from the code
 * and {@link ProblemDetailsFilter} renders it as RFC 9457 problem details.
 */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    /** Extra members added to the problem body (e.g. `errors`). */
    readonly extensions: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'AppError';
  }

  get status(): number {
    return ERROR_STATUS[this.code];
  }
}
