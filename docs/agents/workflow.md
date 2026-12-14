# Workflow conventions

OpenStudy-specific implementation, verification, and review rules that complement the vendored skills in `.agents/skills/`.

## Vendored skills policy

`.agents/skills/` is vendored from `mattpocock/skills` and tracked by `skills-lock.json`. `.claude/skills` is a symlink to it so Claude Code loads the same skills. Keep `.agents/skills/` unmodified so upstream skill updates apply cleanly:

- Put OpenStudy workflow, verification, and review rules in `docs/agents/` or `CODING_STANDARDS.md`.
- Encode mechanical checks and repo-specific path lists in scripts, linters, or tests rather than skill prose.

## Implementation

- **Ready-for-agent tickets**: derive test seams directly from the acceptance criteria and proceed; pause to confirm seams only when genuinely ambiguous.
- **Verification**: run typechecking and targeted test files regularly during implementation, and run `bun run lint:fix` and then `bun run verify` once before committing (`lint:fix` applies only safe fixes, so diagnostics such as unused imports may still need manual edits). Wherever the workflow asks for `bun run verify` (before committing and again after a rebase), a **Markdown-only** change, where every path in the diff ends in `.md`, runs `bun run lint` and `bun run test` instead, because typecheck, build, `test:browser` and e2e take no Markdown input, `@openstudy/config#test` takes every non-vendored `**/*.md` path as a Turbo input, and the `@openstudy/config` Turbo-input guards keep `turbo.json` complete for every test that reads repo Markdown (`docs-links` and the `apps/web` self-hosting runbook test). Any non-`.md` path in the diff, including `.changeset/`, config, `.ts`, `.json` and `.yml`, means the full `bun run verify`.
  - **Release-only rebase**: this exception covers only the re-run after a rebase, never the verify before the first commit. When the commits the rebase brought in are all release commits, run `bun run lint` and `bun run test --force` instead of `bun run verify`. Release commits change only changelog and changeset Markdown and the `version` field of `apps/web/package.json`, and only unit tests read these files (the tooling tests for release contracts and workspace boundaries, and the `apps/web` self-hosting runbook test for `CHANGELOG.md`), all under `bun run test --force`; typecheck, build, `test:browser` and e2e take none of these paths as input. Find the old base after fetching and before the rebase, print it, and use the printed SHA literally in later commands (shell state may not persist between commands):

    ```sh
    git fetch origin main
    git merge-base HEAD origin/main   # run before `git rebase origin/main`; this prints <old-base>
    # then rebase, and after it, with the printed SHA:
    git log --format=%s <old-base>..origin/main
    git diff --name-only <old-base> origin/main
    git diff -U0 <old-base> origin/main -- apps/web/package.json
    ```

    1. Every subject from `git log` is `chore: release`.
    2. Every path from `git diff --name-only` is a `.md` file under `.changeset/`, or is `apps/web/CHANGELOG.md` or `apps/web/package.json`, and the `apps/web/package.json` diff changes only the `version` line.

    Empty `git log` output means the base was taken after the rebase (or `main` didn't move), so the check proves nothing: treat it as a failed condition.

    The `chore: release` subject alone isn't enough, because the release job stages with `git add -A`, so check the paths too. If either condition fails (any other incoming commit or path, including a release commit that touched anything else), run the full `bun run verify`, unless the Markdown-only exception above already applies. If you didn't record `<old-base>` before rebasing, run the full `bun run verify`.
- **Focused unit tests**: `bun run --cwd <package> test <path>` runs only that file (e.g. `bun run --cwd apps/web test src/router.test.ts`). Each package's `bunfig.toml` sets the discovery `root`, so the `test` script takes no directory argument and a path narrows the run.
- **Focused E2E**: run `bun run e2e:spec <spec>` to rebuild the web app and test it. For retries or test-only edits against a current build, run `bun run --cwd apps/e2e e2e <spec>`. Prefix either with a free port, e.g. `PLAYWRIGHT_E2E_PORT=14100`, and use `-g` to narrow the run. Pass Playwright flags straight after the spec with no `--` separator, e.g. `bun run e2e:spec <spec> --repeat-each=20 --retries=0`: Bun passes a `--` after the spec through, and Playwright then reads everything after it as file filters, so the flags are silently ignored.
- **Replica lifecycle E2E**: use [`holdNextOfflineRequest`](../../apps/e2e/tests/offline-fixtures.ts) to hold an in-flight request across refresh or opt-out. Verify that a refresh preserves progress for the same replica in both shells that display it, and that a late response cannot write to a fresh replica.
- **Offline E2E isolation**: offline specs in one Playwright worker share an HTTPS server and Collection (`offline-fixtures.ts`). Put a test that replaces the whole Collection (such as an Anki Replace import) in its own spec file with a file-level `test.use({ offlineServerGroup: "<name>" })`. Otherwise it leaks imported settings into whichever tests share its worker. The offline fixture's auto `studyDayRolloverHour` fixture pins `offlineAdmin`'s Study Day rollover before every test, so specs read the hour from it instead of calling `pinSafeStudyDayRollover`.
- **Post-review follow-ups**: after `/code-review`, commit fixes on top. When a post-review fix pass combines behavioral P1 fixes with multi-file structural refactors, split them into two sequential commits (behavioral fixes first, structural extractions second) so each diff stays reviewable on its own. This split applies to new follow-up commits; commits already pushed stay as they are (see Pushed history under Code review). If a review returns `BLOCK`, or follow-up fixes add or change config or non-trivial code, re-run the affected review axis on the follow-up diff so no unreviewed changes or open `BLOCK` verdicts remain.
- **Container changes**: after changing the `Dockerfile`, `deploy/compose.yaml`, or the startup path, run `bun run smoke:container` (Docker required; set `OPENSTUDY_SMOKE_IMAGE=<tag>` to reuse a built image). After adding a migration or changing sessions, PATs, or sync, also run `bun run smoke:upgrade`.
- **CI workflow changes**: when pushing changes that add or modify `.github/workflows/`, watch the `ci.yml` run finish green (`bun run ci:watch`) before marking the PR ready or relying on its merge, or before closing the issue when the work is pushed without a PR (see Wrap-up).
- **Wrap-up**: when closing out an implemented ticket, push the branch and watch `ci.yml` finish green (`bun run ci:watch`). When the work lands through a PR whose body says `Closes #N`, leave the issue open for the merge to close, and put the summary (commit SHAs and verification results) in the PR body. When the work is pushed without a PR, post that summary as a comment (`gh issue comment <n> --body-file -`) and close the issue (`gh issue close <n>`). The watcher reports job state changes and retry notices; use the run link for full logs.

## Changesets

Each merged changeset triggers a release (version bump, `apps/web/CHANGELOG.md` entry, GitHub Release, and versioned container image). Write it for self-hosters, and add one only when they would notice the change.

- **Add one** (`bunx --bun changeset`, targeting `openstudy`) for changes to runtime behavior, UI, API, migrations, or the container and deploy setup.
- **Target `openstudy` for `packages/*` changes too.** `.changeset/config.json` ignores `@openstudy/*`, but those packages ship inside the web container (for example `packages/card-runtime` and `packages/db`), so a user-visible change there still needs an `openstudy` changeset.
- **Add none** for `test`, `ci`, `docs`, `chore`, and behavior-preserving `refactor` PRs, or for changes that touch only `tooling/`, `apps/e2e`, or `apps/landing`.
- **Check**: run `git fetch origin main`, then `bunx --bun changeset status --since=origin/main`. Treat it as advisory. It exits 1 ("changed but no changesets were found") whenever the PR touches `apps/web` without a changeset, including `test`, `chore`, and behavior-preserving `refactor` PRs that need none. In that case don't add a changeset to clear it; the rules above decide. It also can't see a missing changeset for `packages/*` changes (ignored, per the rule above). If the shallow checkout has no merge base after the fetch, run `git fetch --deepen=200 origin main`.

## Independent fixtures and platform checks

- **Third-party formats**: In the first end-to-end slice, read a fixture produced by the actual third party and have that third party open one file the app emits. Record its version and use disposable data. Keep the full acceptance matrix as a release gate; an app-only round trip is regression coverage, not compatibility evidence. For Anki packages, run `bun run verify:anki-desktop` ([setup and coverage](../../packages/anki-interop/fixtures/README.md)).
- **Platform-sensitive interop**: Before review, run `bun run verify:linux-interop` for changes to SQLite opening, native interop dependencies, or package encoding/decoding. It tests `HEAD` (or a supplied commit) with that commit’s pinned Bun in a disposable Linux container. Use the existing Linux CI job as the merge gate.
- **Analytics**: Use a hand-calculated fixture at the first end-to-end slice. For Review totals, include attached, detached, undone, and cram rows; assert the expected attribution and exclusions per metric instead of deriving expectations from another implementation query.

## Code review

- **Shared-code extractions**: commit a behavior-preserving move separately from protocol or behavior changes so reviewers can isolate the behavior diff. Make the split while writing the commits, before the first push. Use the existing targeted tests to check the extraction.
- **Pushed history**: once a PR is open, don't rewrite pushed history (no rebase or force-push to split or retitle commits). Add later fixes as new commits with the correct Conventional Commit type and scope. If an earlier commit hides a behavior change inside a `refactor`, or carries the wrong type or scope, name it in the PR body.
- **Reviewing pushed commits**: report a mixed commit, or a wrong commit type or scope, on an already-pushed commit as a note only. Don't list it as a finding or ask for a fix. The exception is when the PR body doesn't mention the hidden behavior change; then the fix is to update the PR body, still without rewriting history.
- **Generated files**: `.gitattributes` marks noisy generated files `-diff` so they stay out of review diffs. Add new generated paths there.

## Worktree & PR notes

- **Playwright retries**: a test that passes only on retry, locally or in CI, is a bug even though `bun run verify` passes. After a local run with `CI` set (agent runs set it, so retries and traces are on), the failing attempt's error is already on disk in `apps/e2e/test-results/<test>/error-context.md` (or `packages/ui/test-results/<test>/error-context.md` for story tests), next to its `trace.zip`. Read it and quote the error (in the `Flaky E2E` issue you file, or in a comment on the open issue that already names the test) before starting any other Playwright run, including `bun run verify` and a reproduction run, because every Playwright run empties `test-results/` (even one that matches no tests) and the error is lost. For a flake you saw only in CI, download `playwright-failure-diagnostics-*` from the CI run instead (it expires after 7 days). Unless an open issue already names that test (check with `gh issue list --state open --search "<spec>"`), file one titled `Flaky E2E: <spec>:<line> <test title>` with the labels `bug` and `needs-triage`, include the failing attempt's quoted error, and then continue with your task. To reproduce a flake, or to confirm a fix for one, run the spec against a current build with `--repeat-each=20 --retries=0 --workers=4` (e.g. `bun run --cwd apps/e2e e2e <spec> --repeat-each=20 --retries=0 --workers=4`); anything below 20/20 passing means the test is still flaky.
- **Parallel Playwright**: assign each worktree distinct free ports, e.g. `PLAYWRIGHT_E2E_PORT=14100 PLAYWRIGHT_GALLERY_PORT=14173 bun run verify` in one lane and `24100` / `24173` in another. An occupied port fails instead of attaching to another worktree. When several lanes run at once, also cap each lane's workers with `PLAYWRIGHT_WORKERS=2` (a count or a percentage such as `25%`): oversubscribed CPU makes unrelated offline and UI specs time out. `PLAYWRIGHT_REUSE_SERVER=1` is a local debugging opt-in, ignored in CI; leave it off for verification. To verify server startup even with a warm Turbo cache, run `bun run e2e --force` or `bun run test:browser --force` with the corresponding port override.
- **Fresh git worktrees & lockfile merges**: run `bun install --frozen-lockfile` immediately after `git worktree add`, and again after merging any branch that updates `bun.lock`, so workspace dependencies and lefthook hooks stay in sync.
- **Slice sizing**: Keep `/to-tickets` vertical slices scoped to ~15–20 minute single-session chunks (splitting heavy schema migrations/schedulers from large multi-screen UIs when combined). When parallel tickets need the same helper (request-body parsing, a shared error code, a shared projection or validator), put it in the ticket they all depend on, so sibling tickets reuse one implementation.
- **PR creation**: use `gh pr create --body-file - <<'EOF'` (not `--body "$(cat <<'EOF'...)"`) so backticks in Markdown PR bodies never trigger shell command substitution.
