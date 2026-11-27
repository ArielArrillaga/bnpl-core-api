import { Injectable } from '@nestjs/common';
import {
  collectDefaultMetrics,
  Counter,
  Histogram,
  Registry,
} from 'prom-client';

/**
 * The app's Prometheus registry and the metrics recorded in code
 * (Spring: Micrometer's MeterRegistry). Gauges derived from the database
 * live in {@link DatabaseGauges}.
 *
 * Labels are bounded on purpose: a route template, never a raw URL; an
 * outcome code, never an id. Every distinct label set is a time series.
 */
@Injectable()
export class Metrics {
  readonly registry = new Registry();

  readonly httpRequestDuration = new Histogram({
    name: 'bnpl_http_request_duration_seconds',
    help: 'HTTP request duration, by route template and status code',
    labelNames: ['method', 'route', 'status_code'] as const,
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [this.registry],
  });

  readonly paymentAttempts = new Counter({
    name: 'bnpl_payment_attempts_total',
    help: 'Attempts against the payment processor, by outcome',
    labelNames: ['outcome'] as const,
    registers: [this.registry],
  });

  readonly outboxPublished = new Counter({
    name: 'bnpl_outbox_events_published_total',
    help: 'Domain events published to the broker',
    registers: [this.registry],
  });

  readonly outboxPublishFailures = new Counter({
    name: 'bnpl_outbox_publish_failures_total',
    help: 'Outbox batches the broker did not accept',
    registers: [this.registry],
  });

  constructor() {
    // Event loop lag, heap, GC, CPU, file descriptors...
    collectDefaultMetrics({ register: this.registry });
  }
}
