import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { UserEntity } from '../../users/infrastructure/user.entity.js';
import type { MerchantStatus } from '../domain/merchant.js';

export const UQ_MERCHANTS_TAX_ID = 'uq_merchants_tax_id';

@Entity('merchants')
@Unique('uq_merchants_user_id', ['userId'])
@Unique(UQ_MERCHANTS_TAX_ID, ['taxId'])
@Index('ix_merchants_status_created_at', ['status', 'createdAt'])
@Check(
  'ck_merchants_status',
  `"status" IN ('PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED')`,
)
@Check(
  'ck_merchants_commission_bps_range',
  `"commission_bps" IS NULL OR "commission_bps" BETWEEN 0 AND 10000`,
)
// Commission is negotiated at approval: only a pending merchant may lack one.
@Check(
  'ck_merchants_commission_required',
  `"status" = 'PENDING_APPROVAL' OR ("commission_bps" IS NOT NULL AND "approved_at" IS NOT NULL)`,
)
export class MerchantEntity {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_merchants' })
  id: string = uuidv7();

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @ManyToOne(() => UserEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'fk_merchants_user',
  })
  user?: UserEntity;

  @Column({ name: 'legal_name', type: 'varchar', length: 200 })
  legalName: string;

  @Column({ name: 'tax_id', type: 'varchar', length: 32 })
  taxId: string;

  /** Merchant discount rate in basis points (350 = 3.50 %). Null until approved. */
  @Column({ name: 'commission_bps', type: 'integer', nullable: true })
  commissionBps: number | null;

  @Column({ type: 'varchar', length: 20, default: 'PENDING_APPROVAL' })
  status: MerchantStatus;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
