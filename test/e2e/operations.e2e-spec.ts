import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { FixedClock } from '../../src/common/clock/clock.js';
import {
  ProcessorOutcome,
  ScriptedOutcomePolicy,
} from '../../src/modules/payment-processor-sim/outcome-policy.js';
import { activeMerchant, customerWithCredit } from '../helpers/fixtures.js';
import { createMigratedTestApp } from '../helpers/test-app.js';

/** The value of one sample in Prometheus text format, or undefined. */
function sample(text: string, name: string, labels = ''): number | undefined {
  const line = text
    .split('\n')
    .find((l) => l.startsWith(`${name}${labels ? `{${labels}}` : ''} `));
  return line === undefined ? undefined : Number(line.split(' ').at(-1));
}

describe('Operations: metrics and graceful shutdown (e2e)', () => {
  let app: NestExpressApplication;
  const processor = new ScriptedOutcomePolicy();
  const clock = new FixedClock(new Date('2026-11-25T15:00:00Z'));
  const http = () => request(app.getHttpServer());
  const scrape = async () => (await http().get('/metrics').expect(200)).text;

  beforeAll(async () => {
    app = await createMigratedTestApp({ clock, processorOutcomes: processor });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('serves Prometheus metrics outside /v1, with process metrics', async () => {
    const res = await http().get('/metrics').expect(200);
    expect(res.headers['content-type']).toMatch(
      /^text\/plain; version=0\.0\.4/,
    );
    expect(res.text).toContain('process_cpu_seconds_total');
    expect(res.text).toContain('nodejs_eventloop_lag_seconds');
    await http().get('/v1/metrics').expect(404);
  });

  it('times requests by route template: no ids, no unknown paths as labels', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const merchantId = (await activeMerchant(app)).merchantId;
    await http()
      .post('/v1/purchases')
      .auth(customer.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({ merchantId, totalCents: 10_000, installmentsCount: 3 })
      .expect(201);
    const missing = randomUUID();
    await http()
      .get(`/v1/payments/${missing}`)
      .auth(customer.accessToken, { type: 'bearer' })
      .expect(404);
    await http().get('/wp-login.php').expect(404);

    const text = await scrape();
    expect(
      sample(
        text,
        'bnpl_http_request_duration_seconds_count',
        'method="POST",route="/v1/purchases",status_code="201"',
      ),
    ).toBe(1);
    expect(
      sample(
        text,
        'bnpl_http_request_duration_seconds_count',
        'method="GET",route="/v1/payments/:paymentId",status_code="404"',
      ),
    ).toBe(1);
    expect(text).toContain('route="UNMATCHED"');
    expect(text).not.toContain(missing);
    expect(text).not.toContain('wp-login');
    expect(text).not.toContain('route="/health');
  });

  it('counts processor attempts by outcome and reads business gauges from the database', async () => {
    const customer = await customerWithCredit(app, 100_000);
    const merchantId = (await activeMerchant(app)).merchantId;
    await http()
      .post('/v1/purchases')
      .auth(customer.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({ merchantId, totalCents: 10_000, installmentsCount: 3 })
      .expect(201);
    processor.queue(ProcessorOutcome.UNAVAILABLE);
    await http()
      .post('/v1/payments')
      .auth(customer.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({ amountCents: 2500 })
      .expect(202);

    const text = await scrape();
    expect(
      sample(
        text,
        'bnpl_payment_attempts_total',
        'outcome="PROCESSOR_UNAVAILABLE"',
      ),
    ).toBe(1);
    expect(
      sample(text, 'bnpl_payments_in_flight', 'status="REQUIRES_RETRY"'),
    ).toBe(1);
    expect(sample(text, 'bnpl_payments_in_flight', 'status="PROCESSING"')).toBe(
      0,
    );
    // No broker in tests: both purchases' events wait in the outbox.
    expect(sample(text, 'bnpl_outbox_pending_events')).toBeGreaterThanOrEqual(
      2,
    );
    expect(sample(text, 'bnpl_customers_blocked')).toBe(0);
    expect(sample(text, 'bnpl_reconciliation_unresolved_items')).toBe(0);
  });

  it('on shutdown, readiness fails first while requests are still served', async () => {
    // What enableShutdownHooks() does when Cloud Run or Kubernetes sends
    // SIGTERM (a real signal would also be re-raised and kill the test runner).
    // The signal parameter exists at runtime but not in the public typings.
    const close = app.close.bind(app) as (signal?: string) => Promise<void>;
    const closing = close('SIGTERM');
    // Terminus holds the shutdown for its grace period: the load balancer
    // sees "not ready" and stops routing before the server closes.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const ready = await http().get('/health/ready');
    expect(ready.status).toBe(503);
    await http().get('/health/live').expect(200);

    await closing;
    app = undefined as never;
  });
});
