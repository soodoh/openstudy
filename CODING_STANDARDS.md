# Coding Standards

Judgement-call review rules for OpenStudy. Read during `/code-review`; mechanical checks (imports, licenses, Nitro bundle isolation, scheduler determinism, `setResponseStatus` loader narrowing, formatting) live in `biome.json` and `tooling/config/src/workspace-boundaries.ts`.

## Command-seam invariant ownership

Every **Collection** write invariant belongs inside `@openstudy/db` (`executeCollectionCommand` in `packages/db/src/commands.ts`), never solely in an `apps/web` service or HTTP route:

- Sanitize Rich Text **Note** fields (`sanitizeNoteFields`), validate **Card** generation against `@openstudy/card-runtime`, and recompute normalized sort fields inside command execution so direct callers, offline sync (M7), and public REST (M8) cannot bypass invariants.
- Pass `baseRevision` on stateful mutations (study ratings, bury/suspend, undo, edits) and verify cross-entity ownership (e.g. `attempts.cardId === cardId` alongside `collectionId`).
- Guard eligibility before mutating (reject rating trashed, suspended, currently buried, or mismatched **Filtered Deck** **Cards**).
- When adding M3+ write invariants (**Media Asset** write-before-publish, **Orphaned Card** moves to **Trash**, **Trash** media pinning), enforce them inside the command transaction rather than relying on caller pre-checks alone.

## Glossary vocabulary

Use the canonical terms in `GLOSSARY.md` across types, function/component names, API payloads, error messages, and UI copy. Reject terms on the glossary's _Avoid_ list (e.g. `Account` -> **User**, `Workspace` -> **Collection**, `Model`/`Card Type` -> **Note Type**, `Empty Card` -> **Orphaned Card**, `Recycle Bin`/`Archive` -> **Trash**).

## Shared-seam reuse

Before adding a helper in a route, service, or DB query module, check and reuse existing seams:

- Active-**User** & **Collection** resolution: `apps/web/src/server/collection-access.ts`
- Command-error HTTP status & JSON payloads: `apps/web/src/server/route-helpers.ts` (`mapCommandErrorToHttpStatus`, `commandErrorResponse`)
- Loader HTTP `>= 400` status narrowing: `apps/web/src/lib/http-error.ts` (`getHttpErrorStatus`)
- Client operation IDs: `apps/web/src/lib/operation-id.ts` (`createOperationId`)
- DB row hydration & JSON parsing: `packages/db/src/row-mappers.ts`
- Domain labels & constants: `@openstudy/domain` (e.g. `RATING_LABELS`)

## Module cohesion

Keep `apps/web/src/server/*-fns.ts` split by domain concern (`auth-fns.ts` vs `collection-fns.ts`) rather than piling unrelated server functions into one bridge file. When a central file (`packages/db/src/commands.ts`, `packages/domain/src/validation.ts`, `apps/web/src/server/study-service.ts`) grows across milestones, split by aggregate/concern before adding parallel feature branches that would collide on it.
