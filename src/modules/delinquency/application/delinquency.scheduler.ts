import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.schema.js';
import { DelinquencyService } from './delinquency.service.js';

/**
 * Runs the delinquency job at boot and then every interval (hourly by
 * default). The job is idempotent, so running it often is harmless and it
 * catches up after downtime; the first run after midnight in the business
 * time zone is the one that finds the new overdue installments.
 */
@Injectable()
export class DelinquencyScheduler
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(DelinquencyScheduler.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    private readonly delinquency: DelinquencyService,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('DELINQUENCY_JOB_ENABLED', { infer: true });
    this.intervalMs = config.get('DELINQUENCY_JOB_INTERVAL_MS', {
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
    this.running = this.delinquency.run();
    try {
      await this.running;
    } catch (error) {
      this.logger.error({ err: error }, 'Delinquency run failed');
    } finally {
      this.running = undefined;
    }
  }
}
