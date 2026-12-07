# Coding Standards

Judgement-call review rules for OpenStudy. Read during `/code-review`; mechanical checks (imports, licenses, Nitro bundle isolation, scheduler determinism, `setResponseStatus` loader narrowing, unambiguous `GLOSSARY.md` _Avoid_ compounds, `<= 1,000`-line UI component ceiling, formatting) live in `biome.json` and `tooling/config/src/workspace-boundaries.ts`.

## Command-seam invariant ownership

Every **Collection** write invariant belongs inside `@openstudy/db` (`executeCollectionCommand` in `packages/db/src/commands.ts` and its aggregate handlers in `packages/db/src/commands/*.ts`), never solely in an `apps/web` service or HTTP route:

- Sanitize Rich Text **Note** fields (`sanitizeNoteFields`), validate **Card** generation against `@openstudy/card-runtime`, and recompute normalized sort fields inside command execution so direct callers, offline sync (M7), and public REST (M8) cannot bypass invariants.
- Pass `baseRevision` on stateful mutations (study ratings, bury/suspend, undo, edits) and verify cross-entity ownership (e.g. `attempts.cardId === cardId` alongside `collectionId`).
- Guard eligibility before mutating (reject rating trashed, suspended, currently buried, or mismatched **Filtered Deck** **Cards**).
- Whenever adding a new `ReviewKind` or logging `rating: null` **Reviews** (`manual`, `rescheduled`), audit every `reviews`-reading query (`rated:<N>`, bulk `replay_history`, analytics/True Retention) so null-rating rows and `Reset / Forget` (`cardStateBefore === "new"`) boundaries are handled explicitly.
- When adding M3+ write invariants (**Media Asset** write-before-publish, **Orphaned Card** moves to **Trash**, **Trash** media pinning), enforce them inside the command transaction rather than relying on caller pre-checks alone.

## Destructive identity changes

When a diff reconciles imported identity or changes replacement, Trash, or purge, review the affected lifecycle paths: active, trashed, purged, and detached. For replacement, include a repeated confirmation, an exact overlap, and a near-match from a distinct Card or event. Assert observable outcomes: lifetime Review counts stay correct, retained history stays detached, and a repeat import does not recreate deliberately purged Cards. Match on verified identity and event evidence; report ambiguity rather than equating records by timestamp or display text.

## Glossary vocabulary

Use the canonical terms in `GLOSSARY.md` across types, function/component names, API payloads, error messages, and UI copy. Unambiguous banned compounds (`Workspace`, `EmptyCard`, `RecycleBin`, `CramDeck`, `VirtualDeck`, `SmartDeck`, `OptionsGroup`, `Revlog`, `CardType`, `MaskSet`, `ShapeGroup`, `BaseDeck`, `ProblemCard`, `StuckCard`) are rejected automatically by `workspace-boundaries.ts`; reviewers still catch contextual single-word drift (e.g. `Account` -> **User**, `Model` -> **Note Type**, `Folder` -> **Deck**, `Archive` -> **Trash**, `Draft` -> **Pending Change**).

## Exhaustive domain-union dispatch

When dispatching on a closed domain union (`NoteTypeKind`, `NoteFieldKind`, `CardState`, search filter predicates, bulk-action kinds), use an exhaustive `Record<Union, ...>` map or `switch` with a `never` guard instead of partial `if (kind === "a" || kind === "b")` checks so `turbo run typecheck` catches cross-ticket gaps when a new variant is added.

## Shared-seam reuse

Before adding a helper in a route, service, or DB query module, check and reuse existing seams:

