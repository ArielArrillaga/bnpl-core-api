import { createHash, randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, IsNull } from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import type { Env } from '../../../config/env.schema.js';
import { RefreshTokenEntity } from '../infrastructure/refresh-token.entity.js';

const TOKEN_BYTES = 32;
const DAY_MS = 86_400_000;

export interface IssuedRefreshToken {
  token: string;
  expiresAt: Date;
}

type RotationOutcome =
  | { kind: 'rotated'; userId: string; next: IssuedRefreshToken }
  | { kind: 'invalid' }
  | { kind: 'reused'; familyId: string };

/** High-entropy random tokens need a fast hash, not a password hash. */
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Opaque, single-use refresh tokens with rotation and reuse detection
 * (OAuth 2.0 Security BCP): presenting a token that was already spent means it
 * leaked, so the whole family is revoked and the user must sign in again.
 */
@Injectable()
export class RefreshTokensService {
  private readonly logger = new Logger(RefreshTokensService.name);
  private readonly ttlMs: number;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.ttlMs = config.get('REFRESH_TOKEN_TTL_DAYS', { infer: true }) * DAY_MS;
  }

  /** Starts a new family (a sign-in). */
  issue(userId: string): Promise<IssuedRefreshToken> {
    return this.insert(this.dataSource.manager, userId, uuidv7()).then(
      ({ issued }) => issued,
    );
  }

  async rotate(
    token: string,
  ): Promise<{ userId: string; next: IssuedRefreshToken }> {
    // The transaction returns an outcome instead of throwing: a throw would
    // roll back the family revocation that reuse detection just wrote.
    const outcome = await this.dataSource.transaction((manager) =>
      this.rotateInTransaction(manager, token),
    );

    if (outcome.kind === 'reused') {
      this.logger.warn(
        { familyId: outcome.familyId },
        'Refresh token reuse detected; token family revoked',
      );
    }
    if (outcome.kind !== 'rotated') {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'The refresh token is invalid, expired or revoked.',
      );
    }
    return { userId: outcome.userId, next: outcome.next };
  }

  /** Sign-out: revokes the token's whole family. Silent for unknown tokens. */
  async revokeFamilyOf(token: string): Promise<void> {
    const current = await this.dataSource.manager.findOneBy(
      RefreshTokenEntity,
      {
        tokenHash: hashRefreshToken(token),
      },
    );
    if (current) {
      await this.revokeFamily(this.dataSource.manager, current.familyId);
    }
  }

  private async rotateInTransaction(
    manager: EntityManager,
    token: string,
  ): Promise<RotationOutcome> {
    const now = this.clock.now();

    // FOR UPDATE: two concurrent refreshes with the same token are serialized;
    // the second one sees it spent and is treated as reuse.
    const current = await manager
      .getRepository(RefreshTokenEntity)
      .createQueryBuilder('token')
      .setLock('pessimistic_write')
      .where('token.tokenHash = :hash', { hash: hashRefreshToken(token) })
      .getOne();

    if (!current) return { kind: 'invalid' };

    if (current.revokedAt) {
      await this.revokeFamily(manager, current.familyId);
      return { kind: 'reused', familyId: current.familyId };
    }

    if (current.expiresAt.getTime() <= now.getTime())
      return { kind: 'invalid' };

    const { issued, entity } = await this.insert(
      manager,
      current.userId,
      current.familyId,
    );
    await manager.update(
      RefreshTokenEntity,
      { id: current.id },
      { revokedAt: now, replacedById: entity.id },
    );

    return { kind: 'rotated', userId: current.userId, next: issued };
  }

  private async insert(
    manager: EntityManager,
    userId: string,
    familyId: string,
  ) {
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    const expiresAt = new Date(this.clock.now().getTime() + this.ttlMs);
    const repo = manager.getRepository(RefreshTokenEntity);
    const entity = await repo.save(
      repo.create({
        userId,
        familyId,
        tokenHash: hashRefreshToken(token),
        expiresAt,
        revokedAt: null,
        replacedById: null,
      }),
    );
    return { issued: { token, expiresAt }, entity };
  }

  private async revokeFamily(manager: EntityManager, familyId: string) {
    await manager.update(
      RefreshTokenEntity,
      { familyId, revokedAt: IsNull() },
      { revokedAt: this.clock.now() },
    );
  }
}
