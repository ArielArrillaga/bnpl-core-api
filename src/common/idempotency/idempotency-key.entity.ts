import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { UserEntity } from '../../modules/users/infrastructure/user.entity.js';

export const IdempotencyStatus = {
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
} as const;
export type IdempotencyStatus =
  (typeof IdempotencyStatus)[keyof typeof IdempotencyStatus];

/**
 * One row per (caller, endpoint, Idempotency-Key). The unique constraint is
 * what makes two concurrent requests with the same key race safely: only one
 * INSERT wins.
 */
@Entity('idempotency_keys')
@Unique('uq_idempotency_keys_user_id_scope_key', ['userId', 'scope', 'key'])
@Check('ck_idempotency_keys_status', `"status" IN ('IN_PROGRESS', 'COMPLETED')`)
// IN_PROGRESS rows hold a lease; COMPLETED rows hold a response. Never both.
@Check(
  'ck_idempotency_keys_state',
  `("status" = 'IN_PROGRESS') = ("locked_until" IS NOT NULL)
   AND ("status" = 'COMPLETED') = ("response_status" IS NOT NULL)`,
)
@Check('ck_idempotency_keys_request_hash', `"request_hash" ~ '^[0-9a-f]{64}$'`)
export class IdempotencyKeyEntity {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'pk_idempotency_keys',
  })
  id: string = uuidv7();

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'fk_idempotency_keys_user',
  })
  user?: UserEntity;

  /** The route the key belongs to, e.g. `POST /v1/purchases`. */
  @Column({ type: 'varchar', length: 100 })
  scope: string;

  @Column({ type: 'varchar', length: 255 })
  key: string;

  /** SHA-256 of method + path + canonical body. */
  @Column({ name: 'request_hash', type: 'char', length: 64 })
  requestHash: string;

  @Column({ type: 'varchar', length: 16 })
  status: IdempotencyStatus;

  @Column({ name: 'response_status', type: 'integer', nullable: true })
  responseStatus: number | null;

  @Column({ name: 'response_body', type: 'jsonb', nullable: true })
  responseBody: object | null;

  /**
   * Fencing token: regenerated whenever a request (re)acquires the key. Every
   * write is conditioned on it, so a request whose lease was taken over can no
   * longer complete the key.
   */
  @Column({ name: 'lease_id', type: 'uuid' })
  leaseId: string;

  /** Until when the IN_PROGRESS owner is presumed alive. */
  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /** After this the key is forgotten and may be reused for a new request. */
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;
}
