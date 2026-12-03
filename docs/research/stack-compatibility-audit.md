# Research: Stack Compatibility Audit — TanStack Start + Bun + Better Auth + Drizzle + Vitest Browser + Changesets/GHCR

## Summary
All five pillars of the OpenStudy stack are viable in production on Bun, but four primary-source integration constraints require explicit architectural choices up front: (1) standard `vite-plugin-pwa` does not run its service-worker build hooks in TanStack Start SSR builds (requiring `@vite-pwa/tanstack` with Nitro v3 RC or a custom Workbox build hook), (2) Drizzle ORM intentionally does not support a single dual-dialect SQLite+PostgreSQL schema or `db` object (requiring either a single dialect or a repository abstraction with separate schemas and migration trees), (3) Vitest still exhibits worker teardown hangs and 3× slowdowns under Bun's runtime compared to Node.js (making Node the recommended test runner runtime in CI/local even in a Bun workspace), and (4) `changesets/action` requires `privatePackages: { version: true, tag: true }` for non-npm app packages and a same-workflow dependent job (or PAT/GitHub App token) to trigger GHCR Docker builds because `GITHUB_TOKEN`-pushed tags do not trigger downstream GitHub Actions workflows.

---

## Findings

### 1. TanStack Start + Bun (Hosting, Docker, TanStack Query SSR, PWA)

