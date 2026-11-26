import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { UserEntity } from '../../users/infrastructure/user.entity.js';
import type { CustomerStatus } from '../domain/customer-status.js';

export const UQ_CUSTOMERS_DOCUMENT_NUMBER = 'uq_customers_document_number';

@Entity('customers')
@Unique('uq_customers_user_id', ['userId'])
@Unique(UQ_CUSTOMERS_DOCUMENT_NUMBER, ['documentNumber'])
@Check('ck_customers_status', `"status" IN ('ACTIVE', 'BLOCKED', 'CLOSED')`)
// A blocked customer always records when it was blocked, and only then.
@Check(
  'ck_customers_blocked_at',
  `("status" = 'BLOCKED') = ("blocked_at" IS NOT NULL)`,
)
export class CustomerEntity {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_customers' })
  id: string = uuidv7();

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @ManyToOne(() => UserEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'fk_customers_user',
  })
  user?: UserEntity;

  @Column({ name: 'full_name', type: 'varchar', length: 200 })
  fullName: string;

  @Column({ name: 'document_number', type: 'varchar', length: 32 })
  documentNumber: string;

  @Column({ type: 'varchar', length: 16, default: 'ACTIVE' })
  status: CustomerStatus;

  @Column({
    name: 'blocked_reason',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  blockedReason: string | null;

  @Column({ name: 'blocked_at', type: 'timestamptz', nullable: true })
  blockedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