- Active-**User** & **Collection** resolution: `apps/web/src/server/collection-access.ts` (`resolveUserCollectionId`, `resolveMutationCollectionId`)
- Command-error HTTP status, mutation failures, JSON payloads & request parsing: `apps/web/src/server/route-helpers.ts` (`mapCommandErrorToHttpStatus`, `mapCommandFailure`, `commandErrorResponse`, `parseOptionalBaseRevision`, `parseStringArray`, `readMediaUploadForm`)
- Public API PAT scopes, verifiers & session-only gates: `@openstudy/domain` `api-scopes.ts` (`parseApiScopes`, `grantsApiScope`, `missingApiScopes`, `API_SCOPES`; the only place scope implication lives), `apps/web/src/server/personal-access-tokens.ts` (`hashPersonalAccessTokenSecret`, `PERSONAL_ACCESS_TOKEN_PREFIX`), and `route-helpers.ts` (`requireBrowserSessionApiRequest` rejects any `Authorization` header)
- Public API (`/api/v1`) pipeline: `apps/web/src/server/public-api/` (`PublicApiOperation` registered in `operations.ts`; `PublicApiProblem`, `notFoundProblem`, and `insufficientScopeProblem` in `problem.ts`; `resourceResponse`/`computeStrongEtag`/`jsonResponse` in `responses.ts`; `ctx.requireScopes` for scopes that depend on the request; `requireIfMatch`/`runConditionalWrite`/`ifMatchParameter`/`conditionalWriteProblems` in `conditional-write.ts` for every `PATCH`/`DELETE`; optional `Idempotency-Key` on creates and uploads via `withIdempotencyKey`/`idempotencyKeyParameter`/`idempotencyProblems` in `idempotency.ts`; `executePublicApiCommand` in `commands.ts` for domain commands; JSON write bodies via `readJsonObjectBody`/`unacceptedMemberErrors`/`memberPointer` in `request-body.ts` and `validationFailedProblem` in `problem.ts`; each operation's `openapi` doc built with the `openapi.ts` helpers `documentResource`/`documentJson`/`documentProblems`/`schemaRef`/`idPathParameter`; Bearer verification via `authenticatePersonalAccessToken` in `personal-access-tokens.ts`). Do not use the cookie-session `route-helpers.ts` gates or `{ error }` JSON there.
- Public API list pagination & input errors: `apps/web/src/server/public-api/pagination.ts` (`readListQuery` parses `limit`/`cursor`/filters and binds HMAC cursors to the Collection, resource, and filter set; `keysetAfter` for the `(created_at, id)` keyset SQL; `PAGINATION_PARAMETERS` and `pageSchema` for OpenAPI) and `validationFailedProblem` in `problem.ts` for every `422`. Every list endpoint reuses these rather than parsing query parameters or minting cursors itself.
- Public API cascade confirmation (changes that move related records to Trash, e.g. Note trash, orphaning Note edits, Deck subtree trash): `apps/web/src/server/public-api/confirmation.ts` (`runCascadeConfirmation` gives the `409 confirmation_required` impact preview and the confirmed write, with the `OpenStudy-Confirmation` token bound to the PAT, target, change, ETag, and impact and made single use by running the confirmed command with `ConfirmedWrite.operationId`; `confirmationHeaderParameter`/`cascadeIfMatchParameter`/`confirmationProblems` for OpenAPI). Do not mint or verify confirmation tokens elsewhere.
- Public API Media Assets: `apps/web/src/server/public-api/media.ts` (`readMediaAssetProjection` is the only `/api/v1` Media Asset read: metadata without storage paths or signed URLs, its strong ETag via `resourceResponse`, and null for missing, foreign, or malformed IDs; `mediaSchemas.MediaAsset` for responses). Media upload and delete operations append to `mediaOperations` there.
- Loader HTTP `>= 400` status narrowing: `apps/web/src/lib/http-error.ts` (`getHttpErrorStatus`)
- Client operation IDs & Note Editor API helpers: `apps/web/src/lib/operation-id.ts` (`createOperationId`), `apps/web/src/lib/note-editor-client.ts`
- DB row hydration, JSON parsing & command helpers: `packages/db/src/row-mappers.ts`, `packages/db/src/commands/shared.ts` (`resolveSortFieldNormalized`, `nextNewCardPosition`, `loadActiveDeckSet`, `resolveFallbackActiveDeckId`, `collectDeckSubtreeIds`, `requireVerifiedDependencies`)
- Shared structured search engine & Collection search query: `@openstudy/domain` (`parseSearchQuery`, `evaluateSearchQuery`, `serializeFilterChips`) and `packages/db/src/browser-queries.ts` (`evaluateCollectionSearchCardIds`)
- Domain labels, constants & Media Asset / IO validators: `@openstudy/domain` (`RATING_LABELS`, `normalizeMediaFilename`, `normalizeMediaMimeType`, `isValidMediaAssetIdentifier`, `parseImageOcclusionPayload`)
- Canonical `openstudy-media://` extraction/rewriting, HTML/Mustache parsing & synchronous card generation: `@openstudy/card-runtime` (`extractMediaAssetIds*`, `rewriteMediaAssetUris`, `rewriteAudioCues`, `findHtmlTagEnd`, `parseHtmlTagAttributes`, `parseTagExpression`, `listCardsSync`, `resolveCardTemplateName`, `containsMathJax`)
- Collection-owned Media Asset capability signing (returns `{ urls, mimeTypes, expiresAt }` — reuse `mimeTypes` instead of re-querying DB): `apps/web/src/server/media-service.ts` (`signOwnedMediaAssets`)
- Shared UI chrome, shortcuts, focus trapping, Card scheduling info & Note Editor plug-ins: `@openstudy/ui` (`ShortcutProvider`, `useShortcutScope`, `useFocusTrap`, `CardSchedulingInfoPanel`, `NoteEditor` `customFieldEditors`)
- Binary PNG/TTF/WAV/WebM browser test fixtures: `@openstudy/config/test-media-fixtures` (`createTestPngBytes`, `createTestTrueTypeFontBytes`, `createTestWavBytes`, `createTestWebmVideoBytes`)

## Module cohesion

- Keep `apps/web/src/server/*-fns.ts` and `apps/web/src/server/*-service.ts` split by domain concern (`auth-fns.ts` vs `collection-fns.ts`; `collection-service.ts`, `deck-preset-service.ts`, `browser-service.ts`, `browser-bulk-service.ts`, `filtered-deck-service.ts`, `note-type-service.ts`, `trash-service.ts`, `media-service.ts`, `study-service.ts`) rather than piling unrelated handlers into one service or bridge file. Keep `apps/web/src/server/runtime-types/*.ts` split by domain and re-exported through `apps/web/src/server/runtime-registry.ts`.
- Keep Collection commands (`packages/db/src/commands/*.ts` via `CommandHandlerMap`), domain validation (`packages/domain/src/validation/*.ts` via `CommandValidatorMap`), and the web study service (`apps/web/src/server/study/*.ts` behind `study-service.ts`) split by aggregate/concern. Add new commands to their aggregate handler/validator map rather than introducing central `switch` cascades or growing thin facade files.
- Keep complex multi-panel UI views and editors in `packages/ui/src/components/` split into focused subcomponents and pure state helpers (`packages/ui/src/lib/*.ts`) rather than growing 1,000+ line single-file components (enforced via `workspace-boundaries.ts`).
