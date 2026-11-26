import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OutboxModule } from '../outbox/outbox.module.js';
import { NotificationsHandler } from './application/notifications.handler.js';
import { NotificationsConsumer } from './infrastructure/notifications.consumer.js';
import { ProcessedEventEntity } from './infrastructure/processed-event.entity.js';

@Module({
  imports: [TypeOrmModule.forFeature([ProcessedEventEntity]), OutboxModule],
  providers: [NotificationsHandler, NotificationsConsumer],
  exports: [NotificationsHandler],
})
export class NotificationsModule {}
