# Pure-Bun testing stack (`bun test` + Playwright `fixtures.mount()`)

We run unit and database integration tests with `bun test`, real-browser UI tests with Playwright's built-in `fixtures.mount()` against Vite story galleries (`*.story.tsx`), and end-to-end tests with Playwright (`bunx --bun playwright test`) — omitting Vitest and Vitest Browser Mode entirely. Vitest currently exhibits worker teardown hangs and ~3× slowdowns under Bun (`vitest-dev/vitest#7681`, `oven-sh/bun#46396`), which would force every developer and CI job to maintain a dual Node LTS + Bun runtime and work around `bun:sqlite` imports in tests.

## Considered Options

- **Vitest + Vitest Browser Mode (`@vitest/browser-playwright`) on Node 22/24 LTS alongside Bun**: Best watch-mode DX and inline `render(<Comp />)` component tests, but introduces a dual-runtime toolchain and requires isolating `bun:sqlite` adapter tests.
- **`bun test` + `happy-dom` / React Testing Library + Playwright E2E**: Pure Bun with fast watch mode and inline rendering, but `happy-dom` cannot verify real CSS/Tailwind layout or opaque `<iframe sandbox="allow-scripts">` card rendering outside E2E.

## Consequences

- Local development and CI require only Bun (zero Node.js runtime dependency), and `bun:sqlite` / `Bun.sql` integration tests run natively without driver shims.
- Real-browser UI tests require authoring lightweight `*.story.tsx` exports served by a Vite story gallery (which also doubles as a local UI catalog), rather than inline JSX inside test files. See `packages/ui/playwright/gallery/main.tsx` for the working harness and Playwright's bundled `gallery-spec.md` (`node_modules/.bun/playwright-core@*/node_modules/playwright-core/lib/tools/skills/playwright-component-testing/references/gallery-spec.md`) for the `window.mount` / `window.unmount` contract.
- Running `@playwright/test` under `--bun` currently lacks watch-mode auto-rerun on file save and omits test `console.log` output from traces; both are upstream Playwright/Bun limitations to revisit as Bun support matures.
