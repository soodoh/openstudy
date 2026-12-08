# Coding Standards

Judgement-call review rules for OpenStudy. Read during `/code-review`; mechanical checks (imports, licenses, Nitro bundle isolation, scheduler determinism, `setResponseStatus` loader narrowing, unambiguous `GLOSSARY.md` _Avoid_ compounds, `<= 1,000`-line UI component ceiling, Pending Change version dispatch outside the offline kind table, formatting) live in `biome.json` and `tooling/config/src/workspace-boundaries.ts`.

## Command-seam invariant ownership

Every **Collection** write invariant belongs inside `@openstudy/db` (`executeCollectionCommand` in `packages/db/src/commands.ts` and its aggregate handlers in `packages/db/src/commands/*.ts`), never solely in an `apps/web` service or HTTP route:

- Sanitize Rich Text **Note** fields (`sanitizeNoteFields`), validate **Card** generation against `@openstudy/card-runtime`, and recompute normalized sort fields inside command execution so direct callers, offline sync (M7), and public REST (M8) cannot bypass invariants.
- Pass `baseRevision` on stateful mutations (study ratings, bury/suspend, undo, edits) and verify cross-entity ownership (e.g. `attempts.cardId === cardId` alongside `collectionId`).
  - Exception: public REST (`/api/v1`) writes pass `baseRevision: null` (`executePublicApiCommand`). Their optimistic-concurrency check is the per-resource `If-Match` ETag, which `runConditionalWrite` compares inside the same immediate transaction as the command; the Collection-wide revision would refuse writes over unrelated changes.
- Guard eligibility before mutating (reject rating trashed, suspended, currently buried, or mismatched **Filtered Deck** **Cards**).
- Whenever adding a new `ReviewKind` or logging `rating: null` **Reviews** (`manual`, `rescheduled`), audit every `reviews`-reading query (`rated:<N>`, bulk `replay_history`, analytics/True Retention) so null-rating rows and `Reset / Forget` (`cardStateBefore === "new"`) boundaries are handled explicitly.
- When adding M3+ write invariants (**Media Asset** write-before-publish, **Orphaned Card** moves to **Trash**, **Trash** media pinning), enforce them inside the command transaction rather than relying on caller pre-checks alone.
- A handler's replica tracking must match its `replica` value in `packages/domain/src/command-catalog.ts`: `tracked` handlers call `ctx.recordReplicaChanges` on every successful path, `untracked` handlers never do (`executeCollectionCommand` throws if they try), and `partial` entries say which paths record. `apps/web/src/server/command-replica-tracking.test.ts` checks each command against a pull; give a new command a probe there.

## Destructive identity changes

When a diff reconciles imported identity or changes replacement, Trash, or purge, review the affected lifecycle paths: active, trashed, purged, and detached. For replacement, include a repeated confirmation, an exact overlap, and a near-match from a distinct Card or event. Assert observable outcomes: lifetime Review counts stay correct, retained history stays detached, and a repeat import does not recreate deliberately purged Cards. Match on verified identity and event evidence; report ambiguity rather than equating records by timestamp or display text.

## Glossary vocabulary

Use the canonical terms in `GLOSSARY.md` across types, function/component names, API payloads, error messages, and UI copy. Unambiguous banned compounds (`Workspace`, `EmptyCard`, `RecycleBin`, `CramDeck`, `VirtualDeck`, `SmartDeck`, `OptionsGroup`, `Revlog`, `CardType`, `MaskSet`, `ShapeGroup`, `BaseDeck`, `ProblemCard`, `StuckCard`) are rejected automatically by `workspace-boundaries.ts`; reviewers still catch contextual single-word drift (e.g. `Account` -> **User**, `Model` -> **Note Type**, `Folder` -> **Deck**, `Archive` -> **Trash**, `Draft` -> **Pending Change**).

## Exhaustive domain-union dispatch

When dispatching on a closed domain union (`NoteTypeKind`, `NoteFieldKind`, `CardState`, search filter predicates, bulk-action kinds), use an exhaustive `Record<Union, ...>` map or `switch` with a `never` guard instead of partial `if (kind === "a" || kind === "b")` checks so `turbo run typecheck` catches cross-ticket gaps when a new variant is added.

The device behaviour of a Pending Change version is one `PendingKind` entry in `apps/web/src/offline/pending-kinds.ts` (its module lives under `pending-kinds/`). Callers use the ledger operations (`pending-overlay`, `pending-upload`, `pending-resolution`, `sync-ledger`); code elsewhere in `apps/web/src/offline` must not `switch` on `edit.version` or list `case OFFLINE_*_VERSION`. Narrowing to one version is fine. `bun run test` enforces this (`checkPendingKindDispatch` in `tooling/config/src/workspace-boundaries.ts`).

## Shared-seam reuse

Before adding a helper in a route, service, or DB query module, check and reuse existing seams:

