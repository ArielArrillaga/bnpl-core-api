import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';
import {
  DISCREPANCY_TYPES,
  type DiscrepancyType,
} from '../domain/reconciliation.js';
import type { ReconciliationItemEntity } from '../infrastructure/reconciliation-item.entity.js';
import {
  RECONCILIATION_RUN_STATUSES,
  type ReconciliationRunEntity,
  type ReconciliationRunStatus,
} from '../infrastructure/reconciliation-run.entity.js';

export class RunReconciliationRequest {
  /** The business day to reconcile (America/Caracas). Defaults to yesterday. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'businessDate must be YYYY-MM-DD',
  })
  @ApiProperty({ required: false, example: '2026-11-25' })
  businessDate?: string;
}

export class ReconciliationRunResponse {
  id: string;
  businessDate: string;
  @ApiProperty({ enum: RECONCILIATION_RUN_STATUSES })
  status: ReconciliationRunStatus;
  startedAt: Date;
  finishedAt: Date | null;
  processorTransactions: number;
  paymentsSucceeded: number;
  matched: number;
  /** Still being retried: not a discrepancy yet. */
  inFlight: number;
  discrepancies: number;
  autoResolved: number;
  error: string | null;

  static from(run: ReconciliationRunEntity): ReconciliationRunResponse {
    return Object.assign(new ReconciliationRunResponse(), {
      id: run.id,
      businessDate: run.businessDate,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      processorTransactions: run.processorTransactions,
      paymentsSucceeded: run.paymentsSucceeded,
      matched: run.matched,
      inFlight: run.inFlight,
      discrepancies: run.discrepancies,
      autoResolved: run.autoResolved,
      error: run.error,
    });
  }
}

export class ReconciliationItemResponse {
  id: string;
  @ApiProperty({ enum: DISCREPANCY_TYPES })
  type: DiscrepancyType;
  reference: string;
  paymentId: string | null;
  processorReference: string | null;
  details: object;
  resolved: boolean;
  @ApiProperty({
    nullable: true,
    enum: ['PAYMENT_APPLIED', 'ALREADY_RESOLVED'],
  })
  resolution: string | null;
  resolvedAt: Date | null;

  static from(item: ReconciliationItemEntity): ReconciliationItemResponse {
    return Object.assign(new ReconciliationItemResponse(), {
      id: item.id,
      type: item.type,
      reference: item.reference,
      paymentId: item.paymentId,
      processorReference: item.processorReference,
      details: item.details,
      resolved: item.resolved,
      resolution: item.resolution,
      resolvedAt: item.resolvedAt,
    });
  }
}
