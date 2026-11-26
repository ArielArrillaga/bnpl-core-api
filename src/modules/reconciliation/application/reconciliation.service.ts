import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import {
  addDays,
  businessDate,
  businessDayRange,
  type IsoDate,
} from '../../../common/clock/business-date.js';
import { Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { isUniqueViolation } from '../../../common/database/postgres-errors.js';
import type { Env } from '../../../config/env.schema.js';
import { PaymentProcessor } from '../../payments/application/payment-processor.js';
import { PaymentsService } from '../../payments/application/payments.service.js';
import { PaymentStatus } from '../../payments/domain/payment-status.js';
import { PaymentEntity } from '../../payments/infrastructure/payment.entity.js';
import {
  type Discrepancy,
  reconcile,
  type ReconciliationEntry,
} from '../domain/reconciliation.js';
import {
  ReconciliationItemEntity,
  Resolution,
} from '../infrastructure/reconciliation-item.entity.js';
import {
  ReconciliationRunEntity,
  ReconciliationRunStatus,
} from '../infrastructure/reconciliation-run.entity.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_LIMIT = 50;

/**
 * Daily reconciliation: our payments against the processor's records for a
 * business day. The processor is the source of truth about whether money
 * moved; our books must agree with it.
 *
 * What it looks at: every processor record created that day, and every
 * payment we booked as SUCCEEDED that day. Each side is then looked up on
 * the other side whatever its date, so a charge at 23:59 that we booked at
 * 00:01 still matches.
 *
 * The one case it fixes by itself is "charged, but we never knew": a payment
 * that ended FAILED after an ambiguous timeout. It is applied, with its
 * ledger posting, in the same transaction that records the item. Anything
 * else is recorded for a person to review.
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);
  private readonly timeZone: string;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly processor: PaymentProcessor,
    private readonly payments: PaymentsService,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.timeZone = config.get('BUSINESS_TIMEZONE', { infer: true });
  }

  /** The last day that is over: what the scheduled run reconciles. */
  yesterday(): IsoDate {
    return addDays(businessDate(this.clock.now(), this.timeZone), -1);
  }

  async hasCompletedRun(date: IsoDate): Promise<boolean> {
    return this.dataSource.getRepository(ReconciliationRunEntity).existsBy({
      businessDate: date,
      status: ReconciliationRunStatus.COMPLETED,
    });
  }

  async run(
    date: IsoDate = this.yesterday(),
  ): Promise<ReconciliationRunEntity> {
    const runs = this.dataSource.getRepository(ReconciliationRunEntity);
    const run = runs.create({
      businessDate: date,
      status: ReconciliationRunStatus.RUNNING,
      startedAt: this.clock.now(),
      finishedAt: null,
      error: null,
    });
    try {
      await runs.insert(run);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(
          ErrorCode.RECONCILIATION_IN_PROGRESS,
          `A reconciliation of ${date} is already running.`,
        );
      }
      throw error;
    }

    try {
      await this.execute(run);
      run.status = ReconciliationRunStatus.COMPLETED;
    } catch (error) {
      run.status = ReconciliationRunStatus.FAILED;
      run.error = (
        error instanceof Error ? error.message : String(error)
      ).slice(0, 500);
      this.logger.error({ err: error, runId: run.id }, 'Reconciliation failed');
    }
    run.finishedAt = this.clock.now();
    await runs.save(run);
    this.logger.log(
      {
        runId: run.id,
        businessDate: date,
        status: run.status,
        matched: run.matched,
        discrepancies: run.discrepancies,
        autoResolved: run.autoResolved,
      },
      'Reconciliation finished',
    );
    return run;
  }

  listRuns(): Promise<ReconciliationRunEntity[]> {
    return this.dataSource.getRepository(ReconciliationRunEntity).find({
      order: { id: 'DESC' },
      take: LIST_LIMIT,
    });
  }

  async listItems(runId: string): Promise<ReconciliationItemEntity[]> {
    const exists = await this.dataSource
      .getRepository(ReconciliationRunEntity)
      .existsBy({ id: runId });
    if (!exists) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Reconciliation run not found.');
    }
    return this.dataSource
      .getRepository(ReconciliationItemEntity)
      .find({ where: { runId }, order: { id: 'ASC' } });
  }

  private async execute(run: ReconciliationRunEntity): Promise<void> {
    const { from, to } = businessDayRange(run.businessDate, this.timeZone);

    // Both sides of the day...
    const processorDay = await this.processor.listTransactions(from, to);
    const bookedDay = await this.dataSource
      .getRepository(PaymentEntity)
      .createQueryBuilder('payment')
      .select('payment.id')
      .where('payment.status = :status', { status: PaymentStatus.SUCCEEDED })
      .andWhere('payment.succeededAt >= :from AND payment.succeededAt < :to', {
        from,
        to,
      })
      .getMany();
    run.processorTransactions = processorDay.length;
    run.paymentsSucceeded = bookedDay.length;

    // ...and each reference looked up on the other side, whatever its date.
    const references = [
      ...new Set([
        ...processorDay.map((record) => record.reference),
        ...bookedDay.map((payment) => payment.id),
      ]),
    ];
    const processorRecords = new Map(
      (await this.processor.findTransactions(references)).map((record) => [
        record.reference,
        record,
      ]),
    );
    const paymentIds = references.filter((reference) => UUID.test(reference));
    const payments = new Map(
      (paymentIds.length > 0
        ? await this.dataSource
            .getRepository(PaymentEntity)
            .findBy({ id: In(paymentIds) })
        : []
      ).map((payment) => [payment.id, payment]),
    );
    const entries: ReconciliationEntry[] = references.map((reference) => ({
      reference,
      processor: processorRecords.get(reference) ?? null,
      payment: payments.get(reference) ?? null,
    }));

    const result = reconcile(entries);
    run.matched = result.matched;
    run.inFlight = result.inFlight;
    run.discrepancies = result.discrepancies.length;
    run.autoResolved = 0;

    for (const discrepancy of result.discrepancies) {
      if (await this.record(run, discrepancy)) run.autoResolved++;
    }
  }

  /**
   * Records one discrepancy, fixing it first when that is safe. The fix and
   * the item share a transaction: an item marked resolved always means the
   * payment was applied.
   *
   * @returns true if it was resolved
   */
  private async record(
    run: ReconciliationRunEntity,
    discrepancy: Discrepancy,
  ): Promise<boolean> {
    const details: Record<string, unknown> = { ...discrepancy.details };
    try {
      return await this.dataSource.transaction(async (manager) => {
        let resolution: Resolution | null = null;
        if (
          discrepancy.autoResolvable &&
          discrepancy.paymentId &&
          discrepancy.processorReference
        ) {
          const outcome = await this.payments.applyRecoveredCharge(
            manager,
            discrepancy.paymentId,
            discrepancy.processorReference,
          );
          if (outcome === 'APPLIED') resolution = Resolution.PAYMENT_APPLIED;
          if (outcome === 'ALREADY_SUCCEEDED') {
            resolution = Resolution.ALREADY_RESOLVED;
          }
        }
        await this.insertItem(manager, run, discrepancy, details, resolution);
        return resolution !== null;
      });
    } catch (error) {
      // The customer paid the debt again meanwhile: the charge has nowhere to
      // go. The money is owed back, and a refund is a person's decision.
      if (
        error instanceof AppError &&
        error.code === ErrorCode.PAYMENT_EXCEEDS_BALANCE
      ) {
        details.note =
          'The processor charged, but the debt was paid since: refund or credit the customer';
        await this.insertItem(
          this.dataSource.manager,
          run,
          discrepancy,
          details,
          null,
        );
        return false;
      }
      throw error;
    }
  }

  private async insertItem(
    manager: DataSource['manager'],
    run: ReconciliationRunEntity,
    discrepancy: Discrepancy,
    details: Record<string, unknown>,
    resolution: Resolution | null,
  ): Promise<void> {
    const repo = manager.getRepository(ReconciliationItemEntity);
    await repo.insert(
      repo.create({
        runId: run.id,
        type: discrepancy.type,
        reference: discrepancy.reference,
        paymentId: discrepancy.paymentId,
        processorReference: discrepancy.processorReference,
        details,
        resolved: resolution !== null,
        resolution,
        resolvedAt: resolution ? this.clock.now() : null,
      }),
    );
  }
}
