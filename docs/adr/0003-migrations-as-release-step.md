# ADR 0003 — Schema changes only through migrations, run as a release step

- Status: accepted
- Date: 2026-11-25

## Context

The service will run with several replicas (Cloud Run / Kubernetes). If each
replica migrated at boot, replicas would race on the schema, and a failed
migration would put every new instance into a crash loop.

## Decision

- TypeORM `synchronize` is off in every environment; every change is a
  reviewed migration in `src/migrations`.
- Migrations run as a separate step before the new version takes traffic
  (`pnpm migration:run` locally; a Cloud Run Job / Kubernetes Job in deploys),
  never from the app at startup (`migrationsRun: false`).
- `GET /health/ready` reports `down` while migrations shipped with the code
  are still pending, so an instance never serves traffic against an old schema.
- The app and the CLI build their DataSource from the same function
  (`buildDataSourceOptions`), so both use the same settings.

## Consequences

- Deploys have two steps (migrate, then roll out). Migrations must stay
  backward compatible with the previous app version during the rollout
  (expand/contract).
- The e2e suite applies migrations exactly as a release does and checks that
  readiness goes from 503 to 200.

## Alternatives considered

- **`migrationsRun: true`** — one fewer step, but concurrent replicas race on
  the schema and boot gets slower.
- **`synchronize: true`** — can silently drop columns and data; unacceptable
  for financial records.
