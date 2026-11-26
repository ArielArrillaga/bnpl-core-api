import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Request, Response } from 'express';
import {
  catchError,
  from,
  mergeMap,
  type Observable,
  of,
  throwError,
} from 'rxjs';
import { DataSource } from 'typeorm';
import { AppError } from '../errors/app-error.js';
import { ErrorCode } from '../errors/error-code.js';
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_KEY,
  IDEMPOTENT_REPLAYED_HEADER,
} from './idempotent.decorator.js';
import { IdempotencyService } from './idempotency.service.js';
import { requestFingerprint } from './request-fingerprint.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Seconds a client should wait before retrying a request still in progress. */
const RETRY_AFTER_SECONDS = '1';

/**
 * Wraps every @Idempotent() route, like an @Around advice: claims the key
 * before the handler runs, replays a stored response instead of running it,
 * and settles the key when the handler fails.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly idempotency: IdempotencyService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const enabled = this.reflector.getAllAndOverride<boolean | undefined>(
      IDEMPOTENT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!enabled) return next.handle();

    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const user = request.user;
    if (!user) {
      throw new Error('@Idempotent() requires an authenticated route');
    }

    const outcome = await this.claim(user.id, request, response);

    if (outcome.kind === 'replay-rejection') {
      response.setHeader(IDEMPOTENT_REPLAYED_HEADER, 'true');
      throw outcome.error;
    }
    if (outcome.kind === 'replay') {
      response.setHeader(IDEMPOTENT_REPLAYED_HEADER, 'true');
      response.status(outcome.status);
      return of(outcome.body);
    }

    const { claim } = outcome;
    request.idempotencyClaim = claim;
    return next.handle().pipe(
      mergeMap(async (body: unknown) => {
        // Handlers without a transaction of their own are completed here.
        // A handler may set another status (e.g. 202), so read it now.
        if (!claim.completed) {
          await claim.complete(
            this.dataSource.manager,
            body,
            response.statusCode,
          );
        }
        return body;
      }),
      catchError((error: unknown) =>
        from(this.idempotency.settleFailure(claim, error)).pipe(
          mergeMap(() => throwError(() => error)),
        ),
      ),
    );
  }

  private async claim(userId: string, request: Request, response: Response) {
    const key = readKey(request.header(IDEMPOTENCY_KEY_HEADER));
    // The route pattern (`/v1/purchases/:id/cancel`), not the concrete path:
    // the path itself is part of the fingerprint.
    const route = (request.route as { path?: unknown } | undefined)?.path;
    const scope = `${request.method} ${typeof route === 'string' ? route : request.path}`;

    try {
      return await this.idempotency.claim({
        userId,
        scope,
        key,
        requestHash: requestFingerprint(
          request.method,
          request.path,
          request.body,
        ),
        // Nest sets the route's status (201 for POST) before interceptors run.
        successStatus: response.statusCode,
      });
    } catch (error) {
      if (
        error instanceof AppError &&
        error.code === ErrorCode.REQUEST_IN_PROGRESS
      ) {
        response.setHeader('Retry-After', RETRY_AFTER_SECONDS);
      }
      throw error;
    }
  }
}

function readKey(header: string | undefined): string {
  const key = header?.trim();
  if (!key) {
    throw new AppError(
      ErrorCode.IDEMPOTENCY_KEY_MISSING,
      `The ${IDEMPOTENCY_KEY_HEADER} header is required for this operation.`,
    );
  }
  if (!UUID.test(key)) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      'Request validation failed.',
      {
        errors: [
          { field: IDEMPOTENCY_KEY_HEADER, messages: ['must be a UUID'] },
        ],
      },
    );
  }
  // UUIDs are case-insensitive: one key, one spelling.
  return key.toLowerCase();
}
