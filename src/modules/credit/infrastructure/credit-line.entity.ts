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
  VersionColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { bigintTransformer } from '../../../common/database/bigint.transformer.js';
import { CustomerEntity } from '../../customers/infrastructure/customer.entity.js';

/**
 * The database defends the invariants itself (CHECKs), so a bug or a manual
 * UPDATE can never leave available credit negative or above the limit.
 */
@Entity('credit_lines')
@Unique('uq_credit_lines_customer_id', ['customerId'])
@Check('ck_credit_lines_limit_non_negative', '"limit_cents" >= 0')
@Check('ck_credit_lines_available_non_negative', '"available_cents" >= 0')
@Check(
  'ck_credit_lines_available_le_limit',
  '"available_cents" <= "limit_cents"',
)
export class CreditLineEntity {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_credit_lines' })
  id: string = uuidv7();

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  @ManyToOne(() => CustomerEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'customer_id',
    foreignKeyConstraintName: 'fk_credit_lines_customer',
  })
  customer?: CustomerEntity;

  @Column({
    name: 'limit_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  limitCents: number;

  @Column({
    name: 'available_cents',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  availableCents: number;

  @Column({ type: 'char', length: 3, default: 'USD' })
  currency: string;

  /** Optimistic locking as a second line of defence behind SELECT ... FOR UPDATE. */
  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
