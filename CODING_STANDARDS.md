# Coding Standards

Judgement-call review rules for OpenStudy. Read during `/code-review`; mechanical checks (imports, licenses, Nitro bundle isolation, scheduler determinism, `setResponseStatus` loader narrowing, formatting) live in `biome.json` and `tooling/config/src/workspace-boundaries.ts`.

## Command-seam invariant ownership

Every **Collection** write invariant belongs inside `@openstudy/db` (`executeCollectionCommand` in `packages/db/src/commands.ts` and its aggregate handlers in `packages/db/src/commands/*.ts`), never solely in an `apps/web` service or HTTP route:

- Sanitize Rich Text **Note** fields (`sanitizeNoteFields`), validate **Card** generation against `@openstudy/card-runtime`, and recompute normalized sort fields inside command execution so direct callers, offline sync (M7), and public REST (M8) cannot bypass invariants.
- Pass `baseRevision` on stateful mutations (study ratings, bury/suspend, undo, edits) and verify cross-entity ownership (e.g. `attempts.cardId === cardId` alongside `collectionId`).
- Guard eligibility before mutating (reject rating trashed, suspended, currently buried, or mismatched **Filtered Deck** **Cards**).
- When adding M3+ write invariants (**Media Asset** write-before-publish, **Orphaned Card** moves to **Trash**, **Trash** media pinning), enforce them inside the command transaction rather than relying on caller pre-checks alone.

## Glossary vocabulary

Use the canonical terms in `GLOSSARY.md` across types, function/component names, API payloads, error messages, and UI copy. Reject terms on the glossary's _Avoid_ list (e.g. `Account` -> **User**, `Workspace` -> **Collection**, `Model`/`Card Type` -> **Note Type**, `Empty Card` -> **Orphaned Card**, `Recycle Bin`/`Archive` -> **Trash**).

## Shared-seam reuse

Before adding a helper in a route, service, or DB query module, check and reuse existing seams:

- Active-**User** & **Collection** resolution: `apps/web/src/server/collection-access.ts` (`resolveUserCollectionId`, `resolveMutationCollectionId`)
- Command-error HTTP status, mutation failures & JSON payloads: `apps/web/src/server/route-helpers.ts` (`mapCommandErrorToHttpStatus`, `mapCommandFailure`, `commandErrorResponse`)
- Loader HTTP `>= 400` status narrowing: `apps/web/src/lib/http-error.ts` (`getHttpErrorStatus`)
- Client operation IDs: `apps/web/src/lib/operation-id.ts` (`createOperationId`)
- DB row hydration & JSON parsing: `packages/db/src/row-mappers.ts`
- Domain labels, constants & Media Asset validators: `@openstudy/domain` (`RATING_LABELS`, `normalizeMediaFilename`, `normalizeMediaMimeType`, `isValidMediaAssetIdentifier`)
- Canonical `openstudy-media://` extraction/rewriting & HTML tag/attribute scanning: `@openstudy/card-runtime` (`extractMediaAssetIds*`, `rewriteMediaAssetUris`, `rewriteAudioCues`, `findHtmlTagEnd`, `parseHtmlTagAttributes`)
- Collection-owned Media Asset capability signing: `apps/web/src/server/media-service.ts` (`signOwnedMediaAssets`)
- Binary PNG/TTF browser test fixtures: `@openstudy/config/test-media-fixtures` (`createTestPngBytes`, `createTestTrueTypeFontBytes`)

## Module cohesion

- Keep `apps/web/src/server/*-fns.ts` split by domain concern (`auth-fns.ts` vs `collection-fns.ts`) rather than piling unrelated server functions into one bridge file.
- Keep Collection commands (`packages/db/src/commands/*.ts` via `CommandHandlerMap`), domain validation (`packages/domain/src/validation/*.ts` via `CommandValidatorMap`), and the web study service (`apps/web/src/server/study/*.ts` behind `study-service.ts`) split by aggregate/concern. Add new commands to their aggregate handler/validator map rather than introducing central `switch` cascades or growing the thin facade/dispatcher files.
