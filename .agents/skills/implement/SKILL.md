---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
disable-model-invocation: true
---

Implement the work described by the user in the spec or tickets.

If the user passes a ticket reference, fetch it from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Call the Skill tool with "tdd" where possible. On `ready-for-agent` tickets, derive the test seams directly from the acceptance criteria and proceed; pause to confirm seams only when they are genuinely ambiguous.

Run typechecking regularly, targeted test files regularly, and the repo's full verification command (`bun run verify` when defined) once before committing.

Once done, commit your work to the current branch.

Then call the Skill tool with "code-review" to review the work. Commit any fixes on top. If a review returns `BLOCK`, or follow-up fixes add or change config or non-trivial code, re-run the affected review axis on the follow-up diff so no unreviewed changes or open `BLOCK` verdicts remain.

When pushing changes that add or modify CI workflows, wait for the CI run to complete green (`gh run watch`) before closing the issue.
