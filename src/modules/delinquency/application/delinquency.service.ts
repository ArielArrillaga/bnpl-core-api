import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  addDays,
  businessDate,
  type IsoDate,
} from '../../../common/clock/business-date.js';
import { Clock } from '../../../common/clock/clock.js';
import { Money } from '../../../common/money/money.js';
import type { Env } from '../../../config/env.schema.js';
import { CreditLinesService } from '../../credit/application/credit-lines.service.js';
import { CustomersService } from '../../customers/application/customers.service.js';
import { CustomerStatus } from '../../customers/domain/customer-status.js';
import { CustomerEntity } from '../../customers/infrastructure/customer.entity.js';
import { LedgerService } from '../../ledger/application/ledger.service.js';
import { lateFeePosting } from '../../ledger/domain/posting.js';
import { OutboxService } from '../../outbox/application/outbox.service.js';
import { BlockReason, canUnblock, shouldBlock } from '../domain/delinquency.js';
import {
  LateFeeEntity,
  LateFeeStatus,
} from '../infrastructure/late-fee.entity.js';

export interface DelinquencyRunSummary {
  businessDate: IsoDate;
  customersChecked: number;
  installmentsMarkedOverdue: number;
  customersBlocked: number;
  lateFeesCharged: number;
}

/** UPDATE/DELETE ... RETURNING through TypeORM's query() yields [rows, count]. */
const returnedRows = <T>(result: unknown): T[] =>
  (Array.isArray(result) && Array.isArray(result[0])
    ? result[0]
    : result) as T[];

/**
 * The delinquency job, and the unblocking that payments trigger.
 *
 * Idempotent by construction, so running it twice a day, every hour, or on
 * two replicas at once changes nothing the second time:
 *  - marking OVERDUE only touches PENDING / PARTIALLY_PAID installments,
 *  - only ACTIVE customers are blocked (re-checked under the lock),
 *  - the late fee is guarded by a partial unique index (one PENDING per
 *    customer) and booked only when its INSERT actually happened.
 */