1. **Claim:** TanStack Start builds on Vite (with Vite Environments API) or Rsbuild and supports two official Bun production hosting paths: `nitro/vite` with `nitro({ preset: "bun" })` (started via `bun run .output/server/index.mjs`) or a custom Bun native server (`Bun.serve`) serving `./dist/client` and `./dist/server/server.js`. Bun deployment guidelines explicitly require React 19+ (`react` and `react-dom` >= `19.0.0`).
   **Sources:** [Hosting | TanStack Start React Docs](https://tanstack.com/start/latest/docs/framework/react/guide/hosting), [Use TanStack Start with Bun | Bun Guides](https://bun.com/guides/ecosystem/tanstack-start.md)
   **Support:** direct evidence
   **Confidence:** high
   - *Details:* Both Bun's official guide and TanStack Start's hosting docs show prefixing Vite CLI scripts with `bun --bun` (`bun --bun vite dev`, `bun --bun vite build`). TanStack Start's Nitro section notes that `nitro/vite` natively integrates with the Vite Environments API and is under active development. If falling back to Node.js with Nitro (`srvx` under the hood), TanStack Start documents an optional ~5% throughput optimization using `srvx`'s `FastResponse` (Node-only).
   - *Docker (`oven/bun`):* Bun's official Docker guide ([Containerize a Bun application with Docker](https://bun.com/guides/ecosystem/docker.md)) recommends a multi-stage `Dockerfile` from `oven/bun:1` with separate `install` (`bun install --frozen-lockfile` and `--production`), `prerelease` (build), and `release` stages running as non-root `USER bun`.
   - *Researcher inference:* For a self-hostable Docker image (`ghcr.io/soodoh/openstudy`), either `nitro({ preset: "bun" })` outputting `.output/` or TanStack's reference `server.ts` (`dist/client` + `dist/server/server.js`) avoids shipping `devDependencies` in the final `oven/bun:1` stage; the custom `server.ts` avoids Nitro v3 RC churn and provides direct hooks for startup DB migrations and custom static/SW headers, whereas `nitro({ preset: "bun" })` is required if adopting `@vite-pwa/tanstack`.

2. **Claim:** TanStack Query SSR hydration with TanStack Start uses `@tanstack/react-router-ssr-query` (tested by TanStack with `@tanstack/react-start` `1.168.52`, `@tanstack/react-query` `5.102.0`, `react` `19.2.3`, `vite` `8.0.14`). The `QueryClient` **must** be instantiated inside `getRouter()` (per-request) rather than at module scope to prevent cross-request data leaks in SSR.
   **Sources:** [TanStack Query | TanStack Start React Docs](https://tanstack.com/start/latest/docs/framework/react/guide/tanstack-query)
   **Support:** direct evidence
   **Confidence:** high
   - *Key constraints:*
     - Set `defaultPreloadStaleTime: 0` on the router so TanStack Query owns freshness; set a non-zero `staleTime` (e.g., 30s) on `QueryClient` to prevent immediate duplicate refetches on client hydration.
     - Do not add a second `<QueryClientProvider>` or manual dehydration; `@tanstack/react-router-ssr-query` wraps and streams automatically (unless `wrapQueryClient: false` is explicitly set).
     - On sign-out or account switch, explicitly cancel and remove private queries in the browser cache and call `router.invalidate()` when root auth context changes.
     - Authenticated SSR routes and server functions must emit `Cache-Control: private, no-store` so CDNs/reverse proxies do not cache personalized HTML.

3. **Claim:** Standard `vite-plugin-pwa` is **incompatible** with TanStack Start SSR production builds out of the box because `vite-plugin-pwa` runs service-worker generation from a non-SSR `closeBundle` hook rather than targeting TanStack Start's client Vite environment (tracked in open issue `TanStack/router#4988` and upstream `vite-pwa/vite-plugin-pwa#786`).
   **Sources:** [TanStack/router Issue #4988](https://github.com/TanStack/router/issues/4988), [@vite-pwa/tanstack README](https://github.com/vite-pwa/tanstack)
   **Support:** direct evidence
   **Confidence:** high
   - *Supported alternatives verified from primary sources:*
     1. **`@vite-pwa/tanstack` (`TanStackNitroPWAPlugin`)**: Official `vite-pwa` organization package for TanStack Start + Nitro. Requires **Nitro v3 RC `>= 3.0.261103-rc`** and **explicit route prerendering** (`nitro({ routeRules: { '/': { prerender: true } } })` + `tanstackStart({ prerender: { enabled: true } })`) so offline entry points exist in the precache manifest.
     2. **Custom Service Worker + Workbox `injectManifest` build hook**: Documented in `TanStack/router#4988` as a lightweight Vite plugin with `applyToEnvironment(e) { return e.name === 'ssr' }` (or post-build script) that bundles `src/sw.ts` and runs `workbox-build` `injectManifest` against the client build directory, then registers the SW in `src/client.tsx`.
     3. **`vite-plugin-pwa` in SPA mode only**: Works with `tanstackStart({ spa: { enabled: true } })`, `VitePWA({ integration: { closeBundleOrder: 'pre' }, outDir: '.output/public' })`, and `additionalManifestEntries` for `/_shell.html` (per `TanStack/router#4988` maintainer-acknowledged workaround, which does not solve general SSR builds).
   - *Researcher inference:* Because OpenStudy is an authenticated multi-user offline-capable PWA (where dynamic SSR routes should not be statically prerendered for all users, and offline review relies on IndexedDB + an app-shell/custom SW strategy), a **custom service worker (with Workbox `injectManifest` or minimal hand-authored SW) registered in `src/client.tsx`** is lower-risk than pinning Nitro v3 RC + prerendering via `@vite-pwa/tanstack`.

---

### 2. Better Auth + TanStack Start + OIDC + Drizzle

4. **Claim:** Better Auth provides an official TanStack Start integration: mount `auth.handler(request)` for `GET` and `POST` in `/src/routes/api/auth/$.ts`, register `tanstackStartCookies()` from `better-auth/tanstack-start` as the **last** plugin in `betterAuth({ plugins: [...] })`, and protect routes via `beforeLoad` calling `createServerFn` helpers (`getSession` / `ensureSession`) that pass `getRequestHeaders()` from `@tanstack/react-start/server` into `auth.api.getSession({ headers })`.
   **Sources:** [TanStack Start Integration | Better Auth](https://better-auth.com/docs/integrations/tanstack)
   **Support:** direct evidence
   **Confidence:** high
   - *Gotchas:*
     - `tanstackStartCookies()` **must be the last plugin** in the `plugins` array so cookies set by server-side `auth.api.*` calls (e.g., `signOut`, `signInEmail`) are forwarded to TanStack Start's response cookie system.
     - Better Auth recommends using the client SDK (`authClient`) for browser auth flows rather than wrapping `auth.api` in server actions, while using `beforeLoad` + server functions for route protection (including pathless layout routes like `src/routes/_protected.tsx`) so protection runs on both SSR and client-side `<Link>` navigations.

5. **Claim:** Better Auth's `genericOAuth` plugin (`better-auth/plugins`) supports full OIDC discovery (`discoveryUrl`), PKCE (enabled by default, `pkce: true`), JWKS `id_token` verification and OIDC `nonce` binding by default, RP-Initiated Logout (`end_session_endpoint`), account linking (`authClient.linkSocial` + `account.accountLinking` config), and pairs cleanly with the official `admin()` plugin (`better-auth/plugins`) for role management and user administration.
   **Sources:** [Generic OAuth | Better Auth](https://better-auth.com/docs/plugins/generic-oauth), [Admin | Better Auth](https://better-auth.com/docs/plugins/admin), [User & Accounts | Better Auth](https://better-auth.com/docs/concepts/users-accounts)
   **Support:** direct evidence
   **Confidence:** high
   - *Key details:*
     - **Callback URL:** `/api/auth/callback/:providerId` (the `:providerId` segment is required).
     - **OIDC resilience:** If `discoveryUrl` is unreachable at server startup, Better Auth skips that provider without crashing other auth methods and retries discovery on the next sign-in/callback/linking request. Setting `requireIdTokenVerification: true` prevents falling back to unverified token decoding.
     - **Account linking:** Enabled by default for verified emails (`account.accountLinking`). Set `disableImplicitLinking: true` if users should explicitly link OIDC accounts from settings rather than auto-linking on matching email; `trustedProviders` can force-link specific provider IDs; `allowDifferentEmails: true` allows linking an OIDC identity with a different email.
     - **Admin / Roles:** `admin()` + `adminClient()` add user roles (`role: "admin"` or `adminUserIds`), user creation/listing/banning/impersonation, and a CLI bootstrap command `bunx --bun auth@latest create-admin --email ... --role admin`.

6. **Claim:** Better Auth's Drizzle adapter (`@better-auth/drizzle-adapter`) supports `provider: "sqlite"`, `"pg"`, and `"mysql"`, including Drizzle Relations v1 (default) and Drizzle Relations v2 (`@better-auth/drizzle-adapter/relations-v2`, released in Better Auth v1.7 RC / v1.7+). When using Bun-native drivers (`bun:sqlite` or `bun`'s `SQL`), the Better Auth CLI **must** be invoked with `bunx --bun auth@latest generate` (not `npx` or plain `bunx`), otherwise Node executes the CLI and fails with `Cannot find module 'bun:sqlite'` or `Cannot find module 'bun'`.
   **Sources:** [Drizzle ORM Adapter | Better Auth](https://better-auth.com/docs/adapters/drizzle), [SQLite | Better Auth](https://better-auth.com/docs/adapters/sqlite), [better-auth/better-auth Issue #6766](https://github.com/better-auth/better-auth/issues/6766), [better-auth/better-auth Issue #2155](https://github.com/better-auth/better-auth/issues/2155)
   **Support:** direct evidence
   **Confidence:** high
   - *Gotchas:*
     - Enabling `advanced.database.joins: true` (available since Better Auth `1.4.0`, 2–3× faster `/get-session`) requires Drizzle relations to be generated and passed into `drizzleAdapter(db, { provider, schema })`.
     - If adopting `drizzle-orm` v1.0 (`drizzle-orm@rc`, Relations v2), use `@better-auth/drizzle-adapter/relations-v2` and spread `authRelations` **after** your app's main `relations` (`relations: { ...relations, ...authRelations }`) because `authRelations` uses `defineRelationsPart`.
     - If staying on stable `drizzle-orm` `0.45.x` (Relations v1), use the default `@better-auth/drizzle-adapter`.

---

### 3. Drizzle ORM on Bun (Drivers, Migrations, Dual-Dialect Caveats)

7. **Claim:** Drizzle ORM provides first-party drivers and programmatic migrators for both Bun SQLite (`drizzle-orm/bun-sqlite` + `drizzle-orm/bun-sqlite/migrator`) and Bun native PostgreSQL (`drizzle-orm/bun-sql` + `drizzle-orm/bun-sql/migrator`), alongside standard Node-compatible PostgreSQL drivers (`drizzle-orm/postgres-js` and `drizzle-orm/node-postgres`).
   **Sources:** [Drizzle ORM - Bun SQLite](https://orm.drizzle.team/docs/sqlite/connect-bun-sqlite), [Drizzle ORM - Bun SQL](https://orm.drizzle.team/docs/connect-bun-sql), [drizzle-orm `src/bun-sqlite/migrator.ts`](https://raw.githubusercontent.com/drizzle-team/drizzle-orm/main/drizzle-orm/src/bun-sqlite/migrator.ts), [drizzle-orm `src/bun-sql/migrator.ts`](https://raw.githubusercontent.com/drizzle-team/drizzle-orm/main/drizzle-orm/src/bun-sql/migrator.ts), [drizzle-orm `package.json` (`0.45.4`)](https://raw.githubusercontent.com/drizzle-team/drizzle-orm/main/drizzle-orm/package.json)
   **Support:** direct evidence
   **Confidence:** high
   - *Important API difference:* `migrate(db, { migrationsFolder })` from `drizzle-orm/bun-sqlite/migrator` is **synchronous**, whereas `migrate(db, { migrationsFolder })` from `drizzle-orm/bun-sql/migrator` is **async** (`await migrate(...)`).
   - *Startup migration workflow for Docker:* Drizzle officially documents Option 4 ("apply generated SQL migrations during application startup") using `drizzle-kit generate` at dev time (committing the SQL migration folder into the repo and copying it into the Docker `release` stage) and calling `migrate(db, { migrationsFolder })` on container boot before accepting traffic ([Drizzle ORM - Migrations](https://orm.drizzle.team/docs/migrations)).
   - *Caveat on `drizzle-orm@rc` vs `0.45.x`:* Drizzle's current docs for `bun-sql` and `bun-sqlite` show `bun add drizzle-orm@rc` / `drizzle-kit@rc` (v1.0 RC), while `main` `package.json` is `0.45.4` (which already contains `src/bun-sqlite` and `src/bun-sql`). Pinning `0.45.x` vs `1.0-rc` must be coordinated with `@better-auth/drizzle-adapter` (v1 vs `relations-v2`).

8. **Claim:** Drizzle ORM **does not** support a single unified schema or `db` instance across SQLite and PostgreSQL. `pgTable` (`drizzle-orm/pg-core`) and `sqliteTable` (`drizzle-orm/sqlite-core`) have incompatible TypeScript types, column types, SQL operators (`ILIKE`, `jsonb`, timestamps), and migration histories.
   **Sources:** [drizzle-team/drizzle-orm Discussion #5269](https://github.com/drizzle-team/drizzle-orm/discussions/5269), [Drizzle ORM - Bun SQLite](https://orm.drizzle.team/docs/sqlite/connect-bun-sqlite)
   **Support:** direct evidence
   **Confidence:** high
   - *Consequences for dual-dialect self-hosting:* Supporting both SQLite (zero-config single-container self-hosting) and PostgreSQL (multi-replica/larger deployments) with Drizzle requires:
     1. Two separate schema files (`schema/sqlite.ts` and `schema/pg.ts`) — plus two Better Auth generated schemas (`provider: "sqlite"` vs `provider: "pg"`).
     2. Two separate `drizzle-kit` configs and migration directories (`drizzle/sqlite/` and `drizzle/pg/`).
     3. A repository/adapter abstraction layer in app code so business logic does not depend directly on dialect-specific `db` types, OR choosing a **single dialect** (e.g., SQLite via `bun:sqlite` with WAL mode for single-node self-hosting, or PostgreSQL-only via Docker Compose).
   - *Researcher inference:* For OpenStudy (a self-hostable multi-user spaced repetition app where easy single-container deployment is a major adoption driver), deciding early between **SQLite-only (`bun:sqlite`)** vs **PostgreSQL-only** vs **repository-abstracted dual-dialect** will save significant rework, because Drizzle makes dual-dialect maintenance roughly 2× the schema/migration surface area.

---

### 4. Vitest + Vitest Browser Mode (`@vitest/browser-playwright`) + Playwright (E2E) in Bun + Turborepo

9. **Claim:** Vitest Browser Mode (Vitest v4.x, with `persistentContext` added in `4.1.0`) uses `@vitest/browser-playwright` (`provider: playwright()`), `vitest-browser-react` for React component rendering, and `test.projects` (replacing the deprecated `vitest.workspace.ts`) to cleanly separate `unit` (`environment: 'node'`) and `browser` (`browser: { enabled: true, provider: playwright(), instances: [{ browser: 'chromium' }] }`) suites.
   **Sources:** [Browser Mode | Guide | Vitest](https://vitest.dev/guide/browser/), [Configuring Playwright | Vitest](https://vitest.dev/config/browser/playwright)
   **Support:** direct evidence
   **Confidence:** high
   - *Browser Mode gotchas:*
     - Unlike Playwright Test, Vitest Browser Mode **does not** create a fresh browser context per test or per test file; cookies and `localStorage` can leak across test files unless explicitly cleared in `beforeEach`/`afterEach`.
     - Vitest binds port `23315` for its browser server (avoiding dev server port conflicts), sets `ignoreHTTPSErrors: true` automatically, and defaults `browser.headless` to `true` in CI.
     - Vitest ignores `launchOptions.headless` — use `test.browser.headless` instead.

10. **Claim:** Running Vitest directly under Bun's runtime (`bun --bun vitest run`, or in environments without Node.js installed) has documented reliability and performance issues: Vitest hangs when Node.js is absent (`vitest-dev/vitest#7681`, closed `NOT_PLANNED` as an upstream Bun `tinypool` bug), and Bun `1.4.0–1.4.4-canary` takes ~3× longer than Node on multi-file Vitest `threads` pools (`277s` vs `82–93s` on a 764-file suite) because Bun's `WebWorker__teardownJSCVM` waits on queued DFG JIT plans (`oven-sh/bun#46396`, OPEN).
    **Sources:** [vitest-dev/vitest Issue #7681](https://github.com/vitest-dev/vitest/issues/7681), [oven-sh/bun Issue #46396](https://github.com/oven-sh/bun/issues/46396)
    **Support:** direct evidence
    **Confidence:** high
    - *Recommended pattern:* Use Bun as the package manager and production runtime, but keep **Node.js (22/24 LTS)** installed in local dev and CI so plain `bun run test` (invoking `vitest run` via Node's shebang, **without** `--bun`) executes Vitest on Node.js. If a unit test imports `bun:sqlite` directly, either run those DB-specific tests with `bun test` or isolate them behind an adapter/Node SQLite driver in Vitest.

11. **Claim:** Turborepo officially recommends separating package-level Vitest tasks from dedicated Playwright E2E packages, using distinct `turbo.json` tasks (`test` / `test:browser` / `e2e`) so Vitest unit and component tests remain package-cached while Playwright E2E tests depend on `^build` and pass through `PLAYWRIGHT_*` env vars without busting cache hashes.
    **Sources:** [Vitest | Turborepo](https://turborepo.dev/docs/guides/tools/vitest), [Playwright | Turborepo](https://turborepo.dev/docs/guides/tools/playwright)
    **Support:** direct evidence
    **Confidence:** high
    - *Recommended Turborepo task split:*
      - Per-package `test` (`vitest run --project unit`) and `test:browser` (`vitest run --project browser` with `passThroughEnv: ["PLAYWRIGHT_*"]`), plus non-cached `persistent: true` `test:watch`.
      - Dedicated E2E workspace package (e.g., `apps/e2e` or `tooling/e2e`) with `"@openstudy/web": "workspace:*"` in `dependencies` and `turbo.json` `"e2e": { "dependsOn": ["^build"], "passThroughEnv": ["PLAYWRIGHT_*"] }`. This prevents Vitest from discovering Playwright `*.spec.ts` files and prevents Playwright from running Vitest browser component tests.
      - Note: Turborepo warns that root-level Vitest `projects` (`//#test`) invalidate cache on *any* file change in *any* package; package-level scripts + optional `blob` reporter merging (`vitest --merge-reports`) preserve Turborepo caching.

---

### 5. Changesets -> GHCR Multi-Arch Docker Image Publishing

12. **Claim:** To version and tag a private server app package in a monorepo with Changesets, set `"private": true` in the app's `package.json` and configure `"privatePackages": { "version": true, "tag": true }` in `.changeset/config.json`.
    **Sources:** [Configuration File | Changesets](https://changesets.dev/guide/config), [Beyond npm | Changesets](https://changesets.dev/guide/beyond-npm)
    **Support:** direct evidence
    **Confidence:** high
    - *Important:* By default, `privatePackages` is `{ "version": false, "tag": false }`, meaning Changesets will silently ignore private app packages unless explicitly enabled.

13. **Claim:** Git tags or GitHub Releases created by `changesets/action` using the default `GITHUB_TOKEN` **do not trigger** separate GitHub Actions workflows (`on: push: tags` or `on: release: published`) due to GitHub Actions' recursive-run prevention. The cleanest primary-source pattern is a **two-job single workflow** where a `publish-docker` job `needs: release`, checks `if: needs.release.outputs.published == 'true'`, filters `publishedPackages` (or `published-packages` in `changesets/action@v2`) for the server app package, and passes its version into `docker/metadata-action` via `type=semver,pattern=...,value=${{ version }}`.
    **Sources:** [changesets/action README](https://github.com/changesets/action), [Automating Changesets | Changesets](https://changesets.dev/guide/automating), [changesets/changesets Discussion #1230](https://github.com/changesets/changesets/discussions/1230), [docker/metadata-action README](https://github.com/docker/metadata-action/blob/master/README.md)
    **Support:** direct evidence
    **Confidence:** high
    - *Exact version & output naming caveat (`changesets/action` v1 vs v2):*
      - `changesets/action@v1` (Changesets v2) exposes `publishedPackages` (camelCase) and input `publish: ...`.
      - `changesets/action@v2` (Changesets v3, current `main`) exposes `published-packages` (kebab-case), `published`, `has-changesets`, and input `publish-script: ...`, and also offers granular sub-actions (`select-mode`, `version`, `publish`).
    - *Semver tags (`x.y.z`, `x.y`, `latest`) + multi-arch (`linux/amd64`, `linux/arm64`) to `ghcr.io/soodoh/openstudy`:*
      - Authenticate with `docker/login-action` to `ghcr.io` using `github.actor` + `secrets.GITHUB_TOKEN` with `permissions: packages: write`.
      - Use `docker/metadata-action` with `images: ghcr.io/soodoh/openstudy` and:
        ```yaml
        tags: |
          type=semver,pattern={{version}},value=v${{ steps.pkg.outputs.version }}
          type=semver,pattern={{major}}.{{minor}},value=v${{ steps.pkg.outputs.version }}
        ```
        (`flavor: latest=auto` automatically adds `latest` for non-prerelease semver tags; prereleases like `1.0.0-rc.1` only emit `{{version}}` and do not overwrite `latest` or `{{major}}.{{minor}}`. For `0.y.z`, `{{major}}` should not be emitted.)
      - Use `docker/setup-qemu-action` + `docker/setup-buildx-action` + `docker/build-push-action` with `platforms: linux/amd64,linux/arm64`, `push: true`, `tags: ${{ steps.meta.outputs.tags }}`, `labels: ${{ steps.meta.outputs.labels }}`.
      - *Note:* Newly pushed GHCR packages default to **private** visibility until changed to Public in GitHub Package settings (or linked to the public repo).

---

## Contradictions
- **Drizzle ORM version alignment (`0.45.x` vs `1.0.0-rc`):** Drizzle's official `bun-sqlite` and `bun-sql` docs instruct installing `drizzle-orm@rc` and `drizzle-kit@rc`, whereas `drizzle-orm`'s `main` branch `package.json` is `0.45.4` and Better Auth's stable `@better-auth/drizzle-adapter` targets Relations v1 (with Relations v2 / Drizzle v1.0 support living in `@better-auth/drizzle-adapter/relations-v2`, shipped in Better Auth `1.7` RC/release). Teams must explicitly pick either the **stable pair** (`drizzle-orm@0.45.x` + default `@better-auth/drizzle-adapter`) or the **v1/v2 pair** (`drizzle-orm@rc` + `@better-auth/drizzle-adapter/relations-v2`) rather than mixing them.
- **Changesets `versioning-apps.md` vs GitHub Actions behavior:** Changesets' older docs suggested triggering downstream Docker workflows on git tags pushed by Changesets, which fails with default `GITHUB_TOKEN` due to GitHub Actions' anti-recursion rule (`changesets/changesets#1230`). Newer Changesets automation docs (`changesets.dev/guide/automating`) explicitly document using a GitHub App token if cross-workflow triggering is needed, or keeping Docker publishing as a dependent job in the same workflow.

---

## Missing Evidence
- **Production benchmarks / edge cases of `drizzle-orm/bun-sql` with Better Auth under load:** While `drizzle-orm/bun-sql` is officially supported by Drizzle, Better Auth's issue tracker (`better-auth#2283`, `#12020`) shows more community battle-testing with `postgres` (`postgres.js`) / `pg` (`node-postgres`) than with `Bun.sql`. A quick smoke test of Better Auth + `drizzle-orm/bun-sql` (or defaulting to `postgres.js` if PostgreSQL is used) is warranted before committing to `Bun.sql` in production.
- **Exact `oven/bun:1-alpine` vs `oven/bun:1-slim` native dependency behavior for OpenStudy:** Bun's official Docker guide uses `oven/bun:1` (Debian-based). If OpenStudy adds any native addons later, `1-slim` (glibc) is safer than `1-alpine` (musl). Not yet benchmarked for OpenStudy's final dependency tree.
- **`source_check` automated semantic verification:** The `source_check` tool returned `status: unclear` because automated semantic NLI scoring is unavailable in the provider; all cited passages were manually inspected and verified against primary sources fetched via `fetch_content`.

---

## Sources
- **Kept:**
  - [Hosting | TanStack Start React Docs](https://tanstack.com/start/latest/docs/framework/react/guide/hosting) — official Vite/Nitro/Bun/Node hosting architecture and React 19 requirement.
  - [Use TanStack Start with Bun | Bun Guides](https://bun.com/guides/ecosystem/tanstack-start.md) — official Bun + TanStack Start `bun --bun`, Nitro `bun` preset, and custom `server.ts` reference.
  - [Containerize a Bun application with Docker | Bun Guides](https://bun.com/guides/ecosystem/docker.md) — official multi-stage `oven/bun:1` Dockerfile pattern.
  - [TanStack Query | TanStack Start React Docs](https://tanstack.com/start/latest/docs/framework/react/guide/tanstack-query) — official `@tanstack/react-router-ssr-query` SSR/hydration rules and tested versions.
  - [TanStack/router Issue #4988](https://github.com/TanStack/router/issues/4988) — authoritative upstream tracking of `vite-plugin-pwa` incompatibility and Workbox/SPA workarounds.
  - [@vite-pwa/tanstack README](https://github.com/vite-pwa/tanstack) — official `vite-pwa` TanStack Start Nitro v3 RC plugin requirements.
  - [TanStack Start Integration | Better Auth](https://better-auth.com/docs/integrations/tanstack) — official `tanstackStartCookies`, `/api/auth/$`, and `beforeLoad` route guard pattern.
  - [Generic OAuth | Better Auth](https://better-auth.com/docs/plugins/generic-oauth) — official `genericOAuth` OIDC discovery, PKCE, JWKS, nonce, and RP-Initiated Logout docs.
  - [Admin | Better Auth](https://better-auth.com/docs/plugins/admin) — official role/admin plugin and `create-admin` CLI.
  - [User & Accounts | Better Auth](https://better-auth.com/docs/concepts/users-accounts) — official account linking, `disableImplicitLinking`, and `validateUserInfo`.
  - [Drizzle ORM Adapter | Better Auth](https://better-auth.com/docs/adapters/drizzle) & [SQLite | Better Auth](https://better-auth.com/docs/adapters/sqlite) — official Drizzle adapter, joins, Relations v2, and `bunx --bun auth@latest generate` CLI requirement.
  - [better-auth/better-auth Issue #6766](https://github.com/better-auth/better-auth/issues/6766) — primary tracker for Drizzle v1 / Relations v2 and `bun:sqlite` CLI behavior.
  - [Drizzle ORM - Bun SQLite](https://orm.drizzle.team/docs/sqlite/connect-bun-sqlite), [Drizzle ORM - Bun SQL](https://orm.drizzle.team/docs/connect-bun-sql), [Drizzle ORM - Migrations](https://orm.drizzle.team/docs/migrations) — official Bun drivers and startup migration patterns.
  - [drizzle-orm `src/bun-sqlite/migrator.ts`](https://raw.githubusercontent.com/drizzle-team/drizzle-orm/main/drizzle-orm/src/bun-sqlite/migrator.ts) & [`src/bun-sql/migrator.ts`](https://raw.githubusercontent.com/drizzle-team/drizzle-orm/main/drizzle-orm/src/bun-sql/migrator.ts) — primary source verification of sync vs async `migrate()`.
  - [drizzle-team/drizzle-orm Discussion #5269](https://github.com/drizzle-team/drizzle-orm/discussions/5269) — dual-dialect SQLite+PostgreSQL architecture constraints.
  - [Browser Mode | Guide | Vitest](https://vitest.dev/guide/browser/) & [Configuring Playwright | Vitest](https://vitest.dev/config/browser/playwright) — official `@vitest/browser-playwright`, `test.projects`, and context-sharing caveats.
  - [vitest-dev/vitest Issue #7681](https://github.com/vitest-dev/vitest/issues/7681) & [oven-sh/bun Issue #46396](https://github.com/oven-sh/bun/issues/46396) — primary-source evidence of Vitest-on-Bun hangs without Node and 3× worker teardown slowdowns.
  - [Vitest | Turborepo](https://turborepo.dev/docs/guides/tools/vitest) & [Playwright | Turborepo](https://turborepo.dev/docs/guides/tools/playwright) — official Turborepo task graph, `passThroughEnv`, and caching patterns.
  - [Configuration File | Changesets](https://changesets.dev/guide/config), [Beyond npm | Changesets](https://changesets.dev/guide/beyond-npm), [Automating Changesets | Changesets](https://changesets.dev/guide/automating), [changesets/action README](https://github.com/changesets/action) — official `privatePackages`, v1 vs v2 outputs, and release automation.
  - [changesets/changesets Discussion #1230](https://github.com/changesets/changesets/discussions/1230) & [docker/metadata-action README](https://github.com/docker/metadata-action/blob/master/README.md) — single-workflow Docker job pattern and `type=semver` multi-arch tagging.
- **Rejected/deprioritized:**
  - Third-party blog posts (Medium, DEV.to, DeepWiki) — deprioritized in favor of official framework docs, source code, and GitHub issue trackers.

---

## Next Steps
1. **Decide database dialect strategy (ADR):** Choose between SQLite-only (`bun:sqlite` + WAL) vs PostgreSQL-only vs dual-dialect repository abstraction before scaffolding schemas, since Drizzle does not share schemas across dialects.
2. **Decide PWA service worker strategy (ADR):** Choose between a custom Workbox `injectManifest` build hook (recommended for authenticated offline-first SSR) vs `@vite-pwa/tanstack` (requires Nitro v3 RC + route prerendering).
3. **Scaffold CI with dual runtimes:** Install both Bun (package manager + runtime + `bun test` if needed) and Node 22/24 LTS (for `vitest run` and `@vitest/browser-playwright`) in `.github/workflows/ci.yml`.
