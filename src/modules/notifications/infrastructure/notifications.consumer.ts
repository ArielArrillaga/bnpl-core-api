import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Consumer, Kafka } from 'kafkajs';
import type { Env } from '../../../config/env.schema.js';
import {
  type EventEnvelope,
  TOPICS,
} from '../../outbox/domain/domain-events.js';
import { KafkaTopics } from '../../outbox/infrastructure/kafka.js';
import { KAFKA_CLIENT } from '../../outbox/outbox.module.js';
import {
  NOTIFICATIONS_CONSUMER,
  NotificationsHandler,
} from '../application/notifications.handler.js';

/**
 * Feeds Kafka messages to the handler (Spring: a @KafkaListener). The offset
 * is committed after the handler returns, so a crash re-delivers the
 * message, and the handler's dedup makes that harmless.
 */
@Injectable()
export class NotificationsConsumer
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(NotificationsConsumer.name);
  private readonly enabled: boolean;
  private consumer: Consumer | undefined;

  constructor(
    @Inject(KAFKA_CLIENT) private readonly kafka: Kafka | null,
    @Inject(KafkaTopics) private readonly topics: KafkaTopics | null,
    private readonly handler: NotificationsHandler,
    config: ConfigService<Env, true>,
  ) {
    this.enabled =
      kafka !== null && config.get('KAFKA_CONSUMER_ENABLED', { infer: true });
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    // Don't hold up the boot on the broker: kafkajs reconnects by itself.
    this.start().catch((error: unknown) =>
      this.logger.error(
        { err: error },
        'Notifications consumer failed to start',
      ),
    );
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.consumer?.disconnect();
  }

  private async start(): Promise<void> {
    await this.topics!.ensure();
    const consumer = this.kafka!.consumer({
      groupId: `bnpl-${NOTIFICATIONS_CONSUMER}`,
    });
    this.consumer = consumer;
    await consumer.connect();
    await consumer.subscribe({ topics: [...TOPICS], fromBeginning: true });
    await consumer.run({
      eachMessage: async ({ topic, partition, message }) => {
        const event = parse(message.value);
        if (!event) {
          // A poison message must not stall the partition: log and move on
          // (a real system would park it in a dead-letter topic).
          this.logger.error(
            { topic, partition, offset: message.offset },
            'Unreadable message skipped',
          );
          return;
        }
        // Throwing here makes kafkajs retry the message: nothing is lost.
        await this.handler.handle(event);
      },
    });
    this.logger.log({ topics: TOPICS }, 'Notifications consumer running');
  }
}

function parse(value: Buffer | null): EventEnvelope | null {
  if (!value) return null;
  try {
    const event = JSON.parse(value.toString('utf8')) as Partial<EventEnvelope>;
    return typeof event.eventId === 'string' && typeof event.type === 'string'
      ? (event as EventEnvelope)
      : null;
  } catch {
    return null;
  }
}
