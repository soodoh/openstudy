# Workflow conventions

OpenStudy-specific implementation, verification, and review rules that complement the vendored skills in `.agents/skills/`.

## Vendored skills policy

`.agents/skills/` is vendored from `mattpocock/skills` and tracked by `skills-lock.json`. Keep `.agents/skills/` unmodified so upstream skill updates apply cleanly:

- Put OpenStudy workflow, verification, and review rules in `docs/agents/` or `CODING_STANDARDS.md`.
- Encode mechanical checks and repo-specific path lists in scripts, linters, or tests rather than skill prose.

## Implementation

- **Ready-for-agent tickets**: derive test seams directly from the acceptance criteria and proceed; pause to confirm seams only when genuinely ambiguous.
- **Verification**: run typechecking and targeted test files regularly during implementation, and run `bun run verify` once before committing.
- **Post-review follow-ups**: after `/code-review`, commit fixes on top. If a review returns `BLOCK`, or follow-up fixes add or change config or non-trivial code, re-run the affected review axis on the follow-up diff so no unreviewed changes or open `BLOCK` verdicts remain.
- **CI workflow changes**: when pushing changes that add or modify `.github/workflows/`, wait for the CI run to finish green (`gh run watch`) before closing the issue.
- **Wrap-up**: when closing out an implemented ticket, push the branch, watch CI finish green (`gh run watch`), post a summary comment citing commit SHAs and verification results (`gh issue comment <n> --body-file -`), and close the issue (`gh issue close <n>`).

## Code review diff preparation

Materialize committed diffs for `/code-review` with:

```sh
DIFF_FILE=$(bun run --silent review:diff <fixed-point>)
```

`bun run review:diff` validates `<fixed-point>`, confirms `<fixed-point>...HEAD` is non-empty, excludes OpenStudy's noisy/generated files (`bun.lock`, `LICENSE`, `**/routeTree.gen.ts`, `packages/db/drizzle/meta/*_snapshot.json`), and writes the `Excluded paths:` header, `Commits:` list (`git log --oneline <fixed-point>..HEAD`), stat, and diff to a temp file. For large multi-ticket milestone reviews, pass `--prod-only` (`bun run --silent review:diff --prod-only <fixed-point>`) to keep the full `--stat` while excluding `**/*.{test,spec,story}.{ts,tsx}` from the inline diff body so reviewers spend context on production code first. Pass extra noisy pathspecs after `<fixed-point>` if needed, and delete the temp file's parent directory after aggregating review results.

## Worktree & PR notes

- **Fresh git worktrees**: run `bun install --frozen-lockfile` immediately after `git worktree add` so workspace dependencies and lefthook hooks are present before running tests.
- **`worker` subagents**: `worker` runs with `Inherit skills: false`, so pass `.agents/skills/tdd/SKILL.md` as an explicit file-path context pointer rather than asking it to call a Skill tool.
- **PR creation**: use `gh pr create --body-file - <<'EOF'` (not `--body "$(cat <<'EOF'...)"`) so backticks in Markdown PR bodies never trigger shell command substitution.
