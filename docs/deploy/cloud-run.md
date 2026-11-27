# Deploying to Cloud Run + Cloud SQL

How this service runs on Google Cloud: Cloud Run for the API, Cloud SQL for
PostgreSQL, Secret Manager for secrets, Artifact Registry for the image, and
GitHub Actions deploying through Workload Identity Federation (no JSON keys).
The design decisions are in [ADR 0016](../adr/0016-production-runtime.md).

> **Cost.** Cloud SQL bills while it exists, and the service keeps one
> instance warm for its workers. Create everything for a demo and **delete it
> afterwards** ([Tear down](#tear-down)).

## One-time setup

```bash
PROJECT_ID=my-project
REGION=us-central1
GITHUB_REPO=owner/bnpl-core-api
gcloud config set project "$PROJECT_ID"

gcloud services enable run.googleapis.com sqladmin.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com \
  iamcredentials.googleapis.com sts.googleapis.com
```

### Database

```bash
gcloud sql instances create bnpl-pg --database-version=POSTGRES_17 \
  --edition=ENTERPRISE --tier=db-f1-micro --region="$REGION" \
  --storage-size=10 --no-backup
gcloud sql databases create bnpl --instance=bnpl-pg
DB_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=')
gcloud sql users create bnpl --instance=bnpl-pg --password="$DB_PASSWORD"
```

Cloud Run reaches Cloud SQL through a Unix socket under `/cloudsql`. `pg`
takes the socket directory from the `host` query parameter (the `localhost`
before it only satisfies URL validation):

```
postgres://bnpl:PASSWORD@localhost/bnpl?host=/cloudsql/PROJECT:REGION:bnpl-pg
```

### Secrets

```bash
printf 'postgres://bnpl:%s@localhost/bnpl?host=/cloudsql/%s:%s:bnpl-pg' \
  "$DB_PASSWORD" "$PROJECT_ID" "$REGION" \
  | gcloud secrets create bnpl-database-url --data-file=-
openssl rand -base64 32 | tr -d '\n' | gcloud secrets create bnpl-jwt-access-secret --data-file=-
openssl rand -hex 24 | tr -d '\n' | gcloud secrets create bnpl-metrics-token --data-file=-
```

### Image registry and service accounts

```bash
gcloud artifacts repositories create bnpl --repository-format=docker --location="$REGION"

# What the service and the migration job run as: Cloud SQL and the secrets, nothing else.
gcloud iam service-accounts create bnpl-runtime
RUNTIME="bnpl-runtime@${PROJECT_ID}.iam.gserviceaccount.com"
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$RUNTIME" --role=roles/cloudsql.client
for s in bnpl-database-url bnpl-jwt-access-secret bnpl-metrics-token; do
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$RUNTIME" --role=roles/secretmanager.secretAccessor
done

# What GitHub Actions deploys as.
gcloud iam service-accounts create bnpl-deployer
DEPLOYER="bnpl-deployer@${PROJECT_ID}.iam.gserviceaccount.com"
for role in roles/run.admin roles/artifactregistry.writer; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$DEPLOYER" --role="$role"
done
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME" \
  --member="serviceAccount:$DEPLOYER" --role=roles/iam.serviceAccountUser
```

### Workload Identity Federation (GitHub → GCP, no keys)

```bash
gcloud iam workload-identity-pools create github --location=global
gcloud iam workload-identity-pools providers create-oidc github \
  --location=global --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping=google.subject=assertion.sub,attribute.repository=assertion.repository \
  --attribute-condition="assertion.repository == '${GITHUB_REPO}'"

POOL=$(gcloud iam workload-identity-pools describe github --location=global --format='value(name)')
gcloud iam service-accounts add-iam-policy-binding "$DEPLOYER" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/${POOL}/attribute.repository/${GITHUB_REPO}"
```

Only workflows of that one repository can impersonate the deployer, and they
get credentials valid for an hour.

### GitHub repository variables

| Variable | Value |
| --- | --- |
| `GCP_PROJECT_ID` | the project id |
| `GCP_REGION` | e.g. `us-central1` |
| `GCP_CLOUDSQL_INSTANCE` | `PROJECT:REGION:bnpl-pg` |
| `GCP_WIF_PROVIDER` | `projects/NUMBER/locations/global/workloadIdentityPools/github/providers/github` |
| `GCP_DEPLOY_SERVICE_ACCOUNT` | `bnpl-deployer@PROJECT.iam.gserviceaccount.com` |

Then run **Actions → Deploy to Cloud Run → Run workflow**. It builds the
image, runs the migrations as a Cloud Run Job, deploys the service and
checks `/health/ready`. Swagger is at `<service URL>/docs`.

To seed the demo accounts once, run the seed as a one-off job with the same
image (`node dist/seeds/seed.js` with `NODE_ENV=test`: the seed refuses to run
in production, and `development` would ask for the pretty-printer, a dev
dependency the image does not ship).

## Tear down

```bash
gcloud run services delete bnpl-core-api --region="$REGION" --quiet
gcloud run jobs delete bnpl-migrate --region="$REGION" --quiet
gcloud sql instances delete bnpl-pg --quiet
gcloud artifacts repositories delete bnpl --location="$REGION" --quiet
for s in bnpl-database-url bnpl-jwt-access-secret bnpl-metrics-token; do
  gcloud secrets delete "$s" --quiet
done
```

## Without Kafka

Cloud Run has no managed Kafka in this setup, so `KAFKA_BROKERS` stays
empty: events are still written to the outbox and wait there (the
`bnpl_outbox_pending_events` metric shows them). Pointing `KAFKA_BROKERS` at
a managed cluster (Confluent Cloud, Redpanda Cloud, Google Managed Service
for Apache Kafka) is the only change needed to publish them.
