# One image per app: docker build --target <api|worker|wa-gateway|web|web-coolify|web-coolify-dev> .
FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile
RUN pnpm turbo run build --filter=@superbaileys/api --filter=@superbaileys/worker --filter=@superbaileys/wa-gateway --filter=@superbaileys/web
RUN pnpm deploy --legacy --filter=@superbaileys/api --prod /out/api \
 && pnpm deploy --legacy --filter=@superbaileys/worker --prod /out/worker \
 && pnpm deploy --legacy --filter=@superbaileys/wa-gateway --prod /out/wa-gateway

FROM node:24-slim AS node-app
ENV NODE_ENV=production HEALTH_PATH=/health
WORKDIR /app
# Healthcheck for Coolify's rolling updates and plain Docker; each app sets PORT (and web HEALTH_PATH).
COPY infra/healthcheck.mjs /healthcheck.mjs
HEALTHCHECK --interval=5s --timeout=4s --start-period=5s --retries=30 CMD ["node", "/healthcheck.mjs"]
USER node

FROM node-app AS api
# ffmpeg converts voice notes to OGG/Opus and audio to MP4 for Safari (AD-021)
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
USER node
COPY --from=build --chown=node /out/api/node_modules ./node_modules
COPY --from=build --chown=node /repo/apps/api/dist ./dist
COPY --from=build --chown=node /repo/apps/api/package.json ./
ENV MIGRATIONS_DIR=/app/dist/migrations PORT=3001
EXPOSE 3001
CMD ["node", "dist/main.js"]
# The version that a compiled install shows (AD-129). Last, so no cached layer depends on it.
ARG APP_VERSION
ENV APP_VERSION=$APP_VERSION

FROM node-app AS worker
# ffmpeg converts audio to MP3 for providers that refuse Ogg/Opus transcriptions (AD-056)
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
USER node
COPY --from=build --chown=node /out/worker/node_modules ./node_modules
COPY --from=build --chown=node /repo/apps/worker/dist ./dist
COPY --from=build --chown=node /repo/apps/worker/package.json ./
ENV PORT=3002
CMD ["node", "dist/main.js"]
ARG APP_VERSION
ENV APP_VERSION=$APP_VERSION

FROM node-app AS wa-gateway
COPY --from=build --chown=node /out/wa-gateway/node_modules ./node_modules
COPY --from=build --chown=node /repo/apps/wa-gateway/dist ./dist
COPY --from=build --chown=node /repo/apps/wa-gateway/package.json ./
ENV PORT=3003
CMD ["node", "dist/main.js"]
ARG APP_VERSION
ENV APP_VERSION=$APP_VERSION

FROM node-app AS web
COPY --from=build --chown=node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node /repo/apps/web/.next/static ./apps/web/.next/static
ENV PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1 HEALTH_PATH=/status
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
ARG APP_VERSION
ENV APP_VERSION=$APP_VERSION

# web on Coolify (AD-070): the address of a flow's webhook carries its secret in the path, so these
# Traefik routes keep `/api/hooks/` out of the proxy's access log, on every host. Coolify's own
# labels, one route per domain, serve everything else. Only Coolify builds this target: in a plain
# `web` image the extra Traefik service would break a setup whose routes name no service.
FROM web AS web-coolify
LABEL traefik.http.services.superbaileys-hooks.loadbalancer.server.port="3000" \
  traefik.http.routers.superbaileys-hooks.rule="PathRegexp(`^/api/hooks/[0-9a-fA-F-]{36}/`)" \
  traefik.http.routers.superbaileys-hooks.priority="100000" \
  traefik.http.routers.superbaileys-hooks.entrypoints="https" \
  traefik.http.routers.superbaileys-hooks.tls="true" \
  traefik.http.routers.superbaileys-hooks.service="superbaileys-hooks" \
  traefik.http.routers.superbaileys-hooks.observability.accesslogs="false" \
  traefik.http.middlewares.superbaileys-hooks-https.redirectscheme.scheme="https" \
  traefik.http.routers.superbaileys-hooks-http.rule="PathRegexp(`^/api/hooks/[0-9a-fA-F-]{36}/`)" \
  traefik.http.routers.superbaileys-hooks-http.priority="100000" \
  traefik.http.routers.superbaileys-hooks-http.entrypoints="http" \
  traefik.http.routers.superbaileys-hooks-http.middlewares="superbaileys-hooks-https" \
  traefik.http.routers.superbaileys-hooks-http.service="superbaileys-hooks" \
  traefik.http.routers.superbaileys-hooks-http.observability.accesslogs="false"

# web of the dev environment on the same Coolify server (AD-085). Traefik joins routers and services of
# the same name from different containers, and the routes above match every host, so dev has its own
# names, only its own hosts and a higher priority. Never build dev from `web-coolify`.
FROM web AS web-coolify-dev
# One more dev host, on another domain: a build variable of the dev web app in Coolify.
ARG DEV_EXTRA_HOST=panel-dev.invalid
LABEL traefik.http.services.superbaileys-dev-hooks.loadbalancer.server.port="3000" \
  traefik.http.routers.superbaileys-dev-hooks.rule="(Host(`superbaileys-dev.criadordetecnologia.com.br`) || Host(`painel-dev.criadordetecnologia.com.br`) || Host(`${DEV_EXTRA_HOST}`)) && PathRegexp(`^/api/hooks/[0-9a-fA-F-]{36}/`)" \
  traefik.http.routers.superbaileys-dev-hooks.priority="200000" \
  traefik.http.routers.superbaileys-dev-hooks.entrypoints="https" \
  traefik.http.routers.superbaileys-dev-hooks.tls="true" \
  traefik.http.routers.superbaileys-dev-hooks.service="superbaileys-dev-hooks" \
  traefik.http.routers.superbaileys-dev-hooks.observability.accesslogs="false" \
  traefik.http.middlewares.superbaileys-dev-hooks-https.redirectscheme.scheme="https" \
  traefik.http.routers.superbaileys-dev-hooks-http.rule="(Host(`superbaileys-dev.criadordetecnologia.com.br`) || Host(`painel-dev.criadordetecnologia.com.br`) || Host(`${DEV_EXTRA_HOST}`)) && PathRegexp(`^/api/hooks/[0-9a-fA-F-]{36}/`)" \
  traefik.http.routers.superbaileys-dev-hooks-http.priority="200000" \
  traefik.http.routers.superbaileys-dev-hooks-http.entrypoints="http" \
  traefik.http.routers.superbaileys-dev-hooks-http.middlewares="superbaileys-dev-hooks-https" \
  traefik.http.routers.superbaileys-dev-hooks-http.service="superbaileys-dev-hooks" \
  traefik.http.routers.superbaileys-dev-hooks-http.observability.accesslogs="false"
