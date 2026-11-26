import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppError } from './app-error.js';
import { ErrorCode } from './error-code.js';
import {
  PROBLEM_CONTENT_TYPE,
  type ProblemDetails,
  problemType,
  statusTitle,
} from './problem-details.js';

type ProblemCore = Pick<ProblemDetails, 'status' | 'code' | 'detail'> & {
  extensions?: Record<string, unknown>;
};

const CODE_BY_STATUS: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.VALIDATION_ERROR,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHORIZED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
};

const GENERIC_SERVER_ERROR = 'An unexpected error occurred.';

/**
 * Single place where every exception becomes an HTTP response, so all errors
 * share one shape. Unexpected errors are logged with their stack and answered
 * with a generic 500 that leaks no internals.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const { status, code, detail, extensions } = this.toProblem(exception);

    if (status >= 500) {
      this.logger.error(
        { err: exception, path: request.originalUrl },
        'Unhandled exception',
      );
    }

    const body: ProblemDetails = {
      type: problemType(code),
      title: statusTitle(status),
      status,
      detail,
      instance: request.originalUrl,
      code,
      ...(typeof request.id === 'string' ? { requestId: request.id } : {}),
      ...extensions,
    };

    // RFC 6750: a missing or invalid bearer token tells the client how to authenticate.
    if (code === ErrorCode.UNAUTHORIZED) {
      response.setHeader('WWW-Authenticate', 'Bearer');
    }

    response.status(status).type(PROBLEM_CONTENT_TYPE).json(body);
  }

  private toProblem(exception: unknown): ProblemCore {
    if (exception instanceof AppError) {
      return {
        status: exception.status,
        code: exception.code,
        detail: exception.message,
        extensions: exception.extensions,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500) return this.internalError(status);

      return {
        status,
        code: CODE_BY_STATUS[status] ?? ErrorCode.REQUEST_ERROR,
        detail: this.httpExceptionDetail(exception),
      };
    }

    return this.internalError(HttpStatus.INTERNAL_SERVER_ERROR);
  }

  private internalError(status: number): ProblemCore {
    return {
      status,
      code: ErrorCode.INTERNAL_ERROR,
      detail: GENERIC_SERVER_ERROR,
    };
  }

  private httpExceptionDetail(exception: HttpException): string {
    const response = exception.getResponse();
    if (typeof response === 'string') return response;

    const message = (response as { message?: unknown }).message;
    if (Array.isArray(message)) return message.join('; ');
    if (typeof message === 'string') return message;
    return exception.message;
  }
}
