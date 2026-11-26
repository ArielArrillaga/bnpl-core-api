import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { And, In, LessThan, MoreThanOrEqual, Repository } from 'typeorm';
import { Clock } from '../../common/clock/clock.js';
import type { Env } from '../../config/env.schema.js';
import {
  type ChargeRequest,
  type ChargeResult,
  PaymentProcessor,
  type ProcessorRecord,
  ProcessorTimeoutError,
  ProcessorUnavailableError,
} from '../payments/application/payment-processor.js';
import { OutcomePolicy, ProcessorOutcome } from './outcome-policy.js';
import { ProcessorTransactionEntity } from './processor-transaction.entity.js';

const DECLINE_CODE = 'INSUFFICIENT_FUNDS';

/**
 * A stand-in for a third-party processor, with latency and configurable
 * failures. Idempotent on `reference`, as real processors are: a repeated
 * charge returns the recorded result instead of charging again.
 */
@Injectable()
export class SimulatedPaymentProcessor extends PaymentProcessor {
  private readonly latencyMs: number;

  constructor(
    @InjectRepository(ProcessorTransactionEntity)
    private readonly transactions: Repository<ProcessorTransactionEntity>,
    private readonly policy: OutcomePolicy,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    super();
    this.latencyMs = config.get('PROCESSOR_LATENCY_MS', { infer: true });
  }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    if (this.latencyMs > 0) await sleep(this.latencyMs);

    const outcome = this.policy.decide(request.reference);
    if (outcome === ProcessorOutcome.UNAVAILABLE) {
      throw new ProcessorUnavailableError('Processor unavailable (503)');
    }

    // A reference seen before gets its recorded result, whatever was decided.
    const recorded =
      (await this.transactions.findOneBy({ reference: request.reference })) ??
      (await this.record(
        request,
        outcome === ProcessorOutcome.DECLINE ? 'DECLINED' : 'SUCCEEDED',
      ));
    if (outcome === ProcessorOutcome.TIMEOUT_AFTER_CHARGE) {
      throw new ProcessorTimeoutError(
        'Processor timed out (the charge went through)',
      );
    }
    return this.toResult(recorded);
  }

  /** Two concurrent charges of one reference: one INSERT wins, both read it. */
  private async record(
    request: ChargeRequest,
    status: 'SUCCEEDED' | 'DECLINED',
  ): Promise<ProcessorTransactionEntity> {
    await this.transactions
      .createQueryBuilder()
      .insert()
      // create(): runs the entity initializers (the UUID v7 id).
      .values(
        this.transactions.create({
          reference: request.reference,
          amountCents: request.amountCents,
          currency: request.currency,
          status,
          declineCode: status === 'DECLINED' ? DECLINE_CODE : null,
          createdAt: this.clock.now(),
        }),
      )
      .orIgnore()
      .execute();
    return this.transactions.findOneByOrFail({ reference: request.reference });
  }

  async listTransactions(from: Date, to: Date): Promise<ProcessorRecord[]> {
    const rows = await this.transactions.find({
      where: { createdAt: And(MoreThanOrEqual(from), LessThan(to)) },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    return rows.map(toRecord);
  }

  async findTransactions(references: string[]): Promise<ProcessorRecord[]> {
    if (references.length === 0) return [];
    const rows = await this.transactions.findBy({ reference: In(references) });
    return rows.map(toRecord);
  }

  private toResult(row: ProcessorTransactionEntity): ChargeResult {
    return row.status === 'SUCCEEDED'
      ? { status: 'SUCCEEDED', processorReference: row.id }
      : {
          status: 'DECLINED',
          code: row.declineCode ?? DECLINE_CODE,
          message: 'The card was declined.',
        };
  }
}

function toRecord(row: ProcessorTransactionEntity): ProcessorRecord {
  return {
    processorReference: row.id,
    reference: row.reference,
    amountCents: row.amountCents,
    currency: row.currency,
    status: row.status,
    createdAt: row.createdAt,
  };
}
