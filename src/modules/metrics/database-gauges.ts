import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Gauge } from 'prom-client';
import { DataSource } from 'typeorm';
import { Metrics } from './metrics.js';

/**
 * Business state read from the database at scrape time. Unlike counters
 * kept in memory, these are the same whichever replica is scraped and
 * survive restarts. Each query is backed by an index (or a small table) so
 * a scrape stays cheap; a failing query reports no value rather than
 * failing the whole scrape.
 */
@Injectable()
export class DatabaseGauges implements OnModuleInit {
  private readonly logger = new Logger(DatabaseGauges.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly metrics: Metrics,
  ) {}

  onModuleInit(): void {
    const registers = [this.metrics.registry];
    const gauge = (
      name: string,
      help: string,
      read: (
        set: (value: number, labels?: Record<string, string>) => void,
      ) => Promise<void>,
      labelNames: string[] = [],
    ) =>
      new Gauge({
        name,
        help,
        labelNames,
        registers,
        collect: async function (this: Gauge) {
          this.reset();
          try {
            await read((value, labels) =>
              labels ? this.set(labels, value) : this.set(value),
            );
          } catch (error) {
            logger.warn({ err: error, metric: name }, 'Metric not collected');
          }
        },
      });
    const logger = this.logger;
    const query = <T>(sql: string) => this.dataSource.query<T[]>(sql);

    gauge(
      'bnpl_payments_in_flight',
      'Payments still being attempted, by status',
      async (set) => {
        for (const status of ['CREATED', 'PROCESSING', 'REQUIRES_RETRY']) {
          set(0, { status });
        }
        const rows = await query<{ status: string; n: string }>(
          `SELECT status, count(*) AS n FROM payments
            WHERE status IN ('CREATED', 'PROCESSING', 'REQUIRES_RETRY')
            GROUP BY status`,
        );
        for (const row of rows) set(Number(row.n), { status: row.status });
      },
      ['status'],
    );

    gauge(
      'bnpl_outbox_pending_events',
      'Domain events not yet published',
      async (set) => {
        const [row] = await query<{ n: string }>(
          'SELECT count(*) AS n FROM outbox_events WHERE published_at IS NULL',
        );
        set(Number(row.n));
      },
    );

    gauge(
      'bnpl_outbox_oldest_pending_age_seconds',
      'Age of the oldest unpublished event: grows while the broker is down',
      async (set) => {
        const [row] = await query<{ age: string | null }>(
          `SELECT EXTRACT(EPOCH FROM now() - min(occurred_at)) AS age
             FROM outbox_events WHERE published_at IS NULL`,
        );
        set(Number(row.age ?? 0));
      },
    );

    gauge(
      'bnpl_customers_blocked',
      'Customers currently blocked',
      async (set) => {
        const [row] = await query<{ n: string }>(
          `SELECT count(*) AS n FROM customers WHERE status = 'BLOCKED'`,
        );
        set(Number(row.n));
      },
    );

    gauge(
      'bnpl_reconciliation_unresolved_items',
      'Discrepancies waiting for a person, in the latest completed run',
      async (set) => {
        const [row] = await query<{ n: string }>(
          `SELECT count(*) AS n FROM reconciliation_items
            WHERE resolved = false AND run_id = (
              SELECT id FROM reconciliation_runs
               WHERE status = 'COMPLETED' ORDER BY id DESC LIMIT 1)`,
        );
        set(Number(row.n));
      },
    );
  }
}
