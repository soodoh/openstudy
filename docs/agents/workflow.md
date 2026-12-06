# Workflow conventions

OpenStudy-specific implementation, verification, and review rules that complement the vendored skills in `.agents/skills/`.

## Vendored skills policy

`.agents/skills/` is vendored from `mattpocock/skills` and tracked by `skills-lock.json`. Keep `.agents/skills/` unmodified so upstream skill updates apply cleanly:

- Put OpenStudy workflow, verification, and review rules in `docs/agents/` or `CODING_STANDARDS.md`.
- Encode mechanical checks and repo-specific path lists in scripts, linters, or tests rather than skill prose.

## Implementation

- **Ready-for-agent tickets**: derive test seams directly from the acceptance criteria and proceed; pause to confirm seams only when genuinely ambiguous.
- **Verification**: run typechecking and targeted test files regularly during implementation, and run `bun run verify` once before committing.
- **Focused E2E**: run `bun run e2e:spec <spec>` to rebuild the web app and test it. For retries or test-only edits against a current build, run `bun run --cwd apps/e2e e2e <spec>`. Prefix either with a free port, e.g. `PLAYWRIGHT_E2E_PORT=14100`, and use `-g` to narrow the run.
- **Replica lifecycle E2E**: use [`holdNextOfflineRequest`](../../apps/e2e/tests/offline-fixtures.ts) to hold an in-flight request across refresh or opt-out. Verify that a refresh preserves progress for the same replica in both shells that display it, and that a late response cannot write to a fresh replica.
- **Post-review follow-ups**: after `/code-review`, commit fixes on top. When a post-review fix pass combines behavioral P1 fixes with multi-file structural refactors, split them into two sequential commits/subagents (behavioral fixes first, structural extractions second) so neither hits the `worker` timeout. If a review returns `BLOCK`, or follow-up fixes add or change config or non-trivial code, re-run the affected review axis on the follow-up diff so no unreviewed changes or open `BLOCK` verdicts remain.
- **CI workflow changes**: when pushing changes that add or modify `.github/workflows/`, watch the `ci.yml` run finish green (`bun run ci:watch`) before closing the issue.
- **Wrap-up**: when closing out an implemented ticket, push the branch, watch `ci.yml` finish green (`bun run ci:watch`), post a summary comment citing commit SHAs and verification results (`gh issue comment <n> --body-file -`), and close the issue (`gh issue close <n>`). The watcher reports job state changes and retry notices; use the run link for full logs.

## Independent fixtures and platform checks

- **Third-party formats**: In the first end-to-end slice, read a fixture produced by the actual third party and have that third party open one file the app emits. Record its version and use disposable data. Keep the full acceptance matrix as a release gate; an app-only round trip is regression coverage, not compatibility evidence. For Anki packages, run `bun run verify:anki-desktop` ([setup and coverage](../../packages/anki-interop/fixtures/README.md)).
- **Platform-sensitive interop**: Before review, run `bun run verify:linux-interop` for changes to SQLite opening, native interop dependencies, or package encoding/decoding. It tests `HEAD` (or a supplied commit) with that commit’s pinned Bun in a disposable Linux container. Use the existing Linux CI job as the merge gate.
- **Analytics**: Use a hand-calculated fixture at the first end-to-end slice. For Review totals, include attached, detached, undone, and cram rows; assert the expected attribution and exclusions per metric instead of deriving expectations from another implementation query.

## Code review diff preparation

- **Shared-code extractions**: commit a behavior-preserving move separately from protocol or behavior changes so reviewers can isolate the behavior diff. Use the existing targeted tests to check the extraction.

Materialize committed diffs for `/code-review` with:

```sh
DIFF_FILE=$(bun run --silent review:diff <fixed-point>)
```

`bun run review:diff` validates `<fixed-point>`, confirms `<fixed-point>...HEAD` is non-empty, excludes OpenStudy's noisy/generated files (`bun.lock`, `LICENSE`, `**/routeTree.gen.ts`, `packages/db/drizzle/meta/*_snapshot.json`), and writes the `Excluded paths:` header, `Commits:` list (`git log --oneline <fixed-point>..HEAD`), stat, and diff to a temp file. For large cross-cutting or multi-ticket diffs (over ~1,500–2,000 lines; `review:diff` hints on stderr when exceeded), pass `--prod-only` (`bun run --silent review:diff --prod-only <fixed-point>`) to keep the full `--stat` while excluding `**/*.{test,spec,story}.{ts,tsx}` from the inline diff body so reviewers focus on production code first and read targeted tests on demand. Pass extra noisy pathspecs after `<fixed-point>` if needed, and delete the temp file's parent directory after aggregating review results.

## Worktree & PR notes

- **Playwright retries**: for a test that passed on retry, download `playwright-failure-diagnostics-*` from the CI run to inspect the failing attempt's trace or error context.
- **Parallel Playwright**: assign each worktree distinct free ports, e.g. `PLAYWRIGHT_E2E_PORT=14100 PLAYWRIGHT_GALLERY_PORT=14173 bun run verify` in one lane and `24100` / `24173` in another. An occupied port fails instead of attaching to another worktree. `PLAYWRIGHT_REUSE_SERVER=1` is a local debugging opt-in, ignored in CI; leave it off for verification. To verify server startup even with a warm Turbo cache, run `bun run e2e --force` or `bun run test:browser --force` with the corresponding port override.
- **Fresh git worktrees & lockfile merges**: run `bun install --frozen-lockfile` immediately after `git worktree add`, and again after merging any branch that updates `bun.lock`, so workspace dependencies and lefthook hooks stay in sync.
- **`worker` subagents & slice sizing**: `worker` runs with `Inherit skills: false`, so pass `.agents/skills/tdd/SKILL.md` as an explicit file-path context pointer rather than asking it to call a Skill tool. Keep `/to-tickets` vertical slices scoped to ~15–20 minute single-session chunks (splitting heavy schema migrations/schedulers from large multi-screen UIs when combined), and pass `timeoutMs: 2700000` for full-stack E2E `worker` runs.
- **PR creation**: use `gh pr create --body-file - <<'EOF'` (not `--body "$(cat <<'EOF'...)"`) so backticks in Markdown PR bodies never trigger shell command substitution.
