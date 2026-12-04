# Web Runtime & Nitro Boundaries

Invariants for `apps/web` that are not obvious from config files alone.

## Split server entrypoint

`apps/web/scripts/start.ts` is the production entrypoint (not `apps/web/.output/server/index.mjs` directly):

1. `scripts/start.ts` runs `bootstrapGlobalInstance(process.env)` fail-closed (env/secret-file validation, local volume access, forward Drizzle migrations / schema compatibility gate) and registers runtime handles in `apps/web/src/server/runtime-registry.ts` via `globalThis[Symbol.for("openstudy.instanceRuntime")]`.
2. Only after bootstrap succeeds does `scripts/start.ts` dynamically import `apps/web/.output/server/index.mjs` (Nitro with `preset: "bun"`).

## Route import boundary (Nitro bundle isolation)

Files under `apps/web/src/routes/**` must **not** import `src/server/runtime.ts`, `@openstudy/db`, or `bun:sqlite` directly. Importing them drags a duplicate copy of Drizzle's migrator into Nitro's SSR bundle with a broken relative `DEFAULT_MIGRATIONS_FOLDER` path (`.output/server/drizzle`).

Instead, expose the narrow runtime handle interface from `apps/web/src/server/runtime-registry.ts` (zero heavy dependencies), register it during `scripts/start.ts` bootstrap, and consume it from routes. Enforced by `tooling/config/src/workspace-boundaries.ts` and `apps/web/scripts/check-build-output.ts` during `bun run build`.

## Shutdown ownership

Nitro (`srvx`) owns `SIGINT` and `SIGTERM` listeners to drain in-flight HTTP requests before exiting. Do **not** register `SIGINT`/`SIGTERM` handlers in `scripts/start.ts` that close SQLite immediately; attach synchronous DB cleanup to `process.once("beforeExit")` and `process.once("exit")` instead.

## TanStack Start server routes & env config

- Server-only HTTP routes (TanStack Start v1.170) use `createFileRoute(path)({ server: { handlers: { GET, HEAD, ... } } })` — see `apps/web/src/routes/health.live.ts` and `apps/web/src/routes/health.ready.ts`.
- All startup deployment env vars and read-only secret-file pointers are validated in `apps/web/src/server/config.ts`. Direct `process.env` reads outside `config.ts`, `runtime.ts`, `migrate-cli.ts`, `scripts/**`, and tests are blocked by Biome (`lint/style/noProcessEnv`).
