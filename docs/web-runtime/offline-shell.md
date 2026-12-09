# Offline browsing (production build): opt-in, shell, install & worker E2E

- A signed-in User opts in on one trusted browser via **Sync Hub → Download Collection**.
  - The private snapshot and its Collection revision come from one SQLite read transaction. Media metadata is structured data; file bytes, Attempts, and lifetime Reviews are excluded.
  - The revision is the seed checkpoint, not a sync-history validity guarantee (ADR-0009 and ADR-0012).
- TanStack Start requires one client entry: use [`client.tsx`](../../apps/web/src/client.tsx) to load the offline shell and [`vite-offline.ts`](../../apps/web/scripts/vite-offline.ts) to generate its production precache list.
  - The service worker serves the generic shell on disconnected app navigations and never writes authenticated documents, API responses, or signed media URLs to Cache Storage.
  - The shell loads the canonical snapshot and any local write overlay directly from IndexedDB.
  - The Instance owns authentication and decides which Pending Changes to accept.

- **Worker E2E:** Use the [offline Playwright fixture](../../apps/e2e/tests/offline-fixtures.ts) for Chromium tests that need service workers over HTTPS. It pins the disposable certificate; `ignoreHTTPSErrors` alone does not cover worker installation.
  - To simulate a redeployed build, rewrite `/service-worker.js` through the harness (`rewriteResponseText`); the build hash names the worker cache, so a new hash exercises install, old-cache cleanup, and `clients.claim()`.
- **Install & phone sweep:** `apps/web/public/manifest.webmanifest` (`id`/`start_url` `/app`, scope `/`, 192/512 PNG icons) is public and linked from both the SSR document and the offline shell, so the installed app keeps its identity offline.
  - Headless Chromium's `Page.getInstallabilityErrors` reports nothing even without a manifest; [`mobile-pwa-regression.spec.ts`](../../apps/e2e/tests/mobile-pwa-regression.spec.ts) asserts the criteria directly and audits each swept phone screen for horizontal overflow and controls under 44x44 CSS px.
  - On `(pointer: coarse)`, `theme.css` sets a 44px floor for buttons and form controls; a component's own smaller `min-h-*`/`min-w-*` overrides it and needs a `pointer-coarse:` size.
