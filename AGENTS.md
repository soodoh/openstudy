# OpenStudy

## Commits

Write Conventional Commits (`<type>(<optional-scope>): <description>`) using `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, or `revert` and optional lowercase kebab-case scopes (e.g. `e2e`, `anki-interop`); enforced by `commitlint.config.mjs` via `lefthook` and PR-title CI.

## Agent skills

### Issue tracker

Issues, specs, and wayfinder maps are tracked in GitHub Issues for `soodoh/openstudy` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five canonical triage roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root, created lazily as terms and decisions are resolved). See `docs/agents/domain.md`.

## Web runtime

Split server entrypoint, Nitro route boundaries, Better Auth hooks, shutdown ownership, and startup env config: read `docs/web-runtime.md` before modifying `apps/web` routes, server handles, auth hooks, or startup env vars.
