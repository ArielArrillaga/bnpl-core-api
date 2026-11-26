import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  type EntityManager,
  type FindOptionsWhere,
  In,
  LessThan,
  Repository,
} from 'typeorm';
import { businessDate } from '../../../common/clock/business-date.js';
import { Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { Money } from '../../../common/money/money.js';
import type { Env } from '../../../config/env.schema.js';
import { CreditLinesService } from '../../credit/application/credit-lines.service.js';
import { CustomersService } from '../../customers/application/customers.service.js';
import { LedgerService } from '../../ledger/application/ledger.service.js';
import { OutboxService } from '../../outbox/application/outbox.service.js';
import { SettlementsService } from '../../settlements/application/settlements.service.js';
import { purchasePosting } from '../../ledger/domain/posting.js';
import { assertCanPurchase } from '../../customers/domain/customer-status.js';
import { MerchantsService } from '../../merchants/application/merchants.service.js';
import { assertCanSell } from '../../merchants/domain/merchant.js';
import { buildPurchasePlan, type PlanPolicy } from '../domain/purchase-plan.js';
import {
  type InstallmentStatus,
  InstallmentStatus as Statuses,
  PurchaseStatus,
} from '../domain/purchase-status.js';
import { InstallmentEntity } from '../infrastructure/installment.entity.js';
import { PurchaseEntity } from '../infrastructure/purchase.entity.js';

export interface CreatePurchaseInput {
  merchantId: string;
  totalCents: number;
  installmentsCount: number;
  externalReference?: string;
}

export interface CreatePurchaseOptions {
  /**
   * Runs inside the purchase transaction, after the purchase is written: work
   * that must commit or roll back with it (e.g. storing the idempotent response).
   */
  beforeCommit?: (
    manager: EntityManager,
    purchase: PurchaseEntity,
  ) => Promise<void>;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PageRequest {
  limit: number;
  cursor?: string;
}

@Injectable()
export class PurchasesService {
  private readonly policy: PlanPolicy;
  private readonly timeZone: string;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(PurchaseEntity)
    private readonly purchases: Repository<PurchaseEntity>,
    @InjectRepository(InstallmentEntity)
    private readonly installments: Repository<InstallmentEntity>,
    private readonly customers: CustomersService,
    private readonly merchants: MerchantsService,
    private readonly creditLines: CreditLinesService,
    private readonly ledger: LedgerService,
    private readonly settlements: SettlementsService,
    private readonly outbox: OutboxService,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.policy = {
      allowedInstallmentCounts: config.get('ALLOWED_INSTALLMENT_COUNTS', {
        infer: true,
      }),
      intervalDays: config.get('INSTALLMENT_INTERVAL_DAYS', { infer: true }),
      downPaymentBps: config.get('DOWN_PAYMENT_BPS', { infer: true }),
    };
    this.timeZone = config.get('BUSINESS_TIMEZONE', { infer: true });
  }

  /**
   * Finances a purchase:
   *  1. Validate outside the transaction (merchant, plan): cheap, no locks held.
   *  2. In ONE transaction: lock the credit line (FOR UPDATE), re-check the
   *     customer under that lock, reserve the financed amount, write the
   *     purchase and its installments, book it in the ledger, write the PurchaseCreated event, then run
   *     `beforeCommit`. Either all of it commits or none.
   * Lock order: the credit line first; the ledger only inserts rows.
   * Concurrent purchases of the same customer queue on the credit line lock,
   * so together they can never exceed the available credit.
   */
  async create(
    userId: string,
    input: CreatePurchaseInput,
    options: CreatePurchaseOptions = {},
  ): Promise<PurchaseEntity> {
    const customer = await this.customers.findByUserId(userId);
    if (!customer) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Customer profile not found.');
    }

    const merchant = await this.merchants.findById(input.merchantId);
    if (!merchant) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Merchant not found.');
    }
    assertCanSell(merchant.status);

    const plan = buildPurchasePlan(
      {
        total: Money.of(input.totalCents),
        installmentsCount: input.installmentsCount,
        // ACTIVE guarantees a commission (also enforced by a CHECK constraint).
        commissionBps: merchant.commissionBps ?? 0,
        purchaseDate: businessDate(this.clock.now(), this.timeZone),
      },
      this.policy,
    );

    return this.dataSource.transaction(async (manager) => {
      const line = await this.creditLines.lockForCustomer(manager, customer.id);

      // Read the status only after taking the lock: whatever blocks a customer
      // takes the same lock first, so this read cannot be stale.
      const current = await this.customers.getInTransaction(
        manager,
        customer.id,
      );
      assertCanPurchase(current.status);

      await this.creditLines.reserveOnLocked(
        manager,
        line,
        plan.financed.cents,
      );

      const purchaseRepo = manager.getRepository(PurchaseEntity);
      const purchase = await purchaseRepo.save(
        purchaseRepo.create({
          customerId: customer.id,
          merchantId: merchant.id,
          totalCents: plan.total.cents,
          downPaymentCents: plan.downPayment.cents,
          financedCents: plan.financed.cents,
          commissionBps: plan.commissionBps,
          commissionCents: plan.commission.cents,
          currency: plan.total.currency,
          installmentsCount: input.installmentsCount,
          status: plan.downPayment.isPositive()
            ? PurchaseStatus.PENDING_DOWN_PAYMENT
            : PurchaseStatus.ACTIVE,
          externalReference: input.externalReference ?? null,
        }),
      );

      const installmentRepo = manager.getRepository(InstallmentEntity);
      purchase.installments = await installmentRepo.save(
        plan.installments.map((planned) =>
          installmentRepo.create({
            purchaseId: purchase.id,
            customerId: customer.id,
            number: planned.number,
            amountCents: planned.amount.cents,
            paidCents: 0,
            currency: planned.amount.currency,
            dueDate: planned.dueDate,
            status: Statuses.PENDING,
            paidAt: null,
          }),
        ),
      );
      purchase.merchant = merchant;

      await this.ledger.post(
        manager,
        purchasePosting({
          purchaseId: purchase.id,
          customerId: customer.id,
          merchantId: merchant.id,
          total: plan.total,
          commission: plan.commission,
        }),
      );

      // No down payment to wait for: the merchant is owed right away.
      if (purchase.status === PurchaseStatus.ACTIVE) {
        await this.settlements.createForPurchase(manager, purchase);
      }

      // Same transaction: if the purchase rolls back, so does the event.
      await this.outbox.add(manager, {
        type: 'PurchaseCreated',
        aggregateType: 'Purchase',
        aggregateId: purchase.id,
        payload: {
          purchaseId: purchase.id,
          customerId: customer.id,
          merchantId: merchant.id,
          totalCents: purchase.totalCents,
          currency: purchase.currency,
          installmentsCount: purchase.installmentsCount,
        },
      });

      await options.beforeCommit?.(manager, purchase);
      return purchase;
    });
  }

  /** Customers see only their purchases: anyone else's id is simply not found. */
  async findForCustomerUser(
    userId: string,
    purchaseId: string,
  ): Promise<PurchaseEntity> {
    const customer = await this.requireCustomer(userId);
    return this.findOneOrNotFound({ id: purchaseId, customerId: customer.id });
  }

  async findForMerchantUser(
    userId: string,
    purchaseId: string,
  ): Promise<PurchaseEntity> {
    const merchant = await this.requireMerchant(userId);
    return this.findOneOrNotFound({ id: purchaseId, merchantId: merchant.id });
  }

  findById(purchaseId: string): Promise<PurchaseEntity> {
    return this.findOneOrNotFound({ id: purchaseId });
  }

  async listForCustomerUser(
    userId: string,
    page: PageRequest,
  ): Promise<Page<PurchaseEntity>> {
    const customer = await this.requireCustomer(userId);
    return this.page({ customerId: customer.id }, page);
  }

  async listForMerchantUser(
    userId: string,
    page: PageRequest,
  ): Promise<Page<PurchaseEntity>> {
    const merchant = await this.requireMerchant(userId);
    return this.page({ merchantId: merchant.id }, page);
  }

  async listInstallmentsForCustomerUser(
    userId: string,
    status?: InstallmentStatus,
  ): Promise<InstallmentEntity[]> {
    const customer = await this.requireCustomer(userId);
    return this.installments.find({
      where: { customerId: customer.id, ...(status ? { status } : {}) },
      order: { dueDate: 'ASC', number: 'ASC' },
      take: 200,
    });
  }

  private async requireCustomer(userId: string) {
    const customer = await this.customers.findByUserId(userId);
    if (!customer) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Customer profile not found.');
    }
    return customer;
  }

  private async requireMerchant(userId: string) {
    const merchant = await this.merchants.findByUserId(userId);
    if (!merchant) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Merchant profile not found.');
    }
    return merchant;
  }

  private async findOneOrNotFound(
    where: FindOptionsWhere<PurchaseEntity>,
  ): Promise<PurchaseEntity> {
    const purchase = await this.purchases.findOne({
      where,
      relations: { installments: true, merchant: true },
      order: { installments: { number: 'ASC' } },
    });
    if (!purchase) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Purchase not found.');
    }
    return purchase;
  }

  /**
   * Keyset pagination, newest first. UUID v7 ids are time-ordered, so
   * `id < cursor ORDER BY id DESC` is stable under inserts and needs no OFFSET
   * or COUNT(*). One extra row tells whether another page exists.
   *
   * Two queries on purpose: page the purchase ids first, then load those
   * purchases with their installments. A single `find({ take, relations })`
   * ordered by an installment column pages JOINED ROWS (purchase × installment)
   * instead of purchases, and returns fewer purchases than asked for.
   */
  private async page(
    owner: FindOptionsWhere<PurchaseEntity>,
    { limit, cursor }: PageRequest,
  ): Promise<Page<PurchaseEntity>> {
    const ids = await this.purchases.find({
      select: { id: true },
      where: { ...owner, ...(cursor ? { id: LessThan(cursor) } : {}) },
      order: { id: 'DESC' },
      take: limit + 1,
    });
    const pageIds = ids.slice(0, limit).map((row) => row.id);
    if (pageIds.length === 0) return { items: [], nextCursor: null };

    const items = await this.purchases.find({
      where: { id: In(pageIds) },
      relations: { installments: true, merchant: true },
      order: { id: 'DESC', installments: { number: 'ASC' } },
    });
    return {
      items,
      nextCursor: ids.length > limit ? (pageIds.at(-1) ?? null) : null,
    };
  }
}
