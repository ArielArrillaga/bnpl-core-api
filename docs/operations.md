# Operations

**Image.** `docker build -t bnpl-core-api .`: a multi-stage build that ends
in `node:24-alpine` with only `dist/` and production dependencies (269 MB).
It runs as the unprivileged `node` user with `tini` as PID 1, and works on a
read-only root filesystem. The same image runs the migrations as a separate
job: `node dist/scripts/migrate.js`. To run it locally the way it runs in the
cloud (the migration job first, then the app on <http://localhost:8081>):

```bash
JWT_ACCESS_SECRET=$(openssl rand -base64 32) docker compose --profile app up -d --build
```

**Graceful shutdown.** On SIGTERM, readiness turns `503` for 2 s while
requests are still served, so the load balancer stops routing first. Then the
workers finish their current pass, the HTTP server closes after in-flight
requests, and finally the Kafka clients and the database pool close.

**Metrics** (`GET /metrics`, Prometheus):

| Metric | What it tells |
| --- | --- |
| `bnpl_http_request_duration_seconds` | Latency by method, route template (`/v1/payments/:paymentId`, never raw URLs) and status |
| `bnpl_payment_attempts_total{outcome}` | Processor attempts: `SUCCEEDED`, `DECLINED`, `PROCESSOR_TIMEOUT`, `PROCESSOR_UNAVAILABLE`... |
| `bnpl_payments_in_flight{status}` | Payments still being attempted (from the database) |
| `bnpl_outbox_pending_events`, `bnpl_outbox_oldest_pending_age_seconds` | Events not yet published, and for how long: grows while the broker is down |
| `bnpl_outbox_events_published_total`, `bnpl_outbox_publish_failures_total` | The publisher's throughput and failures |
| `bnpl_customers_blocked`, `bnpl_reconciliation_unresolved_items` | Business state worth an alert |
| `process_*`, `nodejs_*` | Event loop lag, heap, GC, CPU |

Gauges are read from the database at scrape time, so they agree whichever
replica answers.

**Cloud Run + Cloud SQL.** A manual GitHub Actions workflow
([`deploy.yml`](../.github/workflows/deploy.yml)) builds and pushes the image,
runs the migrations as a Cloud Run Job (and stops if they fail), deploys,
and smoke-tests readiness. It authenticates with Workload Identity
Federation, so no keys are stored, and reads secrets from Secret Manager.
Step-by-step setup and tear-down:
[`docs/deploy/cloud-run.md`](deploy/cloud-run.md). **Kubernetes**
manifests live in [`deploy/k8s`](../deploy/k8s): probes, resources, a
restricted security context, HPA, PDB and the migration Job. Decisions:
[ADR 0016](adr/0016-production-runtime.md).
