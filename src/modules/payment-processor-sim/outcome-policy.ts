import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';

/**
 * What happens to one call to the simulated processor. Decided per call,
 * retries included: a processor that timed out once can time out again.
 */
export const ProcessorOutcome = {
  APPROVE: 'APPROVE',
  /** Definitive: insufficient funds, card declined. */
  DECLINE: 'DECLINE',
  /** Transient (503): the call never reached the processor. */
  UNAVAILABLE: 'UNAVAILABLE',
  /**
   * Ambiguous: the charge goes through (or, on a retry, was already there),
   * but the response is lost.
   */
  TIMEOUT_AFTER_CHARGE: 'TIMEOUT_AFTER_CHARGE',
} as const;
export type ProcessorOutcome =
  (typeof ProcessorOutcome)[keyof typeof ProcessorOutcome];

/** Decides the fate of each call. Tests replace it with a script. */
export abstract class OutcomePolicy {
  abstract decide(reference: string): ProcessorOutcome;
}

/** Random outcomes with the probabilities configured in the environment. */
@Injectable()
export class RandomOutcomePolicy extends OutcomePolicy {
  private readonly declineRate: number;
  private readonly failureRate: number;
  private readonly timeoutRate: number;

  constructor(config: ConfigService<Env, true>) {
    super();
    this.declineRate = config.get('PROCESSOR_DECLINE_RATE', { infer: true });
    this.failureRate = config.get('PROCESSOR_FAILURE_RATE', { infer: true });
    this.timeoutRate = config.get('PROCESSOR_AMBIGUOUS_TIMEOUT_RATE', {
      infer: true,
    });
    if (this.declineRate + this.failureRate + this.timeoutRate > 1) {
      throw new Error('PROCESSOR_*_RATE values must add up to at most 1');
    }
  }

  decide(): ProcessorOutcome {
    const roll = Math.random();
    if (roll < this.declineRate) return ProcessorOutcome.DECLINE;
    if (roll < this.declineRate + this.failureRate) {
      return ProcessorOutcome.UNAVAILABLE;
    }
    if (roll < this.declineRate + this.failureRate + this.timeoutRate) {
      return ProcessorOutcome.TIMEOUT_AFTER_CHARGE;
    }
    return ProcessorOutcome.APPROVE;
  }
}

/** For tests: plays queued outcomes in order, then approves. */
export class ScriptedOutcomePolicy extends OutcomePolicy {
  private readonly pending: ProcessorOutcome[] = [];

  queue(...outcomes: ProcessorOutcome[]): this {
    this.pending.push(...outcomes);
    return this;
  }

  reset(): void {
    this.pending.length = 0;
  }

  decide(): ProcessorOutcome {
    return this.pending.shift() ?? ProcessorOutcome.APPROVE;
  }
}
