/**
 * Repo-relative paths read by `self-hosting-runbook.test.ts`.
 *
 * `@openstudy/config` (`tooling/config/src/test-input-scope.test.ts`) verifies that every path
 * listed here stays inside `openstudy#test` Turbo inputs (`turbo.json`) and the CI Checks scope
 * (`APP_PATHS` + `CHECKS_ONLY_PATHS` in `tooling/config/scripts/ci-gate.sh`).
 */
export const RUNBOOK_TEST_FILES = {
  runbook: "docs/self-hosting.md",
  readme: "README.md",
  license: "LICENSE",
  landingApp: "apps/landing/src/app.tsx",
  settingSources: [
    "apps/web/src/server/config.ts",
    "deploy/compose.yaml",
    "deploy/compose.caddy.yaml",
    "deploy/Caddyfile",
    "Dockerfile",
  ],
} as const;

export const RUNBOOK_TEST_REPO_FILES = [
  RUNBOOK_TEST_FILES.runbook,
  RUNBOOK_TEST_FILES.readme,
  RUNBOOK_TEST_FILES.license,
  RUNBOOK_TEST_FILES.landingApp,
  ...RUNBOOK_TEST_FILES.settingSources,
] as const;

export type RunbookTestRepoFile = (typeof RUNBOOK_TEST_REPO_FILES)[number];
