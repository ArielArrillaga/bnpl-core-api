import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, LessThanOrEqual, Repository } from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import type { Env } from '../../config/env.schema.js';
import { Clock } from '../clock/clock.js';
import { AppError } from '../errors/app-error.js';
import { ErrorCode } from '../errors/error-code.js';
import {
  IdempotencyKeyEntity,
  IdempotencyStatus,
} from './idempotency-key.entity.js';

export interface IdempotentRequest {
  userId: string;
  /** e.g. `POST /v1/purchases` */
  scope: string;
  key: string;
  requestHash: string;
  /** Status the route answers with on success (201 for a create). */
  successStatus: number;
}

/** A stored business rejection, replayed as the same problem response. */
interface StoredRejection {
  code: ErrorCode;
  detail: string;
  extensions: Record<string, unknown>;
}

export type ClaimOutcome =
  | { kind: 'acquired'; claim: IdempotencyClaim }
  | { kind: 'replay'; status: number; body: unknown }
  | { kind: 'replay-rejection'; error: AppError };

/**
 * Ownership of an Idempotency-Key for the duration of one request. The handler
 * completes it inside its own business transaction, so the stored response
 * commits, or rolls back, together with the effects it describes.
 */
export class IdempotencyClaim {
  private done = false;

  constructor(
    private readonly store: IdempotencyService,
    readonly id: string,
    readonly leaseId: string,
    readonly successStatus: number,
    /** The Idempotency-Key, normalized (lower case). */
    readonly key: string,
  ) {}

  get completed(): boolean {
    return this.done;
  }

  /**
   * Stores `body` as the response for this key, as part of `manager`'s
   * transaction. `status` defaults to the route's success status.
   */
  async complete(
    manager: EntityManager,
    body: unknown,
    status: number = this.successStatus,
  ): Promise<void> {
    await this.store.complete(manager, this, body, status);
    this.done = true;
  }
}

/** Business rejections worth replaying: deterministic outcomes of running the request. */
const NOT_STORED: ReadonlySet<ErrorCode> = new Set([
  // The request never ran: a corrected body may reuse the key.
  ErrorCode.VALIDATION_ERROR,
  // Raised by this mechanism itself, not by the business operation.
  ErrorCode.REQUEST_IN_PROGRESS,
  ErrorCode.IDEMPOTENCY_KEY_REUSED,
]);

const MAX_CLAIM_ATTEMPTS = 3;

