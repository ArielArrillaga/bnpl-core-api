/**
 * The domain events this service publishes: its public contract with other
 * services. Payloads carry ids and amounts, never personal data, and only
 * grow (new optional fields); a breaking change is a new event type.
 */
export const Topic = {
  PURCHASES: 'bnpl.purchases',
  PAYMENTS: 'bnpl.payments',
  CUSTOMERS: 'bnpl.customers',
} as const;
export type Topic = (typeof Topic)[keyof typeof Topic];
export const TOPICS = Object.values(Topic);

interface EventShape<
  T extends string,
  A extends string,
  P extends Record<string, unknown>,
> {
  type: T;
  aggregateType: A;
  /** Kafka message key: events of one aggregate stay ordered in one partition. */
  aggregateId: string;
  payload: P;
}

export type PurchaseCreated = EventShape<
  'PurchaseCreated',
  'Purchase',
  {
    purchaseId: string;
    customerId: string;
    merchantId: string;
    totalCents: number;
    currency: string;
    installmentsCount: number;
  }
>;

export type PaymentSucceeded = EventShape<
  'PaymentSucceeded',
  'Payment',
  {
    paymentId: string;
    customerId: string;
    amountCents: number;
    currency: string;
    /** "RECONCILIATION" when the processor's records, not its response, said so. */
    source: 'PROCESSOR' | 'RECONCILIATION';
  }
>;

export type PaymentFailed = EventShape<
  'PaymentFailed',
  'Payment',
  {
    paymentId: string;
    customerId: string;
    amountCents: number;
    currency: string;
    failureCode: string;
    attempts: number;
  }
>;

export type CustomerBlocked = EventShape<
  'CustomerBlocked',
  'Customer',
  {
    customerId: string;
    reason: string;
    lateFeeId: string | null;
    lateFeeCents: number | null;
  }
>;

export type CustomerUnblocked = EventShape<
  'CustomerUnblocked',
  'Customer',
  { customerId: string; previousReason: string | null }
>;

export type DomainEvent =
  | PurchaseCreated
  | PaymentSucceeded
  | PaymentFailed
  | CustomerBlocked
  | CustomerUnblocked;
export type DomainEventType = DomainEvent['type'];

const TOPIC_BY_AGGREGATE: Record<DomainEvent['aggregateType'], Topic> = {
  Purchase: Topic.PURCHASES,
  Payment: Topic.PAYMENTS,
  Customer: Topic.CUSTOMERS,
};

export function topicFor(event: DomainEvent): Topic {
  return TOPIC_BY_AGGREGATE[event.aggregateType];
}

/** What goes on the wire: the event plus its identity and metadata. */
export interface EventEnvelope {
  /** Unique per event: consumers deduplicate on it (delivery is at-least-once). */
  eventId: string;
  type: DomainEventType;
  aggregateType: string;
  aggregateId: string;
  occurredAt: string;
  correlationId: string | null;
  payload: Record<string, unknown>;
}
