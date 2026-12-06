# Web Runtime & Nitro Boundaries

Invariants for `apps/web` that are not obvious from config files alone.

## Split server entrypoint

`apps/web/scripts/start.ts` is the production entrypoint (not `apps/web/.output/server/index.mjs` directly):

1. `scripts/start.ts` runs `bootstrapGlobalInstance(process.env)` fail-closed (env/secret-file validation, local volume access, forward Drizzle migrations / schema compatibility gate, populated-Instance auth lock, and Better Auth initialization) and registers runtime handles in `apps/web/src/server/runtime-registry.ts` via `globalThis[Symbol.for("openstudy.instanceRuntime")]`.
2. Only after bootstrap succeeds does `scripts/start.ts` dynamically import `apps/web/.output/server/index.mjs` (Nitro with `preset: "bun"`).

## Route import boundary (Nitro bundle isolation)

Files under `apps/web/src/routes/**` may only import from `src/server/**` via the allowlisted zero-heavy-dep bridge modules (`src/server/runtime-registry.ts`, `src/server/route-helpers.ts`, `src/server/health.ts`, `src/server/auth-fns.ts`, `src/server/collection-fns.ts`, `src/server/stats-fns.ts`). Importing `@openstudy/db`, `bun:sqlite`, `better-auth`, `nodemailer`, or server implementation modules directly from routes drags Drizzle's migrator or server auth internals into Nitro's SSR bundle.

Expose narrow handle methods from `apps/web/src/server/runtime-registry.ts`, implement them in `src/server/runtime.ts`, and consume them from routes. Enforced by `tooling/config/src/workspace-boundaries.ts` and `apps/web/scripts/check-build-output.ts` during `bun run test` and `bun run build`.

## Shutdown ownership

Nitro (`srvx`) owns `SIGINT` and `SIGTERM` listeners to drain in-flight HTTP requests before exiting. Attach synchronous DB cleanup to `process.once("beforeExit")` and `process.once("exit")` instead of registering `SIGINT`/`SIGTERM` handlers in `scripts/start.ts`.

## TanStack Start & env config

- Server-only HTTP routes (TanStack Start v1.170) use `createFileRoute(path)({ server: { handlers: { GET, HEAD, POST, ... } } })` — see `apps/web/src/routes/health.live.ts` and `apps/web/src/routes/api/session.ts`.
- Typed server functions in TanStack Start v1.170 use `createServerFn({ method }).validator(...)` (not `.inputValidator(...)`) and read request headers via `getRequestHeaders()` from `@tanstack/react-start/server` — see `apps/web/src/server/auth-fns.ts`.
- To return non-200 SSR HTTP status codes (e.g. `403` on `/app/admin`, `404` on `/app/study`), call `setResponseStatus(code)` from `@tanstack/react-start/server` inside a server function; during client-side navigation, server-fn RPC calls reject on status `>= 400`, so narrow caught errors with `getHttpErrorStatus` from `apps/web/src/lib/http-error.ts` rather than catching all errors (enforced by `tooling/config/src/workspace-boundaries.ts`).
- All startup deployment env vars and read-only secret-file pointers are validated in `apps/web/src/server/config.ts`. Direct `process.env` reads outside `config.ts`, `runtime.ts`, `migrate-cli.ts`, `scripts/**`, and tests are blocked by Biome (`lint/style/noProcessEnv`).
- Shared test helpers exported across workspaces (e.g. `openstudy/test-helpers/*` consumed by `@openstudy/e2e`) must avoid DOM-only types like `RequestInfo`; use `string | URL | Request`. For in-process `bun test` suites using `startOidcTestStub`, call `stub.installScopedFetchTls()` (and restore it in `afterEach`) because Bun reads `NODE_EXTRA_CA_CERTS` only at process startup (reserve `NODE_EXTRA_CA_CERTS` for spawned child processes).

## Better Auth v1.7 server invariants (`apps/web/src/server/auth.ts`)

- **`hooks.before` receives route templates**: `ctx.path` is the route pattern (e.g. `"/callback/:id"`), not the concrete URL (`"/callback/oidc"`). Match the template and inspect `ctx.params?.id`.
- **`databaseHooks.*.update.before` merges return values**: Better Auth spreads `{ ...actualData, ...result.data }`. To strip a field from an `UPDATE`, explicitly assign `field: undefined` rather than using `delete`.
- **Active-User enforcement**: Better Auth's `getSessionFromCtx` calls `getSession()` directly, bypassing `/get-session`'s `hooks.after`. Enforce live `user.disabled_at IS NULL` in `hooks.before` via `ctx.getSignedCookie(...)` + SQLite lookup across authenticated endpoints, as well as in `getActiveSession` and `databaseHooks.session.create.before`.
- **Reset-password token fallback**: Better Auth resolves `ctx.body.token || ctx.query?.token` (truthy fallback), so treat empty strings `""` as absent when inspecting reset tokens in hooks.

