import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Clock } from '../../../common/clock/clock.js';
import type { EventEnvelope } from '../../outbox/domain/domain-events.js';
import { ProcessedEventEntity } from '../infrastructure/processed-event.entity.js';

export const NOTIFICATIONS_CONSUMER = 'notifications';

/** What a customer would be told, per event type. Ids only: no personal data in logs. */
const MESSAGES: Record<string, string> = {
  PurchaseCreated: 'Your purchase was approved',
  PaymentSucceeded: 'We received your payment',
  PaymentFailed: 'Your payment could not be processed',
  CustomerBlocked: 'Your account is blocked for late payment',
  CustomerUnblocked: 'Your account is active again',
};

/**
 * An example consumer: would notify the customer (email, push); here it
 * logs. What it shows is the pattern every consumer needs: record the event
 * id and do the work in ONE transaction, so a redelivered event is skipped
 * and a crash halfway leaves neither.
 */
@Injectable()
export class NotificationsHandler {
  private readonly logger = new Logger(NotificationsHandler.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: Clock,
  ) {}

  /** @returns false if the event had been handled already */
  handle(event: EventEnvelope): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const inserted = await manager
        .createQueryBuilder()
        .insert()
        .into(ProcessedEventEntity)
        .values({
          consumer: NOTIFICATIONS_CONSUMER,
          eventId: event.eventId,
          eventType: event.type,
          processedAt: this.clock.now(),
        })
        .orIgnore()
        .returning('event_id')
        .execute();
      if ((inserted.raw as unknown[]).length === 0) {
        this.logger.debug(
          { eventId: event.eventId },
          'Duplicate delivery skipped',
        );
        return false;
      }

      const message = MESSAGES[event.type];
      if (message) {
        // The side effect goes here, in the same transaction (or through an
        // outbox of its own, if it is a call to another system).
        this.logger.log(
          {
            eventId: event.eventId,
            type: event.type,
            customerId: event.payload.customerId,
            correlationId: event.correlationId,
          },
          `Notification: ${message}`,
        );
      }
      return true;
    });
  }
}
