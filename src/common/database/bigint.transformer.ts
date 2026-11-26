import type { ValueTransformer } from 'typeorm';

/**
 * PostgreSQL `bigint` arrives from `pg` as a string because JavaScript numbers
 * are exact only up to 2^53 - 1 (about 90 trillion USD in cents). Amounts are
 * converted to `number` and checked, so anything outside the safe range fails
 * loudly instead of being silently rounded.
 */
export const bigintTransformer: ValueTransformer = {
  to: (value: number | null | undefined) => value,
  from: (value: string | null): number | null => {
    if (value === null) return null;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) {
      throw new RangeError(`bigint ${value} is outside the safe integer range`);
    }
    return parsed;
  },
};
