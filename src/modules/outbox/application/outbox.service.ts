import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, IsNull } from 'typeorm';
import { Clock } from '../../../common/clock/clock.js';
import { currentCorrelationId } from '../../../common/context/request-context.js';
import {
  type DomainEvent,
  type EventEnvelope,
  type DomainEventType,
  topicFor,
} from '../domain/domain-events.js';
import { OutboxEventEntity } from '../infrastructure/outbox-event.entity.js';

/**
 * The transactional outbox. Saving a purchase and publishing "purchase
 * created" to Kafka cannot be one atomic step (the dual-write problem), so
 * the event is a row written in the SAME transaction as the purchase:
 * both commit, or neither does. The publisher ships it to Kafka afterwards.
 */
@Injectable()
export class OutboxService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: Clock,
  ) {}

  /** Must be called with the business transaction's manager (Spring: propagation MANDATORY). */
  async add(manager: EntityManager, event: DomainEvent): Promise<string> {
    const repo = manager.getRepository(OutboxEventEntity);
    const row = repo.create({
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      eventType: event.type,
      topic: topicFor(event),
      payload: event.payload,
      correlationId: currentCorrelationId(),
      occurredAt: this.clock.now(),
      publishedAt: null,
      attempts: 0,
      lastError: null,
    });
    await repo.insert(row);
    return row.id;
  }

  async pendingCount(): Promise<number> {
    return this.dataSource
      .getRepository(OutboxEventEntity)
      .countBy({ publishedAt: IsNull() });
  }
}

export function toEnvelope(row: OutboxEventEntity): EventEnvelope {
  return {
    eventId: row.id,
    type: row.eventType as DomainEventType,
    aggregateType: row.aggregateType,
    aggregateId: row.aggregateId,
    occurredAt: row.occurredAt.toISOString(),
    correlationId: row.correlationId,
    payload: row.payload as Record<string, unknown>,
  };
}
