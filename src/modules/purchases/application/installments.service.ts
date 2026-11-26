import { Injectable } from '@nestjs/common';
import { type EntityManager, In, Not } from 'typeorm';
import { Clock } from '../../../common/clock/clock.js';
import {
  InstallmentStatus,
  PurchaseStatus,
} from '../domain/purchase-status.js';
import { InstallmentEntity } from '../infrastructure/installment.entity.js';
import { PurchaseEntity } from '../infrastructure/purchase.entity.js';

export interface InstallmentPayment {
  installmentId: string;
  amountCents: number;
}

export interface AppliedPayments {
  /**
   * Paid towards financed installments (number >= 1): the credit to give back.
   * The down payment never reserved credit, so it releases none.
   */
  principalCents: number;
  /** Purchases whose down payment this completed (PENDING_DOWN_PAYMENT -> ACTIVE). */
  activated: PurchaseEntity[];
}

/**
 * The installment side of a payment. Every method runs in the caller's
 * transaction, after the caller has locked the customer's credit line, so the
 * lock order stays: credit line -> installments -> purchases.
 */
@Injectable()
export class InstallmentsService {
  constructor(private readonly clock: Clock) {}

  /** What the customer still owes on installments. */
  async outstandingCents(
    manager: EntityManager,
    customerId: string,
  ): Promise<number> {
    const [row] = await manager.query<{ owed: string | null }[]>(
      `SELECT SUM(amount_cents - paid_cents) AS owed
         FROM installments
        WHERE customer_id = $1 AND status <> 'PAID'`,
      [customerId],
    );
    return Number(row.owed ?? 0);
  }

  /** Unpaid installments, locked (FOR UPDATE) in due-date order. */
  lockUnpaid(
    manager: EntityManager,
    customerId: string,
  ): Promise<InstallmentEntity[]> {
    return manager
      .getRepository(InstallmentEntity)
      .createQueryBuilder('installment')
      .setLock('pessimistic_write')
      .where('installment.customerId = :customerId', { customerId })
      .andWhere('installment.status <> :paid', {
        paid: InstallmentStatus.PAID,
      })
      .orderBy('installment.dueDate', 'ASC')
      .addOrderBy('installment.purchaseId', 'ASC')
      .addOrderBy('installment.number', 'ASC')
      .getMany();
  }

  /**
   * Applies allocations to installments the caller locked with
   * {@link lockUnpaid}, and moves their purchases forward:
   * down payment paid -> ACTIVE, everything paid -> PAID_OFF.
   */
  async apply(
    manager: EntityManager,
    locked: InstallmentEntity[],
    payments: InstallmentPayment[],
  ): Promise<AppliedPayments> {
    const byId = new Map(locked.map((i) => [i.id, i]));
    const now = this.clock.now();
    let principalCents = 0;
    const touched: InstallmentEntity[] = [];

    for (const payment of payments) {
      const installment = byId.get(payment.installmentId);
      if (!installment) {
        throw new Error(
          `Installment ${payment.installmentId} is not locked for this payment`,
        );
      }
      installment.paidCents += payment.amountCents;
      if (installment.paidCents === installment.amountCents) {
        installment.status = InstallmentStatus.PAID;
        installment.paidAt = now;
      } else if (installment.status === InstallmentStatus.PENDING) {
        installment.status = InstallmentStatus.PARTIALLY_PAID;
      }
      if (installment.number > 0) principalCents += payment.amountCents;
      touched.push(installment);
    }
    await manager.getRepository(InstallmentEntity).save(touched);

    const purchaseIds = [...new Set(touched.map((i) => i.purchaseId))].sort();
    const activated = await this.advancePurchases(manager, purchaseIds);
    return { principalCents, activated };
  }

  private async advancePurchases(
    manager: EntityManager,
    purchaseIds: string[],
  ): Promise<PurchaseEntity[]> {
    if (purchaseIds.length === 0) return [];
    const purchases = await manager
      .getRepository(PurchaseEntity)
      .createQueryBuilder('purchase')
      .setLock('pessimistic_write')
      .where('purchase.id IN (:...ids)', { ids: purchaseIds })
      .orderBy('purchase.id', 'ASC')
      .getMany();

    const unpaid = await manager.getRepository(InstallmentEntity).find({
      select: { purchaseId: true, number: true },
      where: {
        purchaseId: In(purchaseIds),
        status: Not(InstallmentStatus.PAID),
      },
    });

    const activated: PurchaseEntity[] = [];
    for (const purchase of purchases) {
      const open = unpaid.filter((i) => i.purchaseId === purchase.id);
      const downPaymentPaid = !open.some((i) => i.number === 0);
      if (
        purchase.status === PurchaseStatus.PENDING_DOWN_PAYMENT &&
        downPaymentPaid
      ) {
        purchase.status = PurchaseStatus.ACTIVE;
        activated.push(purchase);
      }
      if (purchase.status === PurchaseStatus.ACTIVE && open.length === 0) {
        purchase.status = PurchaseStatus.PAID_OFF;
      }
    }
    await manager.getRepository(PurchaseEntity).save(purchases);
    return activated;
  }
}