@Injectable()
export class DelinquencyService {
  private readonly logger = new Logger(DelinquencyService.name);
  private readonly timeZone: string;
  private readonly blockAfterDays: number;
  private readonly lateFeeCents: number;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly creditLines: CreditLinesService,
    private readonly customers: CustomersService,
    private readonly ledger: LedgerService,
    private readonly outbox: OutboxService,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.timeZone = config.get('BUSINESS_TIMEZONE', { infer: true });
    this.blockAfterDays = config.get('BLOCK_AFTER_DAYS', { infer: true });
    this.lateFeeCents = config.get('LATE_FEE_CENTS', { infer: true });
  }

  today(): IsoDate {
    return businessDate(this.clock.now(), this.timeZone);
  }

  async run(): Promise<DelinquencyRunSummary> {
    const today = this.today();
    // Overdue for more than N days <=> due before today - N.
    const blockCutoff = addDays(today, -this.blockAfterDays);

    // Who has work: installments to mark, or an ACTIVE customer past the grace period.
    const candidates = await this.dataSource.query<{ customer_id: string }[]>(
      `SELECT DISTINCT i.customer_id
         FROM installments i
         JOIN customers c ON c.id = i.customer_id
        WHERE (i.status IN ('PENDING', 'PARTIALLY_PAID') AND i.due_date < $1)
           OR (i.status = 'OVERDUE' AND i.due_date < $2 AND c.status = 'ACTIVE')
        ORDER BY i.customer_id`,
      [today, blockCutoff],
    );

    const summary: DelinquencyRunSummary = {
      businessDate: today,
      customersChecked: candidates.length,
      installmentsMarkedOverdue: 0,
      customersBlocked: 0,
      lateFeesCharged: 0,
    };
    // One short transaction per customer: a failure affects only that one.
    for (const { customer_id: customerId } of candidates) {
      try {
        const result = await this.dataSource.transaction((manager) =>
          this.processCustomer(manager, customerId, today),
        );
        summary.installmentsMarkedOverdue += result.marked;
        if (result.blocked) summary.customersBlocked++;
        if (result.feeCharged) summary.lateFeesCharged++;
      } catch (error) {
        this.logger.error(
          { err: error, customerId },
          'Delinquency check failed',
        );
      }
    }
    this.logger.log(summary, 'Delinquency run finished');
    return summary;
  }

  /**
   * Lifts a delinquency block once nothing overdue and no late fee is left.
   * Called by payments, in their transaction, after applying the money.
   */
  async releaseIfSettled(
    manager: EntityManager,
    customerId: string,
  ): Promise<boolean> {
    const customer = await this.customers.getInTransaction(manager, customerId);
    if (customer.status !== CustomerStatus.BLOCKED) return false;

    const [counts] = await manager.query<{ overdue: string; fees: string }[]>(
      `SELECT
         (SELECT count(*) FROM installments
           WHERE customer_id = $1 AND status <> 'PAID' AND due_date < $2) AS overdue,
         (SELECT count(*) FROM late_fees
           WHERE customer_id = $1 AND status = 'PENDING') AS fees`,
      [customerId, this.today()],
    );
    const settled = canUnblock({
      status: customer.status,
      blockedReason: customer.blockedReason,
      overdueInstallments: Number(counts.overdue),
      pendingLateFees: Number(counts.fees),
    });
    if (!settled) return false;

    await manager
      .getRepository(CustomerEntity)
      .update(
        { id: customerId, status: CustomerStatus.BLOCKED },
        { status: CustomerStatus.ACTIVE, blockedAt: null, blockedReason: null },
      );
    await this.outbox.add(manager, {
      type: 'CustomerUnblocked',
      aggregateType: 'Customer',
      aggregateId: customerId,
      payload: { customerId, previousReason: customer.blockedReason },
    });
    this.logger.log({ customerId }, 'Customer unblocked');
    return true;
  }

  /** Lock order as everywhere: the credit line first. */
  private async processCustomer(
    manager: EntityManager,
    customerId: string,
    today: IsoDate,
  ): Promise<{ marked: number; blocked: boolean; feeCharged: boolean }> {
    await this.creditLines.lockForCustomer(manager, customerId);

    const marked = returnedRows<{ id: string }>(
      await manager.query(
        `UPDATE installments SET status = 'OVERDUE'
          WHERE customer_id = $1
            AND status IN ('PENDING', 'PARTIALLY_PAID')
            AND due_date < $2
        RETURNING id`,
        [customerId, today],
      ),
    ).length;

    const customer = await this.customers.getInTransaction(manager, customerId);
    if (customer.status !== CustomerStatus.ACTIVE) {
      return { marked, blocked: false, feeCharged: false };
    }

    const [oldest] = await manager.query<{ id: string; due_date: string }[]>(
      `SELECT id, due_date FROM installments
        WHERE customer_id = $1 AND status = 'OVERDUE'
        ORDER BY due_date, purchase_id, number
        LIMIT 1`,
      [customerId],
    );
    if (!oldest || !shouldBlock(oldest.due_date, today, this.blockAfterDays)) {
      return { marked, blocked: false, feeCharged: false };
    }

    await manager.getRepository(CustomerEntity).update(
      { id: customerId, status: CustomerStatus.ACTIVE },
      {
        status: CustomerStatus.BLOCKED,
        blockedAt: this.clock.now(),
        blockedReason: BlockReason.DELINQUENCY,
      },
    );

    const fee = await this.chargeLateFee(
      manager,
      customerId,
      oldest.id,
      oldest.due_date,
      today,
    );
    await this.outbox.add(manager, {
      type: 'CustomerBlocked',
      aggregateType: 'Customer',
      aggregateId: customerId,
      payload: {
        customerId,
        reason: BlockReason.DELINQUENCY,
        lateFeeId: fee?.id ?? null,
        lateFeeCents: fee?.amountCents ?? null,
      },
    });
    this.logger.warn({ customerId, feeCharged: !!fee }, 'Customer blocked');
    return { marked, blocked: true, feeCharged: !!fee };
  }

  private async chargeLateFee(
    manager: EntityManager,
    customerId: string,
    installmentId: string,
    dueDate: IsoDate,
    today: IsoDate,
  ): Promise<LateFeeEntity | null> {
    const fee = manager.getRepository(LateFeeEntity).create({
      customerId,
      amountCents: this.lateFeeCents,
      paidCents: 0,
      currency: 'USD',
      reason: `Installment due ${dueDate} overdue more than ${this.blockAfterDays} days`,
      status: LateFeeStatus.PENDING,
      triggeredByInstallmentId: installmentId,
      chargedOn: today,
      paidAt: null,
    });
    // ON CONFLICT DO NOTHING against the partial unique index.
    const result = await manager
      .createQueryBuilder()
      .insert()
      .into(LateFeeEntity)
      .values(fee)
      .orIgnore()
      .returning(['id'])
      .execute();
    if ((result.raw as unknown[]).length === 0) return null;

    await this.ledger.post(
      manager,
      lateFeePosting({
        lateFeeId: fee.id,
        customerId,
        amount: Money.of(fee.amountCents, fee.currency),
      }),
    );
    return fee;
  }
}
