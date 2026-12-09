# Web Runtime & Nitro Boundaries

Invariants for `apps/web` that are not obvious from config files alone. Read the file for the area you are changing; each one is small enough for a single Read.

## Server startup and routes

- [Startup, shutdown & framework config](web-runtime/startup.md): the split server entrypoint, shutdown ownership, and TanStack Start & env config. Read it when changing `scripts/start.ts`, bootstrap, signal handling, TanStack Start routes or server functions, SSR status codes, env config, or shared test helpers.
- [Route import boundary (Nitro bundle isolation)](web-runtime/route-import-boundary.md): adding a route, a server handle or a capability, or any import from `apps/web/src/routes/**` into `src/server/**`.
- [App API (`/api/**` outside `/api/v1` and `/api/auth`)](web-runtime/app-api.md): adding or changing an `/api/**` operation outside `/api/v1` and `/api/auth`, its gates, or its tests.
- [Public API (`/api/v1`)](web-runtime/public-api.md): changing `/api/v1` endpoints, auth, errors, ETags, idempotency, rate limits, uploads, or OpenAPI.
- [Better Auth v1.7 server invariants (`apps/web/src/server/auth.ts`)](web-runtime/auth.md): changing `auth.ts`, its hooks, or active-User and reset-password checks.

## Collections

- [Collection context](web-runtime/collection-context.md): reading or writing a Collection from a service or command.
- [Collection isolation](web-runtime/collection-isolation.md): changing anything that acts on a User's Collection, IDs shared across Users, or the isolation matrices.

## Offline browsing (production build)

- [Offline browsing (production build): opt-in, shell, install & worker E2E](web-runtime/offline-shell.md): changing the offline shell, client entry, service worker, manifest, or offline Playwright fixtures.
- [Offline browsing: Pending Changes & upload status](web-runtime/offline-pending-changes.md): changing how a device saves, orders or uploads Pending Changes, or `POST /api/collection/sync` statuses.
- [Offline browsing: feature slices (V3–V9)](web-runtime/offline-feature-slices.md): changing offline Note authoring, Media Asset upload, ratings, Undo, Trash, Deck hierarchy, or study settings.
- [Offline browsing: media, Stats & Today Summary](web-runtime/offline-media-stats.md): changing Deck media preparation, offline Card media, offline Stats, or the Today Summary.
- [Offline browsing: pulls, recovery, grants & Sign-out Preflight](web-runtime/offline-sync-recovery.md): changing incremental pulls, replica recovery, offline grants, or sign-out.

## Operations

- [Restore preparation](web-runtime/restore-preparation.md): changing `restore-prep`, the restore hold, or the admin CLI reconciliation.
- [Card sandbox host & Media Asset capabilities](web-runtime/card-sandbox.md): changing `CardStage`, the Card CSP, or signed media URLs.
- [Container image & release contract](web-runtime/container-release.md): changing the `Dockerfile`, Compose, secrets, the reverse proxy, smoke tests, or releases.
