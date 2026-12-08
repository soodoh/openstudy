# syntax=docker/dockerfile:1.7

# OpenStudy multi-stage Bun container image
#
# Runtime contract:
# - Base image: oven/bun:1-slim (glibc)
# - Non-root numeric UID/GID: 1000:1000 (built-in `bun` user/group)
# - Single local data volume mount path: /data (OPENSTUDY_DATA_DIR=/data)
#   - Named local Docker volumes inherit 1000:1000 (0750) ownership on first mount.
#   - Local host bind mounts must be pre-created and chowned to 1000:1000 before startup.
#   - No root entrypoint, no implicit runtime chown, and no writable ephemeral fallback.
# - Startup: `apps/web/scripts/start.ts` validates config and read-only secret files
#   fail-closed, runs programmatic Drizzle forward `migrate()` when AUTO_MIGRATE=true
#   (default), and launches the built Nitro Bun server (`.output/server/index.mjs`).
# - Offline maintenance CLIs inside the container:
#   - `bun run db:migrate` (for manual migrations with AUTO_MIGRATE=false)
#   - `bun run admin ...` (host-only Instance Admin bootstrap and management)

FROM oven/bun:1-slim AS base
WORKDIR /app

# Stage 1: Prune the Turborepo monorepo to `openstudy` (`apps/web`) and its internal deps.
# Excludes `apps/landing` and `apps/e2e`.
FROM base AS pruner
COPY package.json ./
RUN TURBO_VERSION=$(bun -e 'console.log(require("./package.json").devDependencies.turbo)') \
  && bun add --global --exact "turbo@${TURBO_VERSION}"
COPY . .
RUN turbo prune openstudy --docker

# Stage 2: Install full pruned workspace dependencies and build the Nitro Bun bundle.
FROM base AS builder
COPY --from=pruner /app/out/json/ .
RUN bun install --frozen-lockfile --ignore-scripts
COPY --from=pruner /app/out/full/ .
RUN bun run --cwd apps/web build

# Stage 3: Install production-only dependencies for the pruned workspace.
FROM base AS prod-deps
COPY --from=pruner /app/out/json/ .
RUN bun install --frozen-lockfile --ignore-scripts --production

# Stage 4: Assemble the minimal runtime payload without test files, test stubs, or tooling.
FROM base AS assembler
WORKDIR /staging

COPY --from=prod-deps /app/package.json ./package.json
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/web/package.json ./apps/web/package.json
COPY --from=prod-deps /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=prod-deps /app/packages ./packages

COPY --from=builder /app/apps/web/.output ./apps/web/.output
COPY --from=builder /app/apps/web/scripts/start.ts ./apps/web/scripts/start.ts
COPY --from=builder /app/apps/web/scripts/db-migrate.ts ./apps/web/scripts/db-migrate.ts
COPY --from=builder /app/apps/web/scripts/admin.ts ./apps/web/scripts/admin.ts
COPY --from=builder /app/apps/web/src/server ./apps/web/src/server
# Startup runs src/server from source, and it imports shared modules from these directories.
COPY --from=builder /app/apps/web/src/lib ./apps/web/src/lib
COPY --from=builder /app/apps/web/src/offline ./apps/web/src/offline

COPY --from=builder /app/packages/db/drizzle ./packages/db/drizzle
COPY --from=builder /app/packages/db/src ./packages/db/src
COPY --from=builder /app/packages/domain/src ./packages/domain/src
COPY --from=builder /app/packages/scheduler/src ./packages/scheduler/src
COPY --from=builder /app/packages/card-runtime/src ./packages/card-runtime/src
COPY --from=builder /app/packages/anki-interop/src ./packages/anki-interop/src
COPY --from=builder /app/packages/ui/src ./packages/ui/src

RUN find /staging/apps /staging/packages -type f \
    \( -name '*.test.ts' -o -name '*.test.tsx' -o -name '*.spec.ts' -o -name '*.spec.tsx' \
       -o -name '*.story.ts' -o -name '*.story.tsx' -o -name 'oidc-test-stub.ts' \
       -o -name 'test-tls.ts' -o -name 'test-helpers.ts' \) \
    -delete

# Stage 5: Final lean, non-root runtime image.
FROM oven/bun:1-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    OPENSTUDY_DATA_DIR=/data \
    AUTO_MIGRATE=true

# Pre-create the single documented local data mount point owned by UID/GID 1000:1000 so fresh
# named Docker volumes inherit correct permissions without a root entrypoint or runtime chown.
RUN install -d -o 1000 -g 1000 -m 0750 /data

# Application files remain owned by root:root (read-only to UID 1000).
COPY --from=assembler /staging/ /app/

VOLUME ["/data"]
EXPOSE 3000

USER 1000:1000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["bun", "-e", "const port = process.env.NITRO_PORT ?? process.env.PORT ?? '3000'; const res = await fetch(`http://127.0.0.1:${port}/health/ready`); if (!res.ok) process.exit(1);"]

CMD ["bun", "apps/web/scripts/start.ts"]
