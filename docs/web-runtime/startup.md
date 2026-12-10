# Startup, shutdown & framework config

## Split server entrypoint

`apps/web/scripts/start.ts` is the production entrypoint (not `apps/web/.output/server/index.mjs` directly):

1. `scripts/start.ts` runs `bootstrapGlobalInstance(process.env)` fail-closed (env/secret-file validation, local volume access, forward Drizzle migrations / schema compatibility gate, populated-Instance auth lock, and Better Auth initialization) and registers runtime handles in `apps/web/src/server/runtime-registry.ts` via `globalThis[Symbol.for("openstudy.instanceRuntime")]`.
2. Only after bootstrap succeeds does `scripts/start.ts` dynamically import `apps/web/.output/server/index.mjs` (Nitro with `preset: "bun"`).

## Shutdown ownership

Nitro (`srvx`) owns `SIGINT` and `SIGTERM` listeners to drain in-flight HTTP requests before exiting. Attach synchronous DB cleanup to `process.once("beforeExit")` and `process.once("exit")` instead of registering `SIGINT`/`SIGTERM` handlers in `scripts/start.ts`.

## TanStack Start & env config

- Server-only HTTP routes (TanStack Start v1.170) use `createFileRoute(path)({ server: { handlers: { GET, HEAD, POST, ... } } })` — see `apps/web/src/routes/health.live.ts` and `apps/web/src/routes/api/session.ts`.
- Typed server functions in TanStack Start v1.170 use `createServerFn({ method }).validator(...)` (not `.inputValidator(...)`) and read request headers via `getRequestHeaders()` from `@tanstack/react-start/server` — see `apps/web/src/server/auth-fns.ts`.
- To return non-200 SSR HTTP status codes (e.g. `403` on `/app/admin`, `404` on `/app/study`), set the status from a server function through `withSessionCollection` or `refuse(status, body)` in `apps/web/src/server/server-fn-session.ts` (a `*-fns.ts` file never calls `setResponseStatus` directly); during client-side navigation, server-fn RPC calls reject on status `>= 400`, so narrow caught errors with `getHttpErrorStatus` from `apps/web/src/lib/http-error.ts` rather than catching all errors (enforced by `tooling/config/src/workspace-boundaries.ts`, which also rejects a `*-fns.ts` file that calls `setResponseStatus`, writes an `unauthenticated` body, or writes a `forbidden` or `not_found` body outside `refuse(...)` (`not_found` is also allowed in the `notFound` option of `withSessionCollection`), or writes one whose status doesn't match: `forbidden` belongs in `refuse(403, ...)` and `not_found` in `refuse(404, ...)`, with the status written as a literal so the check can read it).
- All startup deployment env vars and read-only secret-file pointers are validated in `apps/web/src/server/config.ts`.
  - Direct `process.env` reads outside `config.ts`, `runtime.ts`, `migrate-cli.ts`, `scripts/**`, and tests are blocked by Biome (`lint/style/noProcessEnv`).
- Shared test helpers exported across workspaces (e.g. `openstudy/test-helpers/*` consumed by `@openstudy/e2e`) must avoid DOM-only types like `RequestInfo`; use `string | URL | Request`.
  - For in-process `bun test` suites using `startOidcTestStub`, call `stub.installScopedFetchTls()` (and restore it in `afterEach`) because Bun reads `NODE_EXTRA_CA_CERTS` only at process startup (reserve `NODE_EXTRA_CA_CERTS` for spawned child processes).
