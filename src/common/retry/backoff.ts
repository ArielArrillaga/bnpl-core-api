export interface BackoffPolicy {
  baseDelayMs: number;
  maxDelayMs: number;
}

/**
 * Exponential backoff with "equal jitter": the n-th retry waits between half
 * and all of min(max, base × 2^(n-1)). The exponential part spaces retries
 * out while the processor recovers; the jitter keeps many payments that
 * failed together from retrying in lockstep and knocking it over again.
 *
 * @param attempt the attempt that just failed (1 = the first try)
 * @param random  a number in [0, 1); injectable for tests
 */
export function retryDelayMs(
  attempt: number,
  policy: BackoffPolicy,
  random: () => number = Math.random,
): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error(`attempt must be a positive integer, got ${attempt}`);
  }
  // Cap the exponent too: 2^attempt overflows long before it matters.
  const exponential = policy.baseDelayMs * 2 ** Math.min(attempt - 1, 30);
  const ceiling = Math.min(policy.maxDelayMs, exponential);
  const half = ceiling / 2;
  return Math.round(half + random() * half);
}
