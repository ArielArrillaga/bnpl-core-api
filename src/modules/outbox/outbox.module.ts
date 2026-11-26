import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Kafka } from 'kafkajs';
import type { Env } from '../../config/env.schema.js';
import {
  EventPublisher,
  InMemoryEventPublisher,
} from './application/event-publisher.js';
import { OutboxPublisher } from './application/outbox.publisher.js';
import { OutboxService } from './application/outbox.service.js';
import { TOPICS } from './domain/domain-events.js';
import { createKafka, KafkaTopics } from './infrastructure/kafka.js';
import { KafkaEventPublisher } from './infrastructure/kafka-event-publisher.js';
import { OutboxEventEntity } from './infrastructure/outbox-event.entity.js';

/** The kafkajs client, or null when KAFKA_BROKERS is empty (events then stay in the outbox). */
export const KAFKA_CLIENT = Symbol('KAFKA_CLIENT');

@Module({
  imports: [TypeOrmModule.forFeature([OutboxEventEntity])],
  providers: [
    {
      provide: KAFKA_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): Kafka | null => {
        const brokers = config.get('KAFKA_BROKERS', { infer: true });
        return brokers.length > 0
          ? createKafka(config.get('KAFKA_CLIENT_ID', { infer: true }), brokers)
          : null;
      },
    },
    {
      provide: KafkaTopics,
      inject: [KAFKA_CLIENT],
      useFactory: (kafka: Kafka | null) =>
        kafka ? new KafkaTopics(kafka, TOPICS) : null,
    },
    {
      provide: EventPublisher,
      inject: [KAFKA_CLIENT, KafkaTopics],
      useFactory: (
        kafka: Kafka | null,
        topics: KafkaTopics | null,
      ): EventPublisher =>
        kafka && topics
          ? new KafkaEventPublisher(kafka, topics)
          : new InMemoryEventPublisher(),
    },
    OutboxService,
    OutboxPublisher,
  ],
  exports: [
    OutboxService,
    OutboxPublisher,
    EventPublisher,
    KAFKA_CLIENT,
    KafkaTopics,
  ],
})
export class OutboxModule {}
