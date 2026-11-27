# ADR 0016 — Production runtime: image, shutdown, metrics, Cloud Run

- Status: accepted
- Date: 2026-11-26

## Context

The service has to run as several replicas behind a load balancer, be
replaced without dropping requests, tell an orchestrator whether it can take
traffic, and expose what it is doing. It also runs background work (payment
retries, the outbox publisher, the delinquency and reconciliation jobs) in
the same process as the API.

## Decision

### The image

A multi-stage [`Dockerfile`](../../Dockerfile): dependencies (cached on the
lockfile) → TypeScript build → production-only `node_modules` → a runtime
stage on `node:24-alpine` with just `dist/` and those modules: 269 MB, most
of it `node_modules`.

- Runs as the unprivileged `node` user; works with a read-only root
  filesystem (the Kubernetes manifest enforces it).
- `tini` is PID 1, so SIGTERM reaches Node and the graceful shutdown runs.
- The base image is pinned to the patch version; a real pipeline would pin
  the digest too.
- The same image runs the migrations: `node dist/scripts/migrate.js` (ADR
  0003: a release step, never at boot).

### Graceful shutdown

On SIGTERM, in order (`enableShutdownHooks`, Nest 12's close sequence):

1. **Readiness turns 503** for 2 s (Terminus' `gracefulShutdownTimeoutMs`)
   while the server keeps answering: the load balancer stops sending new
   requests before anything closes.
2. **Workers stop** (`beforeApplicationShutdown`): no new pass starts, and the
   one in progress is awaited.
3. **The HTTP server closes** once in-flight requests finish.
4. **Connections close** (`onApplicationShutdown`): the Kafka producer and
   consumer, then the database pool.

Workers used to stop in `onApplicationShutdown`, in the same phase as the
database pool, so a pass could still be running while the pool closed. They
now stop one phase earlier. An e2e test checks step 1: after SIGTERM,
readiness answers 503 while liveness still answers 200. Verified against the
container as well: `docker kill -s TERM` → 503 → exit.

### Metrics

`GET /metrics` in Prometheus format (Micrometer + `/actuator/prometheus` in
Spring), outside `/v1` and the user JWT, protected by `METRICS_TOKEN` as a
bearer token when it is set.

- **HTTP latency** histogram by method, **route template**
  (`/v1/payments/:paymentId`) and status. Raw URLs would put ids into label
  values and create a time series per payment; unknown paths are
  `UNMATCHED`, so scanners cannot create series either.
- **Counters**: processor attempts by outcome (`SUCCEEDED`, `DECLINED`,
  `PROCESSOR_TIMEOUT`...), outbox events published and failed batches.
- **Gauges read from the database at scrape time**: payments in flight by
  status, pending outbox events and the age of the oldest one (it grows while
  the broker is down), blocked customers, unresolved reconciliation items.
  They are the same whichever replica is scraped and survive restarts, which
  in-memory counters would not; each query uses an index or a small table.
- Plus Node's defaults: event loop lag, heap, GC, CPU.

### Cloud Run

[`deploy.yml`](../../.github/workflows/deploy.yml) builds and pushes the image,
runs the migrations as a **Cloud Run Job** and stops if they fail, deploys
the service, and smoke-tests `/health/ready`. GitHub authenticates through
**Workload Identity Federation**, with no service account key stored
anywhere. Secrets come from Secret Manager, and the database is Cloud SQL
over its Unix socket. Setup and tear-down:
[`docs/deploy/cloud-run.md`](../deploy/cloud-run.md).

**The workers need a process that is always running.** Cloud Run normally
scales to zero and throttles CPU outside requests, which would freeze the
retry worker and the publisher between requests. The service therefore runs
with `--min-instances 1 --no-cpu-throttling`. That costs one always-on
instance. At larger scale the split would be an API service that scales to
zero plus a worker deployment (or Cloud Run Jobs triggered by Cloud
Scheduler for the daily jobs). The code allows it as it is, since every
worker can be switched off with its `*_ENABLED` variable.

The [`deploy/k8s`](../../deploy/k8s) manifests show the same on Kubernetes:
a Deployment with startup, liveness and readiness probes (liveness never
checks the database), resource requests and limits, a restricted security
context, a PodDisruptionBudget, an HPA, and the migration Job. They are not
applied anywhere.

## Consequences

- One image for the API, the migration job and one-off scripts.
- Deploys are manual (`workflow_dispatch`) because the cloud resources exist
  only for demos. Making it continuous is a trigger change.
- Not done: tracing (OpenTelemetry would follow the correlation id), alert
  rules, and dashboards.

## Alternatives considered

- **Migrations at boot** — every replica races to migrate, and a slow
  migration fails the startup probe (ADR 0003).
- **Distroless runtime** — smaller and without a shell, but harder to debug
  for a learning project. Alpine with a non-root user and a read-only root
  filesystem is a reasonable middle ground.
- **Push-based metrics (OTLP)** — a good fit with an OpenTelemetry
  collector; Prometheus pull is simpler to show and to scrape locally.
