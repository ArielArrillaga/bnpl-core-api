import { STATUS_CODES } from 'node:http';
import type { ErrorCode } from './error-code.js';

/** RFC 9457 (obsoletes RFC 7807) problem details, plus our `code` and `requestId`. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  code: ErrorCode;
  requestId?: string;
  [extension: string]: unknown;
}

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** URN per error code: stable identifier, deliberately not pretending to be a resolvable URL. */
export function problemType(code: ErrorCode): string {
  return `urn:bnpl:problem:${code.toLowerCase().replaceAll('_', '-')}`;
}

export function statusTitle(status: number): string {
  return STATUS_CODES[status] ?? 'Error';
}
