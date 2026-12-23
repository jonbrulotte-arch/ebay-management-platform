# One image for both services: `web` (Next.js on $PORT) and `worker` (pg-boss jobs).
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc* ./
COPY apps/relay/package.json apps/relay/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/auth/package.json packages/auth/
COPY packages/backup/package.json packages/backup/
COPY packages/config/package.json packages/config/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/ebay/package.json packages/ebay/
COPY packages/inventory/package.json packages/inventory/
COPY packages/mail/package.json packages/mail/
COPY packages/offers/package.json packages/offers/
COPY packages/ops/package.json packages/ops/
COPY packages/insights/package.json packages/insights/
COPY packages/updates/package.json packages/updates/
COPY packages/onboarding/package.json packages/onboarding/
COPY packages/payouts/package.json packages/payouts/
COPY packages/salsify/package.json packages/salsify/
# The Cloudflare relay Worker (apps/relay) is deployed with wrangler, not run on the server.
RUN pnpm install --frozen-lockfile --filter '!@emp/relay'
COPY . .
# DATABASE_URL is only needed to satisfy env validation at build time; no connection is made.
RUN DATABASE_URL=postgres://build:build@localhost:5432/build pnpm --filter @emp/web build

# Runtime calls next/tsx directly (no pnpm/corepack), so it needs no network access to start.
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
# PostgreSQL 16 client tools (pg_dump / pg_restore / psql) for backups, from the PostgreSQL apt
# repository: Debian bookworm's own are version 15, which cannot dump a 16 server.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-16 \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
RUN groupadd --system app && useradd --system --gid app --home /app app \
 && install -d -o app -g app -m 700 /backups
COPY --from=build --chown=app:app /app /app
USER app
WORKDIR /app/apps/web
EXPOSE 8022
# Overridden per service in deploy/docker-compose.yml
CMD ["node_modules/.bin/next", "start", "-p", "8022", "-H", "0.0.0.0"]
