import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { withCorrelationId } from '../../../common/context/request-context.js';
import type { Env } from '../../../config/env.schema.js';
import { ReconciliationService } from './reconciliation.service.js';

/**
 * Reconciles yesterday once it is over. Checks at boot and every interval
 * (hourly) whether yesterday has a completed run, and starts one if not:
 * no fixed time of day to miss, and a failed run is simply retried later.
 */
@Injectable()
export class ReconciliationScheduler
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(ReconciliationScheduler.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    private readonly reconciliation: ReconciliationService,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('RECONCILIATION_JOB_ENABLED', { infer: true });
    this.intervalMs = config.get('RECONCILIATION_JOB_INTERVAL_MS', {
      infer: true,
    });
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = withCorrelationId(
      `reconciliation-${randomUUID()}`,
      async () => {
        const date = this.reconciliation.yesterday();
        if (await this.reconciliation.hasCompletedRun(date)) return;
        await this.reconciliation.run(date);
      },
    );
    try {
      await this.running;
    } catch (error) {
      // Typically RECONCILIATION_IN_PROGRESS: another replica is on it.
      this.logger.warn({ err: error }, 'Scheduled reconciliation skipped');
    } finally {
      this.running = undefined;
    }
  }
}
