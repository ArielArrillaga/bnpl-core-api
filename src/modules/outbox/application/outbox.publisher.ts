import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull } from 'typeorm';
import { Clock } from '../../../common/clock/clock.js';
import { retryDelayMs } from '../../../common/retry/backoff.js';
import type { Env } from '../../../config/env.schema.js';
import { Metrics } from '../../metrics/metrics.js';
import { OutboxEventEntity } from '../infrastructure/outbox-event.entity.js';
import { EventPublisher } from './event-publisher.js';
import { toEnvelope } from './outbox.service.js';

/** Any constant: identifies "the outbox publisher" among advisory locks. */
const PUBLISHER_LOCK_KEY = 7_140_001;

export interface PublishResult {
  /** False when another replica holds the publisher lock. */
  ran: boolean;
  published: number;
  failed: boolean;
}

/**
 * Ships pending outbox rows to the broker, oldest first.
 *
 * One publisher at a time, across replicas: a transaction-scoped advisory
 * lock, released by the commit. SKIP LOCKED would let replicas publish in
 * parallel, but then two events of one purchase could overtake each other;
 * one ordered stream is worth more than the throughput here (ADR 0014).
 *
 * A failed batch is retried whole and in order, after a backoff that grows
 * while the broker stays down. Delivery is at-least-once: a crash between
 * the broker's ack and the commit publishes the batch again, so consumers
 * deduplicate on the event id.
 */
@Injectable()
export class OutboxPublisher
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(OutboxPublisher.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<PublishResult> | undefined;
  private consecutiveFailures = 0;
  private pausedUntil = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly publisher: EventPublisher,
    private readonly clock: Clock,
    private readonly metrics: Metrics,
    config: ConfigService<Env, true>,
  ) {
    this.enabled =
      config.get('OUTBOX_PUBLISHER_ENABLED', { infer: true }) &&
      config.get('KAFKA_BROKERS', { infer: true }).length > 0;
    this.intervalMs = config.get('OUTBOX_PUBLISH_INTERVAL_MS', { infer: true });
    this.batchSize = config.get('OUTBOX_BATCH_SIZE', { infer: true });
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) {
      this.logger.warn(
        'Outbox publisher disabled (no KAFKA_BROKERS): events stay pending',
      );
      return;
    }
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  /** One batch. Tests call it directly. */
  publishPending(): Promise<PublishResult> {
    return this.dataSource
      .transaction(async (manager) => {
        const [{ locked }] = await manager.query<{ locked: boolean }[]>(
          'SELECT pg_try_advisory_xact_lock($1) AS locked',
          [PUBLISHER_LOCK_KEY],
        );
        if (!locked) return { ran: false, published: 0, failed: false };

        const repo = manager.getRepository(OutboxEventEntity);
        const pending = await repo.find({
          where: { publishedAt: IsNull() },
          order: { id: 'ASC' },
          take: this.batchSize,
        });
        if (pending.length === 0)
          return { ran: true, published: 0, failed: false };
        const ids = pending.map((row) => row.id);

        try {
          await this.publisher.publish(
            pending.map((row) => ({
              topic: row.topic,
              key: row.aggregateId,
              envelope: toEnvelope(row),
            })),
          );
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          await manager.query(
            `UPDATE outbox_events SET attempts = attempts + 1, last_error = $2
            WHERE id = ANY($1)`,
            [ids, message.slice(0, 500)],
          );
          this.logger.warn(
            { err: error, events: ids.length },
            'Outbox publish failed; will retry',
          );
          this.metrics.outboxPublishFailures.inc();
          return { ran: true, published: 0, failed: true };
        }

        await manager.query(
          `UPDATE outbox_events SET published_at = $2, last_error = NULL
          WHERE id = ANY($1)`,
          [ids, this.clock.now()],
        );
        return { ran: true, published: ids.length, failed: false };
      })
      .then((result) => {
        // Counted once committed: a rolled-back pass published nothing for good.
        if (result.published > 0)
          this.metrics.outboxPublished.inc(result.published);
        return result;
      });
  }

  /** Publishes until nothing is pending (or a batch fails). */
  async drain(): Promise<number> {
    let total = 0;
    for (;;) {
      const result = await this.publishPending();
      total += result.published;
      if (!result.ran || result.failed || result.published < this.batchSize) {
        return total;
      }
    }
  }

  private async tick(): Promise<void> {
    if (this.running || Date.now() < this.pausedUntil) return;
    try {
      this.running = this.publishPending();
      const result = await this.running;
      if (result.failed) {
        this.consecutiveFailures++;
        this.pausedUntil =
          Date.now() +
          retryDelayMs(this.consecutiveFailures, {
            baseDelayMs: this.intervalMs,
            maxDelayMs: 60_000,
          });
      } else {
        this.consecutiveFailures = 0;
        if (result.published > 0) {
          this.logger.log({ published: result.published }, 'Events published');
        }
      }
    } catch (error) {
      this.logger.error({ err: error }, 'Outbox publisher pass failed');
    } finally {
      this.running = undefined;
    }
  }
}
