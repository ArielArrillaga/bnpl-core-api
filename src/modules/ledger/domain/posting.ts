import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { Money } from '../../../common/money/money.js';
import { accountTypeOf, Accounts, Direction } from './chart-of-accounts.js';

export const TransactionKind = {
  PURCHASE: 'PURCHASE',
  PAYMENT: 'PAYMENT',
  SETTLEMENT: 'SETTLEMENT',
  LATE_FEE: 'LATE_FEE',
  WRITE_OFF: 'WRITE_OFF',
  REVERSAL: 'REVERSAL',
} as const;
export type TransactionKind =
  (typeof TransactionKind)[keyof typeof TransactionKind];
export const TRANSACTION_KINDS = Object.values(TransactionKind);

export interface PostingLine {
  accountCode: string;
  direction: Direction;
  amount: Money;
}

/**
 * One business event in the ledger. `(kind, referenceId)` is unique: the same
 * purchase can never be posted twice.
 */
export interface Posting {
  kind: TransactionKind;
  referenceId: string;
  description: string;
  lines: PostingLine[];
}

/**
 * The double-entry invariant, checked before anything is written (the
 * database checks it again at commit): at least two lines, positive amounts,
 * one currency, accounts from the chart, and debits equal to credits.
 */
export function assertBalanced(posting: Posting): void {
  const { lines } = posting;
  if (lines.length < 2) {
    throw new Error(`Posting ${posting.kind} needs at least two lines`);
  }
  const currency = lines[0].amount.currency;
  let debits = Money.zero(currency);
  let credits = Money.zero(currency);
  for (const line of lines) {
    accountTypeOf(line.accountCode);
    if (line.amount.currency !== currency) {
      throw new Error(`Posting ${posting.kind} mixes currencies`);
    }
    if (!line.amount.isPositive()) {
      throw new Error(`Posting ${posting.kind} has a non-positive line`);
    }
    if (line.direction === Direction.DEBIT) debits = debits.add(line.amount);
    else credits = credits.add(line.amount);
  }
  if (!debits.equals(credits)) {
    throw new Error(
      `Posting ${posting.kind} is unbalanced: debits ${debits.toString()} != credits ${credits.toString()}`,
    );
  }
}

const line = (
  accountCode: string,
  direction: Direction,
  amount: Money,
): PostingLine => ({ accountCode, direction, amount });

/** Drops zero lines (e.g. a 0 bps commission), which carry no information. */
const nonZero = (lines: PostingLine[]) =>
  lines.filter((l) => !l.amount.isZero());

export interface PurchaseFacts {
  purchaseId: string;
  customerId: string;
  merchantId: string;
  total: Money;
  commission: Money;
}

/**
 * A financed purchase. The customer owes the whole total (the down payment is
 * installment 0, still to be collected); the merchant is owed the total minus
 * our commission, which is revenue from day one.
 *
 *   DEBIT  CUSTOMER_RECEIVABLE:c   total
 *   CREDIT MERCHANT_PAYABLE:m      total - commission
 *   CREDIT COMMISSION_REVENUE      commission
 */
export function purchasePosting(facts: PurchaseFacts): Posting {
  return {
    kind: TransactionKind.PURCHASE,
    referenceId: facts.purchaseId,
    description: `Purchase ${facts.purchaseId}`,
    lines: nonZero([
      line(
        Accounts.customerReceivable(facts.customerId),
        Direction.DEBIT,
        facts.total,
      ),
      line(
        Accounts.merchantPayable(facts.merchantId),
        Direction.CREDIT,
        facts.total.subtract(facts.commission),
      ),
      line(Accounts.COMMISSION_REVENUE, Direction.CREDIT, facts.commission),
    ]),
  };
}

export interface PostedTransaction {
  id: string;
  kind: TransactionKind;
  lines: PostingLine[];
}

/**
 * The ledger is append-only: a mistake is undone by posting the mirror image
 * (every debit becomes a credit and vice versa), never by editing rows.
 */
export function reversalPosting(original: PostedTransaction): Posting {
  if (original.kind === TransactionKind.REVERSAL) {
    throw new AppError(
      ErrorCode.INVALID_STATE_TRANSITION,
      'A reversal cannot be reversed; post a new transaction instead.',
    );
  }
  return {
    kind: TransactionKind.REVERSAL,
    referenceId: original.id,
    description: `Reversal of ${original.kind} ${original.id}`,
    lines: original.lines.map((l) =>
      line(
        l.accountCode,
        l.direction === Direction.DEBIT ? Direction.CREDIT : Direction.DEBIT,
        l.amount,
      ),
    ),
  };
}

/**
 * A customer payment collected by the processor. It reduces what the customer
 * owes, whichever installments (or fees) the waterfall applies it to.
 *
 *   DEBIT  CASH_CLEARING           amount
 *   CREDIT CUSTOMER_RECEIVABLE:c   amount
 */
export function paymentPosting(facts: {
  paymentId: string;
  customerId: string;
  amount: Money;
}): Posting {
  return {
    kind: TransactionKind.PAYMENT,
    referenceId: facts.paymentId,
    description: `Payment ${facts.paymentId}`,
    lines: [
      line(Accounts.CASH_CLEARING, Direction.DEBIT, facts.amount),
      line(
        Accounts.customerReceivable(facts.customerId),
        Direction.CREDIT,
        facts.amount,
      ),
    ],
  };
}

/**
 * Paying a merchant what it is owed for a sale (guaranteed, whether or not
 * the customer has paid yet).
 *
 *   DEBIT  MERCHANT_PAYABLE:m   net
 *   CREDIT CASH_CLEARING        net
 */
export function settlementPosting(facts: {
  settlementId: string;
  merchantId: string;
  net: Money;
}): Posting {
  return {
    kind: TransactionKind.SETTLEMENT,
    referenceId: facts.settlementId,
    description: `Settlement ${facts.settlementId}`,
    lines: [
      line(
        Accounts.merchantPayable(facts.merchantId),
        Direction.DEBIT,
        facts.net,
      ),
      line(Accounts.CASH_CLEARING, Direction.CREDIT, facts.net),
    ],
  };
}

/**
 * A late fee charged on a delinquent account: more owed, and revenue.
 *
 *   DEBIT  CUSTOMER_RECEIVABLE:c   fee
 *   CREDIT LATE_FEE_REVENUE        fee
 */
export function lateFeePosting(facts: {
  lateFeeId: string;
  customerId: string;
  amount: Money;
}): Posting {
  return {
    kind: TransactionKind.LATE_FEE,
    referenceId: facts.lateFeeId,
    description: `Late fee ${facts.lateFeeId}`,
    lines: [
      line(
        Accounts.customerReceivable(facts.customerId),
        Direction.DEBIT,
        facts.amount,
      ),
      line(Accounts.LATE_FEE_REVENUE, Direction.CREDIT, facts.amount),
    ],
  };
}
