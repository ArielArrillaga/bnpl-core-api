import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { type Kafka, Partitioners, type Producer } from 'kafkajs';
import {
  EventPublisher,
  type OutgoingMessage,
} from '../application/event-publisher.js';
import type { KafkaTopics } from './kafka.js';

/**
 * Publishes to Kafka (Redpanda locally).
 *  - One request in flight per broker: an internal retry cannot reorder
 *    messages of one partition.
 *  - Not kafkajs's idempotent producer: it wants unlimited retries, which
 *    would hang a publisher pass while the broker is down. Duplicates from
 *    retries are harmless anyway: delivery is at-least-once by design and
 *    consumers deduplicate on the event id (ADR 0014).
 *  - acks = all: a message counts as published once every in-sync replica
 *    has it, not just the leader.
 *  - Murmur2 partitioner (Java client compatible): same key, same partition,
 *    whichever language produced it.
 */
@Injectable()
export class KafkaEventPublisher
  extends EventPublisher
  implements OnApplicationShutdown
{
  private readonly logger = new Logger(KafkaEventPublisher.name);
  private producer: Producer | undefined;
  private connecting: Promise<Producer> | undefined;

  constructor(
    private readonly kafka: Kafka,
    private readonly topics: KafkaTopics,
  ) {
    super();
  }

  async publish(messages: OutgoingMessage[]): Promise<void> {
    if (messages.length === 0) return;
    const producer = await this.connected();

    const byTopic = new Map<string, OutgoingMessage[]>();
    for (const message of messages) {
      byTopic.set(message.topic, [
        ...(byTopic.get(message.topic) ?? []),
        message,
      ]);
    }
    await producer.sendBatch({
      acks: -1,
      topicMessages: [...byTopic].map(([topic, list]) => ({
        topic,
        messages: list.map(({ key, envelope }) => ({
          key,
          value: JSON.stringify(envelope),
          headers: {
            'event-id': envelope.eventId,
            'event-type': envelope.type,
            'content-type': 'application/json',
            ...(envelope.correlationId
              ? { 'correlation-id': envelope.correlationId }
              : {}),
          },
        })),
      })),
    });
  }

  /** After the outbox publisher's last pass (it stops in beforeApplicationShutdown). */
  async onApplicationShutdown(): Promise<void> {
    await this.producer?.disconnect();
  }

  private connected(): Promise<Producer> {
    if (this.producer) return Promise.resolve(this.producer);
    this.connecting ??= this.connect().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private async connect(): Promise<Producer> {
    await this.topics.ensure();
    const producer = this.kafka.producer({
      maxInFlightRequests: 1,
      allowAutoTopicCreation: false,
      createPartitioner: Partitioners.DefaultPartitioner,
    });
    await producer.connect();
    this.producer = producer;
    this.logger.log('Kafka producer connected');
    return producer;
  }
}
