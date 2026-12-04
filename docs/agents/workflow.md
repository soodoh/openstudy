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

## Code review diff preparation

Materialize committed diffs for `/code-review` with:

```sh
DIFF_FILE=$(bun run --silent review:diff <fixed-point>)
```

`bun run review:diff` validates `<fixed-point>`, confirms `<fixed-point>...HEAD` is non-empty, excludes OpenStudy's noisy/generated files (`bun.lock`, `LICENSE`, `**/routeTree.gen.ts`, `packages/db/drizzle/meta/*_snapshot.json`), and writes the stat + diff (with an `Excluded paths:` header) to a temp file. Pass extra noisy pathspecs after `<fixed-point>` if needed, and delete the temp file's parent directory after aggregating review results.
