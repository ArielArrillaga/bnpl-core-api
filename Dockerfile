# syntax=docker/dockerfile:1

# Pin the exact patch (and, in a real pipeline, the digest): a base image that
# changes under the same tag makes builds unreproducible.
ARG NODE_IMAGE=node:24.22.3-alpine3.24

# ── deps: every dependency, cached until the lockfile changes ───────────────────
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# husky's "prepare" script is for developer machines, not images.
ENV HUSKY=0
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

# ── build: compile TypeScript ─────────────────────────────────────────────────
FROM deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN pnpm build

# ── prod-deps: runtime dependencies only ──────────────────────────────────────
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
ENV HUSKY=0
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod --ignore-scripts

# ── runtime: compiled code + production node_modules, nothing else ────────────
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    # Heap sized to the container (Cloud Run / Kubernetes memory limit).
    NODE_OPTIONS=--max-old-space-size=384

# tini as PID 1: forwards SIGTERM to Node and reaps zombies, so the graceful
# shutdown (readiness 503, drain, close) actually runs.
RUN apk add --no-cache tini

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./

# The official image's unprivileged user.
USER node
EXPOSE 8080

# For docker run / compose. Cloud Run and Kubernetes use their own probes
# (/health/live, /health/ready) and ignore this.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health/live" > /dev/null || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
# Migrations, as a separate job with the same image:
#   docker run --rm -e DATABASE_URL=... bnpl-core-api node dist/scripts/migrate.js
