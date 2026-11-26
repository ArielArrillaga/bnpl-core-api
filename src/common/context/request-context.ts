import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import {
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '../logging/logging.module.js';

interface RequestContext {
  correlationId: string;
}

/**
 * Per-request context that follows the async call chain (Spring: the MDC, or
 * a request-scoped bean, without a ThreadLocal to leak). It carries the
 * correlation id into code that never sees the request: the outbox, jobs
 * called from an endpoint, calls to the processor.
 */
const storage = new AsyncLocalStorage<RequestContext>();

export function currentCorrelationId(): string | null {
  return storage.getStore()?.correlationId ?? null;
}

/** Runs `fn` under a correlation id, e.g. one per job run. */
export function withCorrelationId<T>(correlationId: string, fn: () => T): T {
  return storage.run({ correlationId }, fn);
}

/**
 * Express middleware: the same id the logger uses. Whichever of the two runs
 * first decides it; the other reuses it (pino-http keeps it in `req.id`).
 */
export function requestContextMiddleware(
  req: Request & { id?: unknown },
  res: Response,
  next: NextFunction,
): void {
  const correlationId =
    typeof req.id === 'string'
      ? req.id
      : resolveRequestId(req.headers['x-request-id']);
  req.headers['x-request-id'] = correlationId;
  res.setHeader(REQUEST_ID_HEADER, correlationId);
  storage.run({ correlationId }, () => next());
}
