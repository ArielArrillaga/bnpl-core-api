/**
 * The chart of accounts. Global accounts have a fixed code; per-party accounts
 * carry the party id (`CUSTOMER_RECEIVABLE:<customerId>`), so a customer's or
 * merchant's balance is just one account's balance.
 */
export const AccountType = {
  ASSET: 'ASSET',
  LIABILITY: 'LIABILITY',
  REVENUE: 'REVENUE',
  EXPENSE: 'EXPENSE',
} as const;
export type AccountType = (typeof AccountType)[keyof typeof AccountType];
export const ACCOUNT_TYPES = Object.values(AccountType);

export const Direction = { DEBIT: 'DEBIT', CREDIT: 'CREDIT' } as const;
export type Direction = (typeof Direction)[keyof typeof Direction];

const ACCOUNT_KINDS = {
  /** What a customer owes us: unpaid installments (down payment included). */
  CUSTOMER_RECEIVABLE: { type: AccountType.ASSET, perParty: true },
  /** What we owe a merchant for its sales, net of commission. */
  MERCHANT_PAYABLE: { type: AccountType.LIABILITY, perParty: true },
  /** Money collected from customers and not yet paid out. */
  CASH_CLEARING: { type: AccountType.ASSET, perParty: false },
  COMMISSION_REVENUE: { type: AccountType.REVENUE, perParty: false },
  LATE_FEE_REVENUE: { type: AccountType.REVENUE, perParty: false },
  BAD_DEBT_EXPENSE: { type: AccountType.EXPENSE, perParty: false },
} as const satisfies Record<string, { type: AccountType; perParty: boolean }>;

export type AccountKind = keyof typeof ACCOUNT_KINDS;

export const Accounts = {
  customerReceivable: (customerId: string) =>
    `CUSTOMER_RECEIVABLE:${customerId}`,
  merchantPayable: (merchantId: string) => `MERCHANT_PAYABLE:${merchantId}`,
  CASH_CLEARING: 'CASH_CLEARING',
  COMMISSION_REVENUE: 'COMMISSION_REVENUE',
  LATE_FEE_REVENUE: 'LATE_FEE_REVENUE',
  BAD_DEBT_EXPENSE: 'BAD_DEBT_EXPENSE',
} as const;

/** The account type a code belongs to; throws for codes outside the chart. */
export function accountTypeOf(code: string): AccountType {
  const [kind, party, ...rest] = code.split(':');
  const definition = ACCOUNT_KINDS[kind as AccountKind] as
    (typeof ACCOUNT_KINDS)[AccountKind] | undefined;
  const wellFormed =
    definition !== undefined &&
    rest.length === 0 &&
    (definition.perParty ? Boolean(party) : party === undefined);
  if (!wellFormed) {
    throw new Error(`Unknown ledger account code: ${code}`);
  }
  return definition.type;
}

/**
 * Assets and expenses grow with debits; liabilities and revenue with credits.
 * The balance is reported in the account's natural sign, so a receivable of
 * USD 100 reads +10000, not -10000.
 */
export function naturalBalance(
  type: AccountType,
  debitsCents: number,
  creditsCents: number,
): number {
  return type === AccountType.ASSET || type === AccountType.EXPENSE
    ? debitsCents - creditsCents
    : creditsCents - debitsCents;
}
