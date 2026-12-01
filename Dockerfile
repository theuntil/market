# syntax=docker/dockerfile:1.7
#
# MarketCore — tek imaj, üç servis (admin / gateway / worker).
# Servis, docker-compose.yml içindeki "command" ile seçilir.
#
# Derleme: docker build -t marketcore .
# Çalışma ortamı yalnızca 3 değişken ister: DATABASE_URL, REDIS_URL, MASTER_KEY.
# Tüm API anahtarları ve bağlantı bilgileri panelden girilir.

ARG NODE_VERSION=24

# ---- 1) Bağımlılıklar ----------------------------------------------------------------
FROM node:${NODE_VERSION}-alpine AS deps
RUN apk add --no-cache libc6-compat
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.0.0 --activate
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY server/package.json server/
COPY panel/package.json panel/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

# ---- 2) Derleme ----------------------------------------------------------------------
FROM deps AS build
COPY server server
COPY panel panel
# Panel (Vite) ve sunucu (esbuild) derlenir; ardından sunucunun yalnızca üretim bağımlılıkları ayrı klasöre çıkarılır
RUN pnpm --filter marketcore-panel build \
 && pnpm --filter marketcore-server build \
 && pnpm --filter marketcore-server deploy --prod /out/server

# ---- 3) Çalışma imajı ----------------------------------------------------------------
FROM node:${NODE_VERSION}-alpine AS runtime
# postgresql17-client: günlük yedek için pg_dump (sunucu sürümüyle aynı ana sürüm)
# tini: sinyalleri düzgün iletir; tzdata: saat dilimi hesapları
RUN apk add --no-cache postgresql17-client tini tzdata wget \
 && mkdir -p /data /app \
 && chown -R node:node /data /app
ENV NODE_ENV=production \
    TZ=Europe/Istanbul \
    DATA_DIR=/data \
    PANEL_DIST=/app/panel \
    NODE_OPTIONS=--enable-source-maps
WORKDIR /app/server
COPY --from=build --chown=node:node /out/server/node_modules ./node_modules
COPY --from=build --chown=node:node /src/server/package.json ./package.json
COPY --from=build --chown=node:node /src/server/dist ./dist
COPY --from=build --chown=node:node /src/server/migrations ./migrations
COPY --from=build --chown=node:node /src/panel/dist /app/panel
USER node
VOLUME ["/data"]
EXPOSE 3000 3001
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/admin.js"]
