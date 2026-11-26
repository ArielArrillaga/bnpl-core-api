import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import type { Role } from '../../../common/auth/role.js';

export const UQ_USERS_EMAIL = 'uq_users_email';

@Entity('users')
@Unique(UQ_USERS_EMAIL, ['email'])
@Check('ck_users_role', `"role" IN ('CUSTOMER', 'MERCHANT', 'ADMIN')`)
export class UserEntity {
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'pk_users' })
  id: string = uuidv7();

  /** Stored trimmed and lower-cased (normalized by the DTOs). */
  @Column({ type: 'varchar', length: 254 })
  email: string;

  @Column({ name: 'password_hash', type: 'varchar', length: 255 })
  passwordHash: string;

  @Column({ type: 'varchar', length: 16 })
  role: Role;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
