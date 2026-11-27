import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import { Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { Money } from '../../../common/money/money.js';
import type { Env } from '../../../config/env.schema.js';
import { CreditLinesService } from '../../credit/application/credit-lines.service.js';
import { CustomersService } from '../../customers/application/customers.service.js';
import { LedgerService } from '../../ledger/application/ledger.service.js';
import { paymentPosting } from '../../ledger/domain/posting.js';
import { Metrics } from '../../metrics/metrics.js';
import { OutboxService } from '../../outbox/application/outbox.service.js';
import { InstallmentsService } from '../../purchases/application/installments.service.js';
import { SettlementsService } from '../../settlements/application/settlements.service.js';
import { DelinquencyService } from '../../delinquency/application/delinquency.service.js';
import { LateFeesService } from '../../delinquency/application/late-fees.service.js';
import {
  type BackoffPolicy,
  retryDelayMs,
} from '../../../common/retry/backoff.js';
import {
  assertTransition,
  IN_FLIGHT_STATUSES,
  PaymentStatus,
} from '../domain/payment-status.js';
import { allocatePayment, AllocationTarget } from '../domain/waterfall.js';
import { PaymentAllocationEntity } from '../infrastructure/payment-allocation.entity.js';
import { PaymentEntity } from '../infrastructure/payment.entity.js';
import {
  type ChargeResult,
  PaymentProcessor,
  ProcessorTimeoutError,
  ProcessorUnavailableError,
} from './payment-processor.js';

/** What one call to the processor came back with. */
type TransientOutcome = { status: 'TRANSIENT'; code: string; message: string };
type AttemptOutcome = ChargeResult | TransientOutcome;

const LIST_LIMIT = 50;

/**
 * Collects customer payments through the external processor.
 *
 * Money and the network never share a transaction: each attempt is
 *   1. claim: a short transaction marks the payment PROCESSING with a lease,
 *   2. call the processor, holding no database locks,
 *   3. record the outcome in a second transaction, conditioned on still
 *      owning the attempt (`attempts` is the fencing token).
 * A crash anywhere leaves the payment PROCESSING with an expired lease; the
 * worker attempts it again with the same processor reference, which the
 * processor deduplicates, so a customer is never charged twice.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly maxAttempts: number;
  private readonly backoff: BackoffPolicy;
  private readonly attemptTimeoutMs: number;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly customers: CustomersService,
    private readonly creditLines: CreditLinesService,
    private readonly installments: InstallmentsService,
    private readonly settlements: SettlementsService,
    private readonly ledger: LedgerService,
    private readonly lateFees: LateFeesService,
    private readonly delinquency: DelinquencyService,
    private readonly outbox: OutboxService,
    private readonly metrics: Metrics,
    private readonly processor: PaymentProcessor,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.maxAttempts = config.get('PAYMENT_MAX_ATTEMPTS', { infer: true });
    this.backoff = {
      baseDelayMs: config.get('PAYMENT_RETRY_BASE_MS', { infer: true }),
      maxDelayMs: config.get('PAYMENT_RETRY_MAX_DELAY_MS', { infer: true }),
    };
    this.attemptTimeoutMs = config.get('PAYMENT_ATTEMPT_TIMEOUT_MS', {
      infer: true,
    });
  }

  /**
   * Records a payment and makes the first attempt right away.
   *
   * The balance check runs under the credit line lock and counts payments
   * still in flight, so two concurrent payments can never add up to more
   * than what is owed.
   */
  async create(
    userId: string,
    amountCents: number,
    idempotencyKey: string,
  ): Promise<PaymentEntity> {
    const customer = await this.requireCustomer(userId);

    const { payment, isNew } = await this.dataSource.transaction(
      async (manager) => {
        await this.creditLines.lockForCustomer(manager, customer.id);
        const repo = manager.getRepository(PaymentEntity);

        // A retry whose Idempotency-Key was taken over after a crash: resume.
        const existing = await repo.findOneBy({
          customerId: customer.id,
          idempotencyKey,
        });
        if (existing) return { payment: existing, isNew: false };

        const owed =
          (await this.installments.outstandingCents(manager, customer.id)) +
          (await this.lateFees.pendingCents(manager, customer.id));
        const inFlight = await this.inFlightCents(manager, customer.id);
        const payable = owed - inFlight;
        if (amountCents > payable) {
          throw new AppError(
            ErrorCode.PAYMENT_EXCEEDS_BALANCE,
            'The payment is larger than what is owed.',
            {
              outstandingCents: owed,
              inFlightCents: inFlight,
              requestedCents: amountCents,
            },
          );
        }

        const created = repo.create({
          customerId: customer.id,
          amountCents,
          currency: 'USD',
          status: PaymentStatus.CREATED,
          attempts: 0,
          // If this request dies before attempting, the worker picks it up.
          nextAttemptAt: this.leaseEnd(),
          processorReference: null,
          failureCode: null,
          failureMessage: null,
          idempotencyKey,
          succeededAt: null,
        });
        await repo.insert(created);
        return { payment: created, isNew: true };
      },
    );

    if (!isNew) return payment;
    const claimed = await this.claim(payment.id);
    return claimed ? this.attempt(claimed) : this.getById(payment.id);
  }

  /**
   * Worker entry point: claims up to `batchSize` payments that are due
   * (retries whose backoff elapsed, attempts whose lease expired) and
   * attempts them. FOR UPDATE SKIP LOCKED lets several workers run at once:
   * each row is claimed by exactly one of them.
   */
  async processDue(batchSize: number): Promise<number> {
    const now = this.clock.now();
    const claimed = await this.dataSource.transaction(async (manager) => {
      const due = await manager
        .getRepository(PaymentEntity)
        .createQueryBuilder('payment')
        .select('payment.id')
        .where('payment.status IN (:...statuses)', {
          statuses: IN_FLIGHT_STATUSES,
        })
        .andWhere('payment.nextAttemptAt <= :now', { now })
        .orderBy('payment.nextAttemptAt', 'ASC')
        .limit(batchSize)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();
      const payments: (PaymentEntity | null)[] = [];
      for (const { id } of due) payments.push(await this.claimIn(manager, id));
      return payments;
    });

    let processed = 0;
    for (const payment of claimed) {
      if (!payment) continue;
      try {
        await this.attempt(payment);
        processed++;
      } catch (error) {
        // Its lease expires and the next run retries it.
        this.logger.error(
          { err: error, paymentId: payment.id },
          'Attempt failed',
        );
      }
    }
    return processed;
  }

  async getForCustomerUser(
    userId: string,
    paymentId: string,
  ): Promise<PaymentEntity> {
    const customer = await this.requireCustomer(userId);
    const payment = await this.dataSource
      .getRepository(PaymentEntity)
      .findOneBy({ id: paymentId, customerId: customer.id });
    if (!payment) throw new AppError(ErrorCode.NOT_FOUND, 'Payment not found.');
    return this.withAllocations(payment);
  }

  async getById(paymentId: string): Promise<PaymentEntity> {
    const payment = await this.dataSource
      .getRepository(PaymentEntity)
      .findOneBy({ id: paymentId });
    if (!payment) throw new AppError(ErrorCode.NOT_FOUND, 'Payment not found.');
    return this.withAllocations(payment);
  }

  async listForCustomerUser(userId: string): Promise<PaymentEntity[]> {
    const customer = await this.requireCustomer(userId);
    return this.dataSource.getRepository(PaymentEntity).find({
      where: { customerId: customer.id },
      order: { id: 'DESC' },
      take: LIST_LIMIT,
    });
  }

  /** Step 1 on its own: claims one payment for an attempt now. */
  private claim(paymentId: string): Promise<PaymentEntity | null> {
    return this.dataSource.transaction((manager) =>
      this.claimIn(manager, paymentId),
    );
  }

  /**
   * CREATED / REQUIRES_RETRY / PROCESSING with an expired lease ->
   * PROCESSING, attempts + 1, a fresh lease. Conditional, so of a request and
   * a worker racing for the same payment only one gets the attempt.
   */
  private async claimIn(
    manager: EntityManager,
    paymentId: string,
  ): Promise<PaymentEntity | null> {
    const now = this.clock.now();
    const rows = await manager.query<{ id: string }[]>(
      `UPDATE payments
          SET status = 'PROCESSING', attempts = attempts + 1, next_attempt_at = $2
        WHERE id = $1
          AND (status IN ('CREATED', 'REQUIRES_RETRY')
               OR (status = 'PROCESSING' AND next_attempt_at <= $3))
        RETURNING id`,
      [paymentId, this.leaseEnd(), now],
    );
    // TypeORM returns [rows, count] for UPDATE ... RETURNING.
    const updated = (Array.isArray(rows[0]) ? rows[0] : rows) as {
      id: string;
    }[];
    if (updated.length === 0) return null;
    return manager
      .getRepository(PaymentEntity)
      .findOneByOrFail({ id: paymentId });
  }

  /** Steps 2 and 3: call the processor, then record what it said. */
  private async attempt(payment: PaymentEntity): Promise<PaymentEntity> {
    let outcome: AttemptOutcome;
    try {
      outcome = await this.processor.charge({
        reference: payment.id,
        amountCents: payment.amountCents,
        currency: payment.currency,
      });
    } catch (error) {
      const transient = toTransient(error);
      outcome = transient;
      if (transient.code === 'PROCESSOR_ERROR') {
        this.logger.warn(
          { err: error, paymentId: payment.id },
          'Processor error',
        );
      }
    }

    await this.dataSource.transaction(async (manager) => {
      if (outcome.status === 'SUCCEEDED') {
        await this.recordSuccess(manager, payment, outcome.processorReference);
      } else {
        await this.recordFailure(manager, payment, outcome);
      }
    });
    // SUCCEEDED, DECLINED, PROCESSOR_TIMEOUT, PROCESSOR_UNAVAILABLE, PROCESSOR_ERROR
    this.metrics.paymentAttempts.inc({
      outcome: outcome.status === 'TRANSIENT' ? outcome.code : outcome.status,
    });
    return this.getById(payment.id);
  }

  /**
   * The charge went through: apply it. Lock order as everywhere else: credit
   * line, then installments, then purchases; the payment row last.
   */
  private async recordSuccess(
    manager: EntityManager,
    attempt: PaymentEntity,
    processorReference: string,
  ): Promise<void> {
    await this.creditLines.lockForCustomer(manager, attempt.customerId);
    const payment = await this.lockOwnedAttempt(manager, attempt);
    if (!payment) return;
    await this.applyCharge(manager, payment, processorReference, 'PROCESSOR');
  }

  /**
   * Reconciliation found that the processor charged a payment we gave up on
   * (FAILED after an ambiguous timeout and exhausted retries). The
   * processor's record is the truth: the money moved, so apply it now, in
   * the caller's transaction.
   *
   * @throws AppError PAYMENT_EXCEEDS_BALANCE if the customer has paid the
   *   debt since: the money is owed back, which needs a person.
   */
  async applyRecoveredCharge(
    manager: EntityManager,
    paymentId: string,
    processorReference: string,
  ): Promise<'APPLIED' | 'ALREADY_SUCCEEDED' | 'IN_FLIGHT'> {
    const { customerId } = await manager
      .getRepository(PaymentEntity)
      .findOneByOrFail({ id: paymentId });
    await this.creditLines.lockForCustomer(manager, customerId);
    const payment = await manager
      .getRepository(PaymentEntity)
      .createQueryBuilder('payment')
      .setLock('pessimistic_write')
      .where('payment.id = :id', { id: paymentId })
      .getOneOrFail();
    if (payment.status === PaymentStatus.SUCCEEDED) return 'ALREADY_SUCCEEDED';
    // Still being attempted: the next attempt gets the recorded charge.
    if (payment.status !== PaymentStatus.FAILED) return 'IN_FLIGHT';

    await this.applyCharge(
      manager,
      payment,
      processorReference,
      'RECONCILIATION',
    );
    this.logger.warn(
      { paymentId, processorReference },
      'Payment recovered by reconciliation',
    );
    return 'APPLIED';
  }

  /**
   * Applies a charge the processor confirmed: waterfall, installments, late
   * fees, credit released, settlements, ledger, unblocking, the event.
   * Callers hold the credit line lock and the payment row lock.
   */
  private async applyCharge(
    manager: EntityManager,
    payment: PaymentEntity,
    processorReference: string,
    source: 'PROCESSOR' | 'RECONCILIATION',
  ): Promise<void> {
    assertTransition(payment.status, PaymentStatus.SUCCEEDED);
    const line = await this.creditLines.lockForCustomer(
      manager,
      payment.customerId,
    );

    const unpaid = await this.installments.lockUnpaid(
      manager,
      payment.customerId,
    );
    const fees = await this.lateFees.lockPending(manager, payment.customerId);
    const allocations = allocatePayment(
      Money.of(payment.amountCents, payment.currency),
      [
        ...fees.map((fee) => ({
          targetType: AllocationTarget.LATE_FEE,
          targetId: fee.id,
          outstanding: Money.of(fee.amountCents - fee.paidCents, fee.currency),
          dueDate: fee.chargedOn,
          sortKey: fee.id,
        })),
        ...unpaid.map((i) => ({
          targetType: AllocationTarget.INSTALLMENT,
          targetId: i.id,
          outstanding: Money.of(i.amountCents - i.paidCents, i.currency),
          dueDate: i.dueDate,
          sortKey: `${i.purchaseId}#${String(i.number).padStart(3, '0')}`,
        })),
      ],
    );
    const toTarget = (type: AllocationTarget) =>
      allocations.filter((a) => a.targetType === type);

    const allocationRepo = manager.getRepository(PaymentAllocationEntity);
    await allocationRepo.insert(
      allocations.map((a) =>
        allocationRepo.create({
          paymentId: payment.id,
          targetType: a.targetType,
          targetId: a.targetId,
          amountCents: a.amount.cents,
        }),
      ),
    );

    await this.lateFees.apply(
      manager,
      fees,
      toTarget(AllocationTarget.LATE_FEE).map((a) => ({
        lateFeeId: a.targetId,
        amountCents: a.amount.cents,
      })),
    );
    const applied = await this.installments.apply(
      manager,
      unpaid,
      toTarget(AllocationTarget.INSTALLMENT).map((a) => ({
        installmentId: a.targetId,
        amountCents: a.amount.cents,
      })),
    );
    if (applied.principalCents > 0) {
      await this.creditLines.releaseOnLocked(
        manager,
        line,
        applied.principalCents,
      );
    }
    for (const purchase of applied.activated) {
      await this.settlements.createForPurchase(manager, purchase);
    }

    await this.ledger.post(
      manager,
      paymentPosting({
        paymentId: payment.id,
        customerId: payment.customerId,
        amount: Money.of(payment.amountCents, payment.currency),
      }),
    );

    await manager.getRepository(PaymentEntity).update(
      { id: payment.id },
      {
        status: PaymentStatus.SUCCEEDED,
        processorReference,
        succeededAt: this.clock.now(),
        nextAttemptAt: null,
        failureCode: null,
        failureMessage: null,
      },
    );
    await this.outbox.add(manager, {
      type: 'PaymentSucceeded',
      aggregateType: 'Payment',
      aggregateId: payment.id,
      payload: {
        paymentId: payment.id,
        customerId: payment.customerId,
        amountCents: payment.amountCents,
        currency: payment.currency,
        source,
      },
    });

    // Paid everything overdue and the late fee? The account unblocks itself
    // (after the payment event: consumers see the cause before the effect).
    await this.delinquency.releaseIfSettled(manager, payment.customerId);
  }

  /** Declined: final. Transient or ambiguous: back off, or give up after the last attempt. */
  private async recordFailure(
    manager: EntityManager,
    attempt: PaymentEntity,
    outcome: Exclude<AttemptOutcome, { status: 'SUCCEEDED' }>,
  ): Promise<void> {
    const payment = await this.lockOwnedAttempt(manager, attempt);
    if (!payment) return;

    const retry =
      outcome.status === 'TRANSIENT' && payment.attempts < this.maxAttempts;
    const next = retry ? PaymentStatus.REQUIRES_RETRY : PaymentStatus.FAILED;
    assertTransition(payment.status, next);

    const exhausted = outcome.status === 'TRANSIENT' && !retry;
    if (exhausted) {
      // If the processor did charge (an ambiguous timeout), reconciliation
      // finds it and applies the payment.
      this.logger.warn(
        { paymentId: payment.id, attempts: payment.attempts },
        'Payment failed: retries exhausted',
      );
    }
    const failureCode = exhausted ? 'RETRIES_EXHAUSTED' : outcome.code;

    await manager.getRepository(PaymentEntity).update(
      { id: payment.id },
      {
        status: next,
        nextAttemptAt: retry
          ? new Date(
              this.clock.now().getTime() +
                retryDelayMs(payment.attempts, this.backoff),
            )
          : null,
        failureCode,
        failureMessage: outcome.message.slice(0, 200),
      },
    );
    if (next === PaymentStatus.FAILED) {
      await this.outbox.add(manager, {
        type: 'PaymentFailed',
        aggregateType: 'Payment',
        aggregateId: payment.id,
        payload: {
          paymentId: payment.id,
          customerId: payment.customerId,
          amountCents: payment.amountCents,
          currency: payment.currency,
          failureCode,
          attempts: payment.attempts,
        },
      });
    }
  }

  /**
   * Locks the payment and checks this attempt still owns it. If its lease
   * expired and another attempt took over, this one records nothing: the
   * processor gives the newer attempt the same result.
   */
  private async lockOwnedAttempt(
    manager: EntityManager,
    attempt: PaymentEntity,
  ): Promise<PaymentEntity | null> {
    const payment = await manager
      .getRepository(PaymentEntity)
      .createQueryBuilder('payment')
      .setLock('pessimistic_write')
      .where('payment.id = :id', { id: attempt.id })
      .getOneOrFail();
    const owned =
      payment.status === PaymentStatus.PROCESSING &&
      payment.attempts === attempt.attempts;
    if (!owned) {
      this.logger.warn(
        { paymentId: payment.id, attempt: attempt.attempts },
        'Attempt lost its lease; outcome discarded',
      );
      return null;
    }
    return payment;
  }

  private async inFlightCents(
    manager: EntityManager,
    customerId: string,
  ): Promise<number> {
    const [row] = await manager.query<{ amount: string | null }[]>(
      `SELECT SUM(amount_cents) AS amount FROM payments
        WHERE customer_id = $1 AND status = ANY($2)`,
      [customerId, IN_FLIGHT_STATUSES],
    );
    return Number(row.amount ?? 0);
  }

  private async withAllocations(
    payment: PaymentEntity,
  ): Promise<PaymentEntity> {
    payment.allocations = await this.dataSource
      .getRepository(PaymentAllocationEntity)
      .find({ where: { paymentId: In([payment.id]) }, order: { id: 'ASC' } });
    return payment;
  }

  private async requireCustomer(userId: string) {
    const customer = await this.customers.findByUserId(userId);
    if (!customer) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Customer profile not found.');
    }
    return customer;
  }

  private leaseEnd(): Date {
    return new Date(this.clock.now().getTime() + this.attemptTimeoutMs);
  }
}

function toTransient(error: unknown): TransientOutcome {
  if (error instanceof ProcessorTimeoutError) {
    return {
      status: 'TRANSIENT',
      code: 'PROCESSOR_TIMEOUT',
      message: error.message,
    };
  }
  if (error instanceof ProcessorUnavailableError) {
    return {
      status: 'TRANSIENT',
      code: 'PROCESSOR_UNAVAILABLE',
      message: error.message,
    };
  }
  return {
    status: 'TRANSIENT',
    code: 'PROCESSOR_ERROR',
    message: error instanceof Error ? error.message : String(error),
  };
}