@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);
  private readonly ttlMs: number;
  private readonly leaseMs: number;

  constructor(
    @InjectRepository(IdempotencyKeyEntity)
    private readonly keys: Repository<IdempotencyKeyEntity>,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.ttlMs =
      config.get('IDEMPOTENCY_TTL_HOURS', { infer: true }) * 3_600_000;
    this.leaseMs =
      config.get('IDEMPOTENCY_LEASE_SECONDS', { infer: true }) * 1000;
  }

  /**
   * Decides what a request carrying an Idempotency-Key gets to do:
   *  - first time: INSERT ... ON CONFLICT DO NOTHING wins the key (IN_PROGRESS)
   *  - same request, already answered: replay the stored response
   *  - same key, different request: 422 IDEMPOTENCY_KEY_REUSED
   *  - same request still running: 409 REQUEST_IN_PROGRESS
   *  - IN_PROGRESS past its lease: the owner died before committing (its
   *    completion is part of the business transaction), so take the key over
   *  - expired: forgotten, the key starts afresh
   */
  async claim(request: IdempotentRequest): Promise<ClaimOutcome> {
    for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
      const now = this.clock.now();
      const acquired = await this.tryInsert(request, now);
      if (acquired) return acquired;

      const existing = await this.keys.findOneBy({
        userId: request.userId,
        scope: request.scope,
        key: request.key,
      });
      // Released by its owner between our INSERT and SELECT: try again.
      if (!existing) continue;

      if (existing.expiresAt <= now) {
        const renewed = await this.takeOver(existing, request, now, true);
        if (renewed) return renewed;
        continue;
      }

      if (existing.requestHash !== request.requestHash) {
        throw new AppError(
          ErrorCode.IDEMPOTENCY_KEY_REUSED,
          'This Idempotency-Key was already used with a different request.',
        );
      }

      if (existing.status === IdempotencyStatus.COMPLETED) {
        return this.toReplay(existing);
      }

      if (existing.lockedUntil && existing.lockedUntil > now) {
        throw new AppError(
          ErrorCode.REQUEST_IN_PROGRESS,
          'A request with this Idempotency-Key is still being processed. Retry later.',
        );
      }

      const taken = await this.takeOver(existing, request, now, false);
      if (taken) return taken;
    }
    throw new AppError(
      ErrorCode.REQUEST_IN_PROGRESS,
      'A request with this Idempotency-Key is still being processed. Retry later.',
    );
  }

  /**
   * Marks the key COMPLETED with its response, inside the caller's transaction.
   * Conditioned on the lease: if another request took the key over meanwhile,
   * nothing matches and the whole business transaction is rolled back.
   */
  async complete(
    manager: EntityManager,
    claim: IdempotencyClaim,
    body: unknown,
    status: number = claim.successStatus,
  ): Promise<void> {
    const result = await manager.getRepository(IdempotencyKeyEntity).update(
      {
        id: claim.id,
        leaseId: claim.leaseId,
        status: IdempotencyStatus.IN_PROGRESS,
      },
      {
        status: IdempotencyStatus.COMPLETED,
        responseStatus: status,
        // Plain JSON, exactly what the client receives (class instances, Dates).
        responseBody: JSON.parse(JSON.stringify(body ?? null)) as object | null,
        lockedUntil: null,
      },
    );
    if (result.affected !== 1) {
      throw new AppError(
        ErrorCode.REQUEST_IN_PROGRESS,
        'This request lost ownership of its Idempotency-Key. Retry later.',
      );
    }
  }

  /**
   * The handler failed. A business rejection (4xx) is stored and replayed, so
   * a retry gets the same answer; anything else (validation, 5xx, crashes)
   * releases the key so the client can retry for real. Both are conditioned on
   * the lease and on IN_PROGRESS: a key the business transaction already
   * completed is never touched.
   */
  async settleFailure(claim: IdempotencyClaim, error: unknown): Promise<void> {
    const owned = {
      id: claim.id,
      leaseId: claim.leaseId,
      status: IdempotencyStatus.IN_PROGRESS,
    };
    try {
      if (
        error instanceof AppError &&
        error.status < 500 &&
        !NOT_STORED.has(error.code)
      ) {
        const rejection: StoredRejection = {
          code: error.code,
          detail: error.message,
          extensions: error.extensions,
        };
        await this.keys.update(owned, {
          status: IdempotencyStatus.COMPLETED,
          responseStatus: error.status,
          responseBody: rejection,
          lockedUntil: null,
        });
      } else {
        await this.keys.delete(owned);
      }
    } catch (settleError) {
      // The lease expires on its own; the original error is what matters.
      this.logger.warn(
        { err: settleError, idempotencyKeyId: claim.id },
        'Could not settle a failed idempotent request',
      );
    }
  }

  private async tryInsert(
    request: IdempotentRequest,
    now: Date,
  ): Promise<ClaimOutcome | null> {
    const id = uuidv7();
    const leaseId = uuidv7();
    const result = await this.keys
      .createQueryBuilder()
      .insert()
      .values({
        id,
        userId: request.userId,
        scope: request.scope,
        key: request.key,
        requestHash: request.requestHash,
        status: IdempotencyStatus.IN_PROGRESS,
        responseStatus: null,
        responseBody: null,
        leaseId,
        lockedUntil: this.leaseEnd(now),
        expiresAt: new Date(now.getTime() + this.ttlMs),
      })
      .orIgnore()
      .returning(['id'])
      .execute();
    return (result.raw as unknown[]).length === 1
      ? this.acquired(id, leaseId, request)
      : null;
  }

  /** Conditional UPDATE on the old lease: of several requests taking over, one wins. */
  private async takeOver(
    existing: IdempotencyKeyEntity,
    request: IdempotentRequest,
    now: Date,
    expired: boolean,
  ): Promise<ClaimOutcome | null> {
    const leaseId = uuidv7();
    const result = await this.keys.update(
      expired
        ? {
            id: existing.id,
            leaseId: existing.leaseId,
            expiresAt: LessThanOrEqual(now),
          }
        : {
            id: existing.id,
            leaseId: existing.leaseId,
            status: IdempotencyStatus.IN_PROGRESS,
            lockedUntil: LessThanOrEqual(now),
          },
      {
        leaseId,
        status: IdempotencyStatus.IN_PROGRESS,
        lockedUntil: this.leaseEnd(now),
        ...(expired
          ? {
              requestHash: request.requestHash,
              responseStatus: null,
              responseBody: null,
              expiresAt: new Date(now.getTime() + this.ttlMs),
            }
          : {}),
      },
    );
    return result.affected === 1
      ? this.acquired(existing.id, leaseId, request)
      : null;
  }

  private acquired(
    id: string,
    leaseId: string,
    request: IdempotentRequest,
  ): ClaimOutcome {
    return {
      kind: 'acquired',
      claim: new IdempotencyClaim(
        this,
        id,
        leaseId,
        request.successStatus,
        request.key,
      ),
    };
  }

  private toReplay(row: IdempotencyKeyEntity): ClaimOutcome {
    const status = row.responseStatus ?? 200;
    if (status >= 400) {
      const rejection = row.responseBody as StoredRejection;
      return {
        kind: 'replay-rejection',
        error: new AppError(
          rejection.code,
          rejection.detail,
          rejection.extensions,
        ),
      };
    }
    return { kind: 'replay', status, body: row.responseBody };
  }

  private leaseEnd(now: Date): Date {
    return new Date(now.getTime() + this.leaseMs);
  }
}
