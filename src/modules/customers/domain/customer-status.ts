export const CustomerStatus = {
  ACTIVE: 'ACTIVE',
  /** Delinquent: cannot purchase until overdue installments and the late fee are paid. */
  BLOCKED: 'BLOCKED',
  CLOSED: 'CLOSED',
} as const;

export type CustomerStatus =
  (typeof CustomerStatus)[keyof typeof CustomerStatus];