- Active-**User** & **Collection** resolution: `apps/web/src/server/collection-access.ts` (`resolveUserCollectionId`, `resolveMutationCollectionId`)
- Acting as the signed-in **User**: the handles `runtime.admit` binds (`gate.collection`, `gate.account`, `gate.admin`; see [`docs/web-runtime.md`](docs/web-runtime.md#route-import-boundary-nitro-bundle-isolation)). Never add a User, admin-User, or Media viewer parameter to a runtime handle method; declare User-scoped work on `CollectionHandle`, `AccountHandle`, or `AdminHandle` with one capability-table entry in `apps/web/src/server/session-user-handle.ts`, and write not-ready results only through its constructors (`apps/web/src/server/not-ready.ts`).
- Command-error HTTP status, mutation failures, JSON payloads & request parsing: `apps/web/src/server/route-helpers.ts` (`mapCommandErrorToHttpStatus`, `mapCommandFailure`, `commandErrorResponse`, `parseOptionalBaseRevision`, `parseStringArray`, `readMediaUploadForm`)
- Public API (`/api/v1`): each concern has one owning module under `apps/web/src/server/public-api/` (scope implication in `@openstudy/domain` `api-scopes.ts`; problems, ETags, `If-Match`, `Idempotency-Key`, list cursors, cascade confirmation tokens, Note field/Tag input, Media Asset reads, OpenAPI helpers). New endpoints reuse those owners for every response, check, cursor, and token, and answer with `problem+json` rather than the cookie-session `route-helpers.ts` gates or `{ error }` JSON. The module map is in [`docs/web-runtime.md`](docs/web-runtime.md#public-api-apiv1).
- Trash rules: `@openstudy/domain` `planTrashChange` is the only Trash and restore cascade (ADR-0005). The SQLite adapter `packages/db/src/trash-rows.ts` (`sqliteTrashRows`, `applyTrashPatch`, `runTrashChange`) and the offline overlay `apps/web/src/offline/offline-trash.ts` only load rows and apply its patch; `trashChangeTarget` is the shared "already in that state" check. `computeDeckTrashImpact` (`packages/db/src/deck-trash-impact.ts`) is its `trash_deck` plan without writing, which the `/api/v1` Deck trash preview binds. Do not write Trash cascades or recompute Deck trash impact elsewhere.
- Loader HTTP `>= 400` status narrowing: `apps/web/src/lib/http-error.ts` (`getHttpErrorStatus`)
- Client operation IDs & Note Editor API helpers: `apps/web/src/lib/operation-id.ts` (`createOperationId`), `apps/web/src/lib/note-editor-client.ts`
- DB row hydration, JSON parsing & command helpers: `packages/db/src/row-mappers.ts`, `packages/db/src/commands/shared.ts` (`nextNewCardPosition`, `loadActiveDeckSet`, `resolveFallbackActiveDeckId`, `collectDeckSubtreeIds`, `requireVerifiedDependencies`)
- Deck tree, sort-field, and fallback-Deck rules shared by the Instance and the offline overlay: `@openstudy/domain` (`deckSubtreeIds`, `resolveSortField`, `computeSortFieldNormalized`, `activeDeckSet`)
- Shared structured search engine & Collection search query: `@openstudy/domain` (`parseSearchQuery`, `evaluateSearchQuery`, `serializeFilterChips`) and `packages/db/src/browser-queries.ts` (`evaluateCollectionSearchCardIds`)
- Domain labels, constants & Media Asset / IO validators: `@openstudy/domain` (`RATING_LABELS`, `normalizeMediaFilename`, `normalizeMediaMimeType`, `isValidMediaAssetIdentifier`, `parseImageOcclusionPayload`)
- Canonical `openstudy-media://` extraction/rewriting, HTML/Mustache parsing & synchronous card generation: `@openstudy/card-runtime` (`extractMediaAssetIds*`, `rewriteMediaAssetUris`, `rewriteAudioCues`, `findHtmlTagEnd`, `parseHtmlTagAttributes`, `parseTagExpression`, `listCardsSync`, `resolveCardTemplateName`, `containsMathJax`); one Note's Card changes and their Home Decks for every edit path: `planNoteCards`; Note Type conversion's new-Card Home Decks and Card transitions: `planConversionCardChanges`
- Collection-owned Media Asset capability signing (returns `{ urls, mimeTypes, expiresAt }` — reuse `mimeTypes` instead of re-querying DB): `apps/web/src/server/media-service.ts` (`signOwnedMediaAssets`)
- Shared UI chrome, shortcuts, focus trapping, Card scheduling info & Note Editor plug-ins: `@openstudy/ui` (`ShortcutProvider`, `useShortcutScope`, `useFocusTrap`, `CardSchedulingInfoPanel`, `NoteEditor` `customFieldEditors`)
- Binary PNG/TTF/WAV/WebM browser test fixtures: `@openstudy/config/test-media-fixtures` (`createTestPngBytes`, `createTestTrueTypeFontBytes`, `createTestWavBytes`, `createTestWebmVideoBytes`)

## Module cohesion

- Keep `apps/web/src/server/*-fns.ts` and `apps/web/src/server/*-service.ts` split by domain concern (`auth-fns.ts` vs `collection-fns.ts`; `collection-service.ts`, `deck-preset-service.ts`, `browser-service.ts`, `browser-bulk-service.ts`, `filtered-deck-service.ts`, `note-type-service.ts`, `trash-service.ts`, `media-service.ts`, `study-service.ts`) rather than piling unrelated handlers into one service or bridge file. Keep `apps/web/src/server/runtime-types/*.ts` split by domain and re-exported through `apps/web/src/server/runtime-registry.ts`.
- Keep Collection commands (`packages/db/src/commands/*.ts` via `CommandHandlerMap`), domain validation (`packages/domain/src/validation/*.ts` via `CommandValidatorMap`), and the web study service (`apps/web/src/server/study/*.ts` behind `study-service.ts`) split by aggregate/concern. Add new commands to their aggregate handler/validator map and classify them in `packages/domain/src/command-catalog.ts` (`COMMAND_CATALOG`: checkpoint, transport, replica tracking, and replay for Pending Change commands) rather than introducing central `switch` cascades or growing thin facade files. Derive classification (generic endpoint access, checkpoint rules, base-revision requirement, reseed replay, device-authored commands) from the catalog rather than adding per-type tables.
- Keep complex multi-panel UI views and editors in `packages/ui/src/components/` split into focused subcomponents and pure state helpers (`packages/ui/src/lib/*.ts`) rather than growing 1,000+ line single-file components (enforced via `workspace-boundaries.ts`).
