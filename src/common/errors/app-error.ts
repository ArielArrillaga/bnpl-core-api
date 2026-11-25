import type { HttpStatus } from '@nestjs/common';
import type { ErrorCode } from './error-code.js';

/**
 * An expected failure with a stable code. Thrown by application code and
 * rendered as RFC 9457 problem details by {@link ProblemDetailsFilter}.
 */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: HttpStatus,
    message: string,
    /** Extra members added to the problem body (e.g. `errors`). */
    readonly extensions: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'AppError';
  }
}
