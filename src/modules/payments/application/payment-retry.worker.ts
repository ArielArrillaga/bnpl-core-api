import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.schema.js';
import { PaymentsService } from './payments.service.js';

/**
 * Polls for payments due for another attempt (Spring: a @Scheduled bean).
 * Safe to run on every replica: claims use FOR UPDATE SKIP LOCKED, so no
 * payment is attempted by two workers at once. Disabled in tests, which call
 * {@link runOnce} with a fixed clock instead.
 */
@Injectable()
export class PaymentRetryWorker
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(PaymentRetryWorker.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<number> | undefined;

  constructor(
    private readonly payments: PaymentsService,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('PAYMENT_WORKER_ENABLED', { infer: true });
    this.intervalMs = config.get('PAYMENT_WORKER_INTERVAL_MS', { infer: true });
    this.batchSize = config.get('PAYMENT_WORKER_BATCH_SIZE', { infer: true });
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  /** One pass over the due payments; returns how many were attempted. */
  runOnce(): Promise<number> {
    return this.payments.processDue(this.batchSize);
  }

  private async tick(): Promise<void> {
    if (this.running) return; // the previous pass is still going
    this.running = this.runOnce();
    try {
      const processed = await this.running;
      if (processed > 0) this.logger.log({ processed }, 'Payments attempted');
    } catch (error) {
      this.logger.error({ err: error }, 'Payment worker pass failed');
    } finally {
      this.running = undefined;
    }
  }
}
