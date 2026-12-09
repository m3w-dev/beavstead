# syntax=docker/dockerfile:1

# One image, two entrypoints: `node server.js` serves HTTP, `node dist/worker.js`
# runs the worker. The worker command is supplied by compose (or `docker run`);
# there is deliberately no second image.
#
# All stages use the same glibc Node slim image so the pnpm store, native
# optional dependencies, and the standalone server agree on libc. The
# `ARG NODE_VERSION=24-slim` base image pins the Node 24 line; `engines.node`
# (`>=24`) only sets the floor.
ARG NODE_VERSION=24-slim

# Base: pnpm via corepack. `packageManager` in package.json pins pnpm@10.33.2,
# so corepack resolves exactly that version.
FROM node:${NODE_VERSION} AS base
WORKDIR /app
RUN corepack enable pnpm

# Production dependencies only, installed against the lockfile. The pnpm store
# lives on a BuildKit cache mount so rebuilds reuse downloads; the resulting
# node_modules (hard links, plus copies where the cache mount crosses a
# filesystem boundary) stays in the stage.
FROM base AS deps
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir=/pnpm/store

# Build both artifacts from one dependency tree. NODE_ENV=production is set
# after dependencies are installed so devDependencies (next, esbuild,
# typescript) are still present.
FROM base AS builder
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# `.next/static` may not exist when the app ships no static assets; the runner
# COPY below would fail on a missing directory, so create it unconditionally.
RUN pnpm build && pnpm build:worker && mkdir -p .next/static

# Runner: runtime files only. No source, tests, dev dependencies, or .env.
FROM node:${NODE_VERSION} AS runner
WORKDIR /app
# The standalone server.js falls back to the framework default port when PORT
# is unset; PORT is therefore mandatory here, not cosmetic.
ENV NODE_ENV=production \
    PORT=8347 \
    HOSTNAME=0.0.0.0

COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/dist ./dist

USER node
EXPOSE 8347

# node:*-slim has no curl/wget; use Node's global fetch. Interval/start period
# tolerate a slow cold start of the Next standalone server.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/healthz').then((res) => process.exit(res.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