## Offline browsing (production build)

- A signed-in User opts in on one trusted browser via **Sync Hub → Download Collection**. The private snapshot and its Collection revision come from one SQLite read transaction. Media metadata is structured data; file bytes, Attempts, and lifetime Reviews are excluded. The revision is the seed checkpoint, not a sync-history validity guarantee (ADR-0009 and ADR-0012).
- TanStack Start requires one client entry: use [`client.tsx`](../apps/web/src/client.tsx) to load the offline shell and [`vite-offline.ts`](../apps/web/scripts/vite-offline.ts) to generate its production precache list. The service worker serves the generic shell on disconnected app navigations and never writes authenticated documents, API responses, or signed media URLs to Cache Storage. The shell loads the read-only replica directly from IndexedDB. The online app still owns authentication and writes.
- **Offline Note changes are not enabled in normal startup.** A disposable test Instance enables the browser editor and `POST /api/collection/sync` together. Do not ship write access until invalidated-history recovery (#86) and session/sign-out protection (#87) land. IndexedDB stores Pending Changes as the local overlay over the canonical snapshot. V2 merges independent fields and Tag deltas, rejects stale deletion of an edited Note, and sends dependent changes only after the required receipts are verified. Receipt metadata distinguishes changes to field values and Tag membership from an implicit no-op, so an inverse dependent change cannot silently undo an Instance edit. After applying a receipt and canonical pull together, the ledger marks the change verified. Resolution that writes uses a new operation ID and the exact displayed Collection revision; a resolution that changes or discards the original result leaves its dependents held. Web Locks serialize uploads across tabs; browsers without Web Locks remain read-only. V1 single-field operations retain their original replay semantics. A failed local write leaves the editor in memory during offline-shell navigation; that draft is not backed up and does not survive a full reload. Open editors also hold a shared Web Lock so another tab cannot opt out or replace the local snapshot mid-edit.
- **Private incremental pulls:** `GET /api/collection/sync` uses the active User and the snapshot checkpoint. SQLite records exact changed row IDs in the command receipt transaction for supported Note edits, bulk Tag updates, Note Trash (including bulk Trash), and Note/Card-only purges. Missing or unsupported revisions and overly large ranges return `reseed-required`; a pull does not replace the local snapshot in that case. Until durable sync-history identity lands (#86), pulls and uploads must use a checkpoint from the current Instance boot; a restart requires a new snapshot even if the revision is unchanged (ADR-0012). Read-only replicas can pull, but cannot upload.
- **Worker E2E:** Use the [offline Playwright fixture](../apps/e2e/tests/offline-fixtures.ts) for Chromium tests that need service workers over HTTPS. It pins the disposable certificate; `ignoreHTTPSErrors` alone does not cover worker installation.
- IndexedDB publishes the snapshot only after the static shell is ready. The local replica is bound to the canonical Instance origin and an offline browser grant for the User, not to an expiring online session. Auth transitions invalidate old grants; opt-out and app sign-out delete the local snapshot. Confirmed disablement or a successful password reset for the grant owner locks that grant. Revocation markers are grant-specific, so a late response cannot undo another grant's lock. An ordinary expired session does not revoke offline access. This is isolation within the app, not encryption against someone with access to the browser profile.

## Container image & release contract

- **Image & user**: Root `Dockerfile` uses `turbo prune openstudy --docker` (excluding `apps/landing` and `apps/e2e`), builds `apps/web/.output/`, installs production dependencies only, and runs on `oven/bun:1-slim` as numeric non-root `USER 1000:1000` (with `/app` owned by `root:root`).
- **Single local data volume**: Mount one local Docker volume or pre-chowned (`1000:1000`) host bind mount at `/data` (`OPENSTUDY_DATA_DIR=/data`). No root entrypoint, no implicit `chown`, and no writable ephemeral fallback.
- **Secrets & migrations**: Mount required secrets as read-only files readable by UID/GID `1000:1000` and pass their paths via `OPENSTUDY_*_FILE` env vars. Startup (`apps/web/scripts/start.ts`) runs programmatic forward Drizzle `migrate()` when `AUTO_MIGRATE=true` (default) before serving; set `AUTO_MIGRATE=false` and run offline `bun run db:migrate` for manual maintenance.
- **Releases**: Changesets (`.changeset/config.json`) anchors solely on `apps/web` (`"name": "openstudy"`, `"private": true`, `privatePackages: { version: true, tag: true }`, ignoring `@openstudy/*`). `.github/workflows/release.yml` runs `changesets/action@v2`, builds native `linux/amd64` + `linux/arm64` images by digest with provenance/SBOM attestations, and merges them via `docker buildx imagetools create` to `ghcr.io/soodoh/openstudy` (`edge` + `sha-<short>` on `main`; `x.y.z`, `x.y`, `latest` on stable releases; prerelease tag only on prereleases; omitting major-only `0` on `0.y.z`).
