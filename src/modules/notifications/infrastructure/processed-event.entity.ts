import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * The events a consumer already handled. Kafka delivers at least once, so a
 * consumer will see some events twice; the primary key turns the second
 * delivery into a no-op. Keyed by consumer: two consumers each handle an
 * event once.
 */
@Entity('processed_events')
export class ProcessedEventEntity {
  @PrimaryColumn({
    type: 'varchar',
    length: 60,
    primaryKeyConstraintName: 'pk_processed_events',
  })
  consumer: string;

  @PrimaryColumn({
    name: 'event_id',
    type: 'uuid',
    primaryKeyConstraintName: 'pk_processed_events',
  })
  eventId: string;

  @Column({ name: 'event_type', type: 'varchar', length: 60 })
  eventType: string;

  @Column({ name: 'processed_at', type: 'timestamptz' })
  processedAt: Date;
}
