import { Check, Column, Entity, Index, PrimaryColumn } from 'typeorm';
import { v7 as uuidv7 } from 'uuid';

/**
 * Events waiting to be published, written in the same transaction as the
 * change they describe. UUID v7 ids grow with time, so `ORDER BY id` is the
 * order in which the changes were committed... closely enough: see ADR 0014.
 */
@Entity('outbox_events')
// The publisher only ever looks at what is pending: keep that index tiny.
@Index('ix_outbox_events_pending', ['id'], {
  where: '"published_at" IS NULL',
})
@Check('ck_outbox_events_attempts', '"attempts" >= 0')
export class OutboxEventEntity {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_outbox_events' })
  id: string = uuidv7();

  @Column({ name: 'aggregate_type', type: 'varchar', length: 40 })
  aggregateType: string;

  @Column({ name: 'aggregate_id', type: 'uuid' })
  aggregateId: string;

  @Column({ name: 'event_type', type: 'varchar', length: 60 })
  eventType: string;

  @Column({ type: 'varchar', length: 100 })
  topic: string;

  @Column({ type: 'jsonb' })
  payload: object;

  @Column({
    name: 'correlation_id',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  correlationId: string | null;

  /** When the change happened, from the injected Clock (tests control it). */
  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt: Date;

  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt: Date | null;

  /** Failed publish attempts: a growing number means the broker is unreachable. */
  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ name: 'last_error', type: 'varchar', length: 500, nullable: true })
  lastError: string | null;
}
