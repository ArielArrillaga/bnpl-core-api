export const PurchaseStatus = {
  /** Credit is reserved; the down payment (installment 0) is not collected yet. */
  PENDING_DOWN_PAYMENT: 'PENDING_DOWN_PAYMENT',
  ACTIVE: 'ACTIVE',
  PAID_OFF: 'PAID_OFF',
  CANCELLED: 'CANCELLED',
  REFUNDED: 'REFUNDED',
} as const;

export type PurchaseStatus =
  (typeof PurchaseStatus)[keyof typeof PurchaseStatus];

export const InstallmentStatus = {
  PENDING: 'PENDING',
  PARTIALLY_PAID: 'PARTIALLY_PAID',
  PAID: 'PAID',
  OVERDUE: 'OVERDUE',
} as const;

export type InstallmentStatus =
  (typeof InstallmentStatus)[keyof typeof InstallmentStatus];

export const INSTALLMENT_STATUSES = Object.values(InstallmentStatus);
