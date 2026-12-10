# OpenStudy

## Commits

Write Conventional Commits (`<type>(<optional-scope>): <description>`) using `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, or `revert` and optional lowercase kebab-case scopes (e.g. `e2e`, `anki-interop`); enforced by `commitlint.config.ts` via `lefthook` and PR-title CI, which cap the header (the PR title) at 100 characters (from the `config-conventional` preset); body and footer lines have no length limit, because the squash commit takes its body from the PR body, which commitlint doesn't check.

## Agent skills

### Issue tracker

Issues, specs, and wayfinder maps are tracked in GitHub Issues for `soodoh/openstudy` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five canonical triage roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root, created lazily as terms and decisions are resolved). See `docs/agents/domain.md`.

### Automation

Claude Code agents run in GitHub Actions from [`soodoh/agent-workflows`](https://github.com/soodoh/agent-workflows); `.github/workflows/agents.yml` is the only part that lives here. Labelling an issue `needs-triage` or `ready-for-agent` starts an agent, agent and Renovate PRs merge once the required `agent-review` check passes, and a PR that changes `.github/` always waits for the owner. When running there, also follow that repo's `prompts/unattended.md`.

### Workflow

OpenStudy verification (`bun run verify`), when a PR needs a changeset, CI wait rules, and vendored-skills policy (`.agents/skills/` is managed by `skills-lock.json` — keep repo rules in `docs/agents/` or `CODING_STANDARDS.md`, not `.agents/skills/`). See `docs/agents/workflow.md`.

## Web runtime

Read `docs/web-runtime.md` before changing offline sync or recovery, `apps/web` routes, server handles, auth hooks, startup config, or service workers.
