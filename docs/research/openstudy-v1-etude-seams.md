# Research: Shipped OpenStudy v1 Seams for Post-v1 Etude Features

**Audited codebase:** `soodoh/openstudy` `origin/main` at commit `f9fa6738` (`apps/web/package.json` `0.3.38`, `SUPPORTED_SCHEMA_VERSION = 24`, Bun `1.4.5`, `oven/bun:1-slim` non-root `1000:1000` single container with `/data` volume).

**Standing constraints evaluated throughout:**
1. **Offline PWA first-class** — full local IndexedDB **Collection** replica, durable **Pending Change** command sync, Instance-authoritative replay (ADR-0009, ADR-0014).
2. **Single self-contained pure-Bun container** — `oven/bun:1-slim`, `bun:sqlite` + local private media files on `/data` (ADR-0008, `Dockerfile`), zero external DB/object-store/sidecar services.
3. **Strict multi-user Collection isolation** — every **User** has an isolated **Collection** enforced by composite `(collection_id, ...)` foreign keys, PAT/session scoping, and live `user.disabled_at` checks (ADR-0001, ADR-0003).
4. **Clean `.apkg`/`.colpkg` degradation** — native domain model isolated behind the `@openstudy/anki-interop` Anti-Corruption Layer with structured `ExportFinding` reports (ADR-0003, ADR-0013).

## Summary

OpenStudy v1 already shipped several deliberate post-v1 seams—an OpenAPI 3.1 PAT-authenticated `/api/v1` pipeline, an async `CardRuntime` interface with `"programmable"` reserved in `note_types.kind`, decoupled `Attempt`/`Review` tables, a universal opaque `<iframe sandbox="allow-scripts">` with dual-path media delivery, `ts-fsrs` FSRS-6 with opt-in history-replay rescheduling, and per-**Collection** provenance tables for `.apkg`/`.colpkg` merges. However, primary-source inspection surfaces **four load-bearing architectural constraints** that shape post-v1 roadmap decisions (`#375`–`#378`):

1. **Synchronous `bun:sqlite` transactions block async `listCards()`**: `executeCollectionCommand` runs every domain command inside synchronous `sqlite.transaction(...)`, and Note/Card reconciliation calls `listCardsSync()` directly—preventing in-transaction QuickJS-WASM execution for programmable **Note Types**.
2. **Globally unique entity primary keys forbid raw Pack IDs**: `decks`, `notes`, `cards`, `note_types`, `deck_presets`, and `media_assets` use global `id TEXT PRIMARY KEY` (not composite `(collection_id, id)`), so portable JSON Packs **cannot** use author-chosen IDs as native PKs without cross-**User** collisions; they must use per-**Collection** provenance tables like the Anki ACL.
3. **Offline replay is hardwired to FSRS-6 and omits `Attempts` & lifetime `Reviews`**: `review.offline_rate` verifies exact FSRS-6 state/rules and always writes `attemptId: null`; lifetime **Reviews** are server-only (ADR-0014), so FSRS optimization must run server-side and arbitrary scripted schedulers would require re-architecting offline replay.
4. **Zero per-User secret encryption & SSRF boundary**: `config.ts` only loads Instance-level read-only secret files (`*_FILE`). Multi-user BYOK / local-model AI grading requires either Instance-admin-configured local endpoints, browser-side BYOK/WebGPU, or new per-User envelope encryption plus strict SSRF egress controls.

### Seam Readiness Matrix

| Post-v1 Area | Shipped v1 Foundation | Primary Gaps / Blockers | Blocking Ticket |
| --- | --- | --- | --- |
| **1. Agent CLI / MCP & `/api/v1`** | 23 OpenAPI 3.1 endpoints, `osp_` PATs, 14 scopes, rate limiter, `Idempotency-Key`, `If-Match`, `OpenStudy-Confirmation`, signed keyset cursors | No study/rating/undo, stats, full search DSL, Filtered Decks, Trash, Deck overrides/Exam Deadlines, batch writes, or Note Type/Preset mutations | `#375` |
| **2. Programmable Cards & Interactive Note Types** | `note_types.kind = "programmable"` reserved; async `CardRuntime`; decoupled `attempts`; opaque iframe + `MessageChannel` + Blob offline media; `.apkg` export already omits `"programmable"` | `listCardsSync()` inside sync SQLite tx; no script/asset columns or MIME allowlist; iframe bridge only handles single `type_in` string; offline study drops `Attempts`; server QuickJS needs Worker DoS isolation | `#376` |
| **3. Advanced Scheduling** | `ts-fsrs` `^6.0.1` FSRS-6; 17/19/21 weights; Exam Deadlines; Easy Days; `planBulkReschedule` (`memory_state` + `replay_history`); ADR-0014 `reviews` columns | No FSRS optimizer (`ts-fsrs` lacks one; needs WASM/TS in Worker); `cards` & `review.offline_rate` tightly coupled to FSRS-6; queue ignores Note tags/DAGs; single-Card undo snapshots block implicit reviews | `#377` |
| **4. AI / Hybrid Grading** | Decoupled `attempts` (`gradingResultJson.details`); async `CardRuntime.grade`; host-side reveal flow | No per-User encrypted secret store; multi-user SSRF risk on user-supplied base URLs; no consent/AI config schema; must keep `CardRuntime.grade` pure & degrade cleanly offline | `#378` |
| **5. Portable JSON Packs** | Per-Collection Anki provenance tables + 3-way field-hash merge (`reconcile-notes.ts`); `(collection_id, sha256)` media dedup; staged import sessions | Global `id TEXT PRIMARY KEY` prevents raw Pack IDs; needs dedicated Pack provenance tables, media bundle rewriting to `openstudy-media://`, and online-only bulk import sync contract | `#378` |

---

## 1. Public API (`/api/v1`) & PATs vs. Agent CLI / MCP

### Shipped Surface & Controls

The public REST/JSON API is mounted at `/api/v1/*` (`apps/web/src/routes/api/v1/$.ts`) and dispatched through `createPublicApi` (`apps/web/src/server/public-api/index.ts`) in strict pipeline order: route match (`404`/`405`) → Bearer PAT authentication (`401`) → per-**User** rate limit (`429`) → static scope check (`403`) → **Collection** resolution → handler.

- **Authentication & PATs** (`apps/web/src/server/personal-access-tokens.ts`, `apps/web/src/server/public-api/authenticate.ts`):
  - Only `Authorization: Bearer <token>` is accepted; browser cookies never authenticate `/api/v1`.
  - Secrets use prefix `osp_` + 32 random bytes (`base64url`, 256 bits), stored exclusively as unsalted SHA-256 hex in `personal_access_token.secret_hash` (`packages/db/src/schema.ts:132-147`).
  - Mandatory finite expiry: `1..365` days (default `90`); `expiresInDays: null` is rejected.
  - Every request live-checks `revoked_at`, `expires_at`, and `user.disabled_at` via a `JOIN user`.
  - **14 grantable scopes** (`packages/domain/src/api-scopes.ts:9-35`): `decks:{read,write,delete}`, `notes:{read,write,delete}`, `cards:{read,write,delete}`, `note-types:read`, `deck-presets:read`, `media:{read,write,delete}`. `write` and `delete` imply `read` on the same resource only; `write` never implies `delete`; no wildcards.
- **Rate Limits** (`apps/web/src/server/public-api/rate-limit.ts`, `apps/web/src/server/config.ts:75-85`):
  - In-process sliding 60-second window keyed by `userId` across all of a **User**'s PATs (valid under single-container ADR-0008).
  - Defaults: `OPENSTUDY_API_RATE_LIMIT_PER_MIN = 120`, `OPENSTUDY_API_UPLOAD_RATE_LIMIT_PER_MIN = 10` (sublimit). Throttled requests return `429 rate_limited` with `Retry-After` and are not counted.
  - Body limits: `OPENSTUDY_MAX_API_BODY_BYTES = 2 MiB` (max 64 MiB), `OPENSTUDY_API_MAX_UPLOAD_BYTES = 50 MiB` (max 512 MiB).
- **Idempotency** (`apps/web/src/server/public-api/idempotency.ts`, `packages/db/src/schema.ts:153-177`):
  - Optional `Idempotency-Key` header on creates/uploads (`POST /decks`, `POST /notes`, `POST /media`).
  - Backed by `api_idempotency_keys` (24-hour TTL, scoped by `(token_id, operation, key_hash)`), hashing canonical JSON requests (`canonicalStringify`) and reserving `operationId` + entity IDs (`60s` default lease; `5m` for media uploads). Replays return `Idempotent-Replayed: true`; mismatches return `409 idempotency_key_reused`.
- **Optimistic Concurrency & Cascade Confirmation** (`conditional-write.ts`, `confirmation.ts`):
  - Every `PATCH` and `DELETE` requires a strong `If-Match` ETag (`428` if missing, `412` if stale).
  - Cascading deletes (`DELETE /decks/{id}`, `DELETE /notes/{id}`) and orphan-causing edits (`PATCH /notes/{id}`) use a two-step preview protocol: first request returns `409 confirmation_required` with `{ impact: { decks, notes, cards }, etag, confirmationToken, expiresAt }` without writing; second request sends `If-Match` + `OpenStudy-Confirmation` (stateless HMAC-SHA256 bound to PAT, **Collection**, method, params, change payload, ETag, and impact, 5-minute TTL, single-use enforced via `command_receipts`). Dynamic scope checks (e.g., `trashDeck` requiring `cards:delete` and `notes:delete` when non-empty) run before preview and inside the confirmation transaction.
- **Pagination & OpenAPI** (`pagination.ts`, `openapi.ts`):
  - Keyset pagination on `(createdAt, id)` returning `{ items, nextCursor }`, `limit` `1..100` (default `50`). Cursors are HMAC-SHA256 signed (`openstudy:api-cursor:v1`) and bound to `(resource, collectionId, canonicalFilters)`.
  - Self-describing OpenAPI 3.1.0 document served unauthenticated at `GET /api/v1/openapi.json` (`PUBLIC_API_VERSION = "1.0.0"`), with all responses carrying `Cache-Control: no-store` and RFC 9457 `application/problem+json` errors.

#### Complete Shipped `/api/v1` Endpoint Inventory (23 Operations)

| Resource | Operations (`apps/web/src/server/public-api/*.ts`) | Filters / Special Controls |
| --- | --- | --- |
| **Meta** | `GET /openapi.json` (`getOpenApiDocument`) | Unauthenticated |
| **Decks** | `GET /decks`, `POST /decks`, `GET /decks/{id}`, `PATCH /decks/{id}`, `DELETE /decks/{id}` | Filters: `parent`, `topLevel`. `POST` supports `Idempotency-Key`. `PATCH`/`DELETE` require `If-Match`; `DELETE` uses `OpenStudy-Confirmation` & blocks Default Deck (`409 default_deck_protected`). Excludes `overrides` (daily limits, `desiredRetention`, **Exam Deadlines**). |
| **Notes** | `GET /notes`, `POST /notes`, `GET /notes/{id}`, `PATCH /notes/{id}`, `DELETE /notes/{id}` | Filters: `noteType`, `tag`, `text` (no full search DSL). `POST` rejects `programmable` **Note Types** (`notes.ts:499`) and derives deterministic RFC 9562 UUIDv8 **Card** IDs (`generatedCardId`). `PATCH` uses `OpenStudy-Confirmation` only when edit orphans **Cards**. `DELETE` uses `OpenStudy-Confirmation`. |
| **Cards** | `GET /cards`, `GET /cards/{id}`, `PATCH /cards/{id}`, `DELETE /cards/{id}` | Filters: `note`, `homeDeck`. **Scheduling State** and **Filtered Deck** membership are **omitted** from `CardProjection` (`cards.ts:43-52`). `PATCH` only allows `{ homeDeckId }`. |
| **Note Types** | `GET /note-types`, `GET /note-types/{id}` | Read-only (`405` on mutations). |
| **Deck Presets** | `GET /deck-presets`, `GET /deck-presets/{id}` | Read-only (`405` on mutations). |
| **Media Assets** | `GET /media`, `POST /media`, `GET /media/{id}`, `GET /media/{id}/content`, `DELETE /media/{id}` | `POST` accepts single `multipart/form-data` `file` part + `Idempotency-Key`. `/content` forces `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `CSP: default-src 'none'; sandbox`. `DELETE` refuses referenced assets (`409 media_referenced`). |

### Concrete Gaps vs. an Etude-Style CLI & MCP Server

Many capabilities already exist in session-authenticated internal services (`apps/web/src/server/*`) and domain commands (`packages/domain/src/command-catalog.ts`) but are **unexposed in `/api/v1`**:

1. **Study execution & Card actions (missing completely)**: No `/api/v1` endpoints for Study Queue (`getStudySession`), reveal + **Attempt** grading (`revealStudyCard`), rating (`review.rate`), undo (`review.undo`), **Card** suspend/unsuspend/bury/unbury (`card.bulk_set_state`, `card.bury`, `card.suspend`), set due date (`card.set_due_date`), reset (`card.reset`), or `CardProjection` **Scheduling State** fields. Note: any endpoint calling a `recordsReviews: true` command (`command-catalog.ts:43`) is blocked if `collections.timezone_awaiting_choice = 1` (ADR-0015).
2. **Statistics & analytics (missing completely)**: `getUserCollectionStats` (`apps/web/src/server/stats-service.ts`) already computes Today Summary, Calendar Heatmap, Review History, Answer Buttons, Card Counts, Future Due, **True Retention**, and FSRS distributions across Collection/Deck/Search scopes, but has no `/api/v1` exposure.
3. **Full Search DSL & Bulk Operations**: `@openstudy/domain` ships a full search AST/evaluator (`packages/domain/src/search/types.ts`: `deck:`, `tag:`, `note:`, `card:`, `field:`, `is:new|learn|review|due|suspended|buried|leech|filtered`, `has:media|audio|image`, `prop:lapses|ivl|reps|d|s|due`, `added:`, `rated:`, `AND`/`OR`/`NOT`), used by `apps/web/src/server/browser-service.ts`, yet `/api/v1/notes` only exposes `noteType`, `tag`, `text` and `/api/v1/cards` only `note`, `homeDeck`. Bulk Note create/update/tag/find-replace/note-type-conversion exist in `browser-bulk-service.ts` but not `/api/v1`; at `120 req/min`, an agent importing 500 Notes one-by-one takes >4 minutes unless batch endpoints are added.
4. **Deck Overrides & Exam Deadlines**: `decks.overridesJson` (`dailyLimits`, `todayDailyLimits`, `desiredRetention`, `examDeadline`) is absent from `DeckProjection`, `DeckCreate`, and `DeckPatch` (`apps/web/src/server/public-api/decks.ts:46-54`).
5. **Filtered Decks, Trash, Note Type & Deck Preset mutations**: Internal services exist for all four (`filtered-deck-service.ts`, `trash-service.ts`, `note-type-service.ts`, `deck-preset-service.ts`, including `reschedule-preview`/`reschedule`), but `/api/v1` omits Filtered Decks and Trash and enforces `405` on Note Type and Deck Preset writes.
6. **Import/Export, Dry-Run, & Preferences**: `.apkg`/`.colpkg` staged import and export (`anki-import-service.ts`, `anki-export-service.ts`) are session-only. There is no universal `dryRun` flag beyond cascade-confirmation previews, and **Collection** preferences (timezone/rollover/cleanup/UI) are explicitly omitted from `/api/v1` (ADR-0015).
7. **Multi-user CLI/MCP architecture fit**: Unlike Etude's single-tenant local-SQLite CLI, an OpenStudy CLI and MCP server should be thin HTTP clients over `/api/v1` authenticated with scoped PATs (preserving strict multi-user **Collection** isolation, live revocation, and single-container deployment). Expanding `/api/v1` requires new `ApiScope` grants (e.g. `study:read`, `study:write`, `stats:read`, `filtered-decks:*`, `note-types:write`, `deck-presets:write`, `trash:*`, `interop:*`) without breaking existing `1.0.0` clients.

---

## 2. `packages/card-runtime`, `Attempt`/`Review` Schema, Opaque Iframe & Media Delivery vs. Programmable Cards & Interactive Note Types

### Shipped Seams

- **Reserved `"programmable"` kind & async interface**:
  - `note_types.kind` enum (`packages/db/src/schema.ts:346`), `NoteTypeKind` (`packages/domain/src/models.ts:199`), `validateNoteTypeInput` (`packages/domain/src/validation/note-types.ts:18-22`), and `/api/v1` OpenAPI (`note-types.ts:224`) already include `"programmable"`.
  - `CardRuntime` (`packages/card-runtime/src/types.ts:119-123`) is already an async, pure, isomorphic interface: `listCards(noteType, note)`, `prepare(input)`, `grade(prepared, submission)`. Both online study (`apps/web/src/server/study/session.ts`, `reveal.ts`) and offline study (`apps/web/src/offline/study.tsx`) `await cardRuntime.prepare(...)` and `await cardRuntime.grade(...)`.
  - `prepare()` already accepts an explicit `seed` (`${card.id}:${card.scheduling.reps}`) and enforces strict Front/Back separation: `PreparedCard.front` never contains back HTML or Type-in expected answers (`PreparedCard.typeIn` stays host-only, `packages/card-runtime/src/runtime.ts:238-246`).
- **Decoupled `Attempt` & `Review` schema** (ADR-0004):
  - `attempts` (`packages/db/src/schema.ts:512-532`): `(id, collection_id, card_id, seed, submitted_answer, grading_result_json, created_at)`.
  - `AttemptGradingResult` (`packages/domain/src/models.ts:327-333`): `{ passed: boolean, expected: string, submitted: string, segments?: AttemptDiffSegment[], details?: Record<string, unknown> }`.
  - `reviews.attempt_id` links optionally to `attempts.id` with `ON DELETE RESTRICT`.
- **Opaque iframe sandbox & dual-path media** (ADR-0010, ADR-0011):
  - Every card face mounts in a fresh `<iframe sandbox="allow-scripts">` (`CARD_SANDBOX_POLICY`), embedded in a host document with `CARD_HOST_CSP = "frame-src 'none'"` (`packages/card-runtime/src/index.ts:12`, `apps/web/src/lib/document-head.ts:6`).
  - Iframe CSP (`buildCardSandboxCsp`, `packages/ui/src/lib/card-sandbox.ts:109-128`):
    `default-src 'none'; connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; img-src blob: data: <origin>/api/media/; media-src ...; font-src ...; style-src 'unsafe-inline' blob:; script-src 'unsafe-inline' blob:;`
  - Front → Back transitions occur inside the same iframe over a nonce-verified `MessageChannel`, with an ephemeral in-memory `sessionStorage` shim (no `localStorage`/`document.cookie`).
  - Online media loads via 15-minute HMAC-SHA256 capability URLs scoped to `(userId, sessionId, mediaAssetId, exp)` (`apps/web/src/server/media-capability.ts:45-68`); offline media and self-hosted MathJax SVG+`mhchem` transfer as `Blob`s over `MessageChannel` (`apps/web/src/offline/card-media.ts`).
  - **`.apkg`/`.colpkg` export degradation already handles `"programmable"`**: `createAnkiExport` (`packages/anki-interop/src/content-export.ts:575-579, 600-605`) explicitly skips `"programmable"` **Note Types** and their **Notes** and records structured `ExportFinding` `"omission"` entries rather than throwing.

### Concrete Blockers & Gaps

1. **BLOCKER — Synchronous `listCardsSync()` inside `bun:sqlite` write transactions**:
   - `executeCollectionCommand` (`packages/db/src/commands.ts:154`) wraps all command handlers in synchronous `connection.sqlite.transaction(...)` (required by `bun:sqlite`).
   - Eight production paths call synchronous `listCardsSync()` inside or adjacent to transactions: `packages/db/src/commands/notes.ts` (`note.create`, `note.edit_field`), `packages/card-runtime/src/note-card-plan.ts` (called by `card-reconciliation.ts`, where `RECONCILABLE_NOTE_TYPE_KIND.programmable = false`), `packages/card-runtime/src/note-type-conversion.ts`, `packages/db/src/anki-import/reconcile-notes.ts`, `packages/anki-interop/src/content-import.ts`, `packages/anki-interop/src/content-export.ts`, and `packages/ui/src/components/note-type-editor-preview.tsx`.
   - QuickJS-WASM cannot be `await`ed inside a `bun:sqlite` transaction (and even sync WASM execution inside a write transaction would hold SQLite's single writer lock across untrusted user code).
   - **Implication**: Programmable **Card** generation must either (a) remain declarative (fixed **Card Templates** / declarative field-presence rules, with QuickJS-WASM limited to `prepare()` and `grade()`), or (b) run async pre-transaction with bounded timeout in a Worker, passing precomputed `CardSpec[]` + content hash into the write transaction.
2. **Missing Note Type script & asset storage + MIME allowlist**:
   - `note_types` (`schema.ts:337-363`) stores only `css` and `fieldsJson`, and `card_templates` stores only `frontTemplate` / `backTemplate`. There is no storage for programmable scripts (`prepare`, `grade`, `listCards`, `demo`, `generator`), execution budgets, or per-**Note Type** binary/script/WASM/JSON assets (Etude's `type_assets`).
   - `ALLOWED_MEDIA_MIME_TYPES` (`packages/domain/src/media.ts:9-33`) strictly allows raster images, audio, video, and fonts—deliberately excluding `application/javascript`, `application/wasm`, `application/json`, `image/svg+xml`, and `text/html`. Programmable **Note Type** assets cannot share `media_assets` without weakening Media Asset safety; they need a separate **Collection**-scoped `note_type_assets` table/store (never served inline at `/api/media/*` without sandboxing) and separate offline sync caching (because `note_type.*` commands are `replica: "untracked"` in `command-catalog.ts:98-100`, forcing full Reseeds on every edit, and embedding multi-MB assets in `CollectionSnapshot` would bloat snapshot downloads).
3. **Iframe `MessageChannel` protocol & CSP gaps for rich interactive cards**:
   - `CardSandboxFrameMessage` (`packages/ui/src/lib/card-sandbox.ts:210-273`) only supports string `typeInput`/`typeSubmit` from a single `input#typeans`. Supporting MCQ, Match, Order, Numeric, Math, Code, Draw, or Free-response cards requires a generalized structured submission/grading protocol (`submitAttempt` with JSON payload, `gradingResult` back to iframe, retry-before-rating loops without forcing reveal, and optional `suggestedRating`).
   - `CardFacePayload.controls` (`packages/card-runtime/src/types.ts:51-58`) only defines `TypeInControlMetadata`; `revealStudyCard` (`apps/web/src/server/study/reveal.ts:126`) and `grade()` (`runtime.ts:555`) only run grading and `attempt.create` when `prepared.typeIn` is non-null.
   - `buildCardSandboxCsp` omits `worker-src` (falling back to `default-src 'none'`) and `'wasm-unsafe-eval'`. Host-side QuickJS-WASM is *not* blocked by `CARD_HOST_CSP = "frame-src 'none'"`, but reverse-proxy CSP templates in `docs/self-hosting.md` would need `'wasm-unsafe-eval'` for browser PWA QuickJS-WASM, and any in-iframe WASM runner (e.g. Pyodide/code cards) would require explicitly relaxing the card iframe CSP or isolating execution in a host-managed sandboxed Worker.
4. **Offline PWA `Attempt` persistence gap**:
   - `apps/web/src/offline/study.tsx:125-130` runs `cardRuntime.grade()` locally for Type-in cards to render the diff, but `pending-kinds/rating.ts` and `packages/db/src/commands/offline-rating.ts:154` always write `attemptId: null`. `attempts` is excluded from `CollectionSnapshot` (`packages/db/src/collection-snapshot.ts`) and `attempt.create` records empty replica changes (`packages/db/src/commands/study.ts:449`). Persisting offline **Attempts** (for programmable or interactive cards) requires a new `attempt.offline_create` **Pending Change** linked to `review.offline_rate`.
5. **Multi-tenant QuickJS-WASM DoS & Bun/Browser parity**:
   - On a multi-user single-container Bun **Instance** (ADR-0008), running untrusted **User** scripts directly on the main Bun event loop would let one **User**'s infinite loop or memory bomb starve all other **Users**. Server-side QuickJS-WASM requires a dedicated Worker pool with strict interrupt-handler wall/instruction limits, memory caps (e.g. 16–32 MiB), and concurrency caps—or running QuickJS-WASM purely client-side in a browser Worker while keeping server-side validation optional/bounded. Both Bun and browser PWA must ship the exact same QuickJS-WASM build to preserve deterministic `seed` parity.
6. **Declarative interactive built-ins vs. programmable cards for `.apkg` degradation**:
   - First-class built-in interactive **Note Types** (MCQ, Match, Order, Numeric, Math, Draw, Free) modeled with structured `NoteFieldKind`s (analogous to `image_occlusion`) avoid QuickJS-WASM overhead/DoS entirely, work seamlessly in synchronous SQLite reconciliation and offline PWA, and can degrade gracefully to static Q/A fields or standard Anki templates on `.apkg` export instead of being omitted like `"programmable"` **Note Types**.

---

## 3. `packages/scheduler`, `Deck Preset`, `Exam Deadline` & Offline Sync vs. Advanced Scheduling

### Shipped Scheduler Architecture

- **Engine**: `@openstudy/scheduler` (`packages/scheduler/package.json`) wraps `ts-fsrs` `^6.0.1` (`FSRS6Model`, `clipFSRS6Parameters`, `migrateFSRS6Parameters`, `forgettingCurve`, `computeDecayFactor`, `calculateScheduleDays`) as a pure, runtime-agnostic module (`packages/scheduler/src/fsrs.ts`).
- **Deck Preset & Exam Deadline**:
  - `DeckPresetConfig` (`packages/domain/src/models.ts:154-177`, validated in `validation/collection-presets.ts:127-244`) holds 17-, 19-, or 21-parameter `fsrsWeights`, `desiredRetention` (`0.70..0.99`), `maximumInterval` (`1..36500`), `enableShortTerm`, learning/relearning steps, `learnAheadMinutes`, sort/mix options, sibling burial flags, Leech threshold/action, `maxAnswerSeconds`, and 7-day `easyDays` weights.
  - `resolveEffectiveDeckConfig` (`packages/scheduler/src/presets.ts:43-104`) layers per-**Deck** `desiredRetention` and daily-limit overrides and cascades `Exam Deadline` (`targetDate`, `leadTimeDays`) from nearest ancestor **Deck**. `exam-deadline.ts` computes backlog pace and low-`newPerDay` warnings; `fuzz.ts` caps graduated intervals at `deadline - margin`.
  - **Bulk rescheduling already exists**: `planBulkReschedule` (`packages/scheduler/src/reschedule.ts:175-431`) and `deck_preset.reschedule_cards` (`packages/db/src/commands/collection-presets.ts:124-187`) support both `"memory_state"` and `"replay_history"` modes, including truncation guards for partial imported Anki histories (`replayCardMemoryState`, `reschedule.ts:94-156`).
- **Review History & Offline Replay**:
  - `reviews` (`packages/db/src/schema.ts:534-580`) permanently retains denormalized ADR-0014 columns (`card_id`, `reviewed_at`, `study_day`, `kind`, `rating`, `duration_ms`, `card_state_before`, `scheduled_days_before`, `elapsed_days`, `undone_at`, `state_before_json`) indexed by `reviews_active_collection_card_study_day_idx`.
  - Lifetime **Reviews** are **server-only** (ADR-0014): `CollectionSnapshot` carries only `studyUsage` (today's per-Card usage) and `todayStats` baseline (`packages/db/src/collection-snapshot.ts:57-58`).
  - Offline ratings (`packages/db/src/commands/offline-rating.ts`, `packages/scheduler/src/offline-study.ts`) freeze `payload.before` (`offlineCardPrecondition`), `payload.rules` (`offlineStudyRules`), `payload.dayLoad`, and `payload.buriedSiblingIds`, then replay through `rateCard()` → `scheduleReview()` on the Instance.

### Concrete Seams & Gaps for Post-v1 Scheduling Features

1. **FSRS Weight Optimization**:
   - *Data & apply pipeline ready*: `reviews` already has all required columns (`card_id`, `study_day`/`reviewed_at`, `rating`, `kind`, `undone_at`, `card_state_before`), `eligibleReviewsWhere` (`packages/db/src/stats/eligible-reviews.ts`), and `deck_preset.update` + `deck_preset.reschedule_cards` (`replay_history` mode) ready to apply optimized weights.
   - *Pure-Bun Docker runtime gap*: `ts-fsrs` `^6.0.1` has **no built-in parameter optimizer**. Three implementation paths exist under `oven/bun:1-slim`:
     - **`fsrs-rs` compiled to WASM** (e.g. `fsrs-browser` / wasm-pack): zero native N-API toolchain or glibc/musl breakage in `Dockerfile`, fast Rust performance, but must run in a dedicated Bun `Worker` with per-**User** job concurrency/timeout limits so optimization never blocks the Instance event loop.
     - **Pure-TS optimizer in `@openstudy/scheduler`**: zero binary dependency, fully isomorphic, but slower on large histories (10k–100k reviews) and must replicate FSRS-6 gradient/L-BFGS parity carefully.
     - **Native `@open-spaced-repetition/binding` (Rust N-API)**: fastest, but breaks pure-Bun simplicity, complicates multi-arch Docker builds (`amd64`/`arm64`), and adds native crash surface in a multi-tenant container.
   - *Offline constraint*: Because lifetime **Reviews** are server-only (ADR-0014), FSRS optimization is inherently **online-only** (matching Anki import/export). Preset-scoped optimization must decide how to treat detached/purged Cards (`card_id IS NULL`), Cards moved between Presets, and imported partial histories (already flagged in `reschedule.ts:116-143`).
2. **Pluggable / Script Schedulers (Leitner, Drill, custom QuickJS)**:
   - *Schema gap*: `cards` (`schema.ts:449-470`) hardcodes FSRS columns (`stability`, `difficulty`, `stepIndex`, `state` enum `new|learning|review|relearning`) with no opaque `scheduler_state_json` column; `DeckPresetConfig` has no `schedulerKind` or custom scheduler reference; `decks` has no non-FSRS scheduler table.
   - *Offline sync friction*: `offlineStudyRules`, `matchOfflineCardState`, `explainOfflineSchedulingAdjustment`, `isRatingAdmitted`, and `rateCard` are all tightly bound to FSRS-6 + `(cardId, reps)` deterministic fuzz. Built-in deterministic schedulers (e.g., `leitner` or `drill` as typed `schedulerKind` variants in `@openstudy/scheduler`) can share the exact same pure offline/online replay contract with moderate effort. By contrast, **arbitrary user-scripted QuickJS schedulers** would force QuickJS-WASM execution into the hot study queue, offline PWA preview/rating, AND synchronous `review.offline_rate` replay (hitting the same sync-SQLite-tx blocker as Area 2), plus require degrading non-FSRS cards to `new` or approximate intervals on `.apkg` export (`encodeAnkiCardSchedule`).
3. **Prerequisite DAGs (`concept::` / `needs::` & Implicit Reviews)**:
   - *Tag seam exists*: Hierarchical `::` **Tags** (`tags`, `note_tags`, `canonicalizeTagKey`) are already synced in `CollectionSnapshot` and incremental pulls (`collection-sync.ts`).
   - *Queue & admission gap*: `buildStudyQueue()` (`packages/scheduler/src/queue.ts:24-27`) accepts only `SchedulerCardInput` (`id, noteId, deckId, scheduling, trashedAt`)—it has no access to **Note** tags or concept mastery state. Gating **Cards** by prerequisite mastery requires passing tag/concept maps into both `buildStudyQueue()` and `computeDeckSubtreeCounts()`, and updating `offlineStudyRules()` + `isRatingAdmitted()` (`packages/db/src/commands/rating-admission.ts`). Crucially, because another **Note**'s tag edit or **Review** can change a **Card**'s unlock state, offline **Rating Admission** checks would need dependency tracking across prerequisite **Notes**/**Cards** or relaxed admission semantics.
   - *Undo blocker for implicit reviews*: `ReviewStateBeforeSnapshot` (`packages/domain/src/models.ts:346-350`) snapshots only the single rated **Card** plus `buriedSiblingIds` and `addedLeechTag`. Propagating implicit reviews to multiple prerequisite **Cards** on a single rating breaks `review.undo`, `review.offline_undo`, and `reviews`'s single-`card_id` schema (`schema.ts:539`) unless modeled as multi-card atomic review groups.
4. **Adaptive Decks (Learner Ability/Difficulty Estimates, Levels, Placement)**:
   - *Missing state & dynamic session model*: OpenStudy has no learner-model table (`learner_state`), no authored item difficulty/level field, and `filtered_decks` (`schema.ts:316-335`) are rebuilt explicitly (`filtered_deck.build`) into fixed `cards.filtered_order` slots rather than dynamically selecting the next **Card** from an updated ability estimate after each rating. Making adaptive decks work offline requires adding learner state to `CollectionSnapshot`, incremental pulls, and `review.offline_rate` preconditions.

---

## 4. AI / Hybrid Grading Fit

### Existing Seams

- **Decoupled `Attempt` persistence (ADR-0004)**: `attempts` (`schema.ts:512-532`) already stores `(cardId, seed, submittedAnswer, gradingResultJson)` independently of `reviews`. `AttemptGradingResult.details` (`Record<string, unknown>`) can hold structured rubric scores, rationale, model metadata, and a non-binding `suggestedRating`, while the **User** remains authoritative over the final FSRS rating (`1..4`) written to `reviews`.
- **Async reveal/grade seam**: `revealStudyCard` (`apps/web/src/server/study/reveal.ts:126-153`) already `await`s grading and writes `attempt.create` before returning `backHtml` and `ratingPreviews`.

### Concrete Gaps & Multi-User Security Constraints

1. **Keep `CardRuntime.grade()` pure; layer AI grading separately**:
   - `@openstudy/card-runtime` is imported by both server code and the browser offline PWA (`apps/web/src/offline/study.tsx`), and ADR-0011 defines it as pure and deterministic. Putting HTTP/LLM calls inside `CardRuntime.grade()` would break offline isomorphism and determinism. Instead, AI/hybrid grading should sit as an **optional grading provider** invoked by the online study service (or directly by the browser in client-side BYOK mode), falling back cleanly to deterministic grading / self-grading when offline or unavailable.
2. **No per-User encrypted secret storage**:
   - `apps/web/src/server/config.ts` forbids raw secret env vars and only manages four **Instance-level** read-only secret files (`OPENSTUDY_BETTER_AUTH_SECRET_FILE`, `OPENSTUDY_APP_SIGNING_KEY_FILE`, `OPENSTUDY_OIDC_CLIENT_SECRET_FILE`, `OPENSTUDY_SMTP_PASSWORD_FILE`) inside a redacted `SecretStore`.
   - Storing per-**User** BYOK API keys server-side in SQLite would require:
     - A dedicated Instance encryption key file (e.g. `OPENSTUDY_USER_SECRETS_KEY_FILE`, independent of `betterAuthSecret`/`appSigningKey`, or HKDF-derived subkey with key-versioning), AES-256-GCM envelope encryption with AAD bound to `(userId, providerId)`, and zero leakage in snapshots/backups/logs.
     - Explicit ADR-0012 cold-restore policy (invalidating or re-confirming restored BYOK credentials alongside sessions and PATs).
     - Never syncing encrypted or plaintext API keys into `CollectionSnapshot` or IndexedDB.
3. **Multi-user SSRF hazard on custom/local model URLs**:
   - In Etude (single-tenant), letting the user point AI grading at `http://localhost:11434` (Ollama) is safe. On a multi-user OpenStudy **Instance**, accepting arbitrary user-supplied `baseUrl`s for server-side `fetch()` creates a critical **SSRF vulnerability** into loopback services, Docker bridge networks, LAN hosts, and cloud metadata (`169.254.169.254`).
   - Safe multi-user architectures split cleanly into:
     - **Instance-admin-configured local/shared model gateway** (via Instance env/config + secret file, opt-in per Instance, with per-**User** rate/token quotas),
     - **Server-proxied BYOK restricted to allowlisted public HTTPS providers** (OpenAI/Anthropic/Google endpoints, or strict DNS-pinning private-IP egress blocker with redirects disabled), or
     - **Browser-direct BYOK / local Ollama / WebGPU** (keys stay in browser storage; zero server secret custody and zero server SSRF—at the expense of CORS requirements on providers and per-device key entry).
4. **Consent, data minimization & offline fallback**:
   - `collections` (`schema.ts:183-216`) has no AI preferences or consent flags. Any third-party AI grading must be explicitly opt-in per **User** (and ideally scoped per **Deck** / **Note Type**), clearly disclosing that **Note** fields and submitted answers leave the **Instance**.
   - Offline PWA fallback is straightforward if AI grading is strictly advisory: when offline, skip the AI grader, display the reference answer / rubric immediately, and let the **User** self-rate `1..4` through the existing `review.offline_rate` flow without conflict.

---

## 5. Portable JSON Packs vs. `packages/anki-interop` & IDs

### Shipped ID, Upsert & Interop Architecture

- **Global primary keys vs. Collection isolation (`packages/db/src/schema.ts`)**:
  - Every core entity table (`decks`, `deck_presets`, `note_types`, `card_templates`, `notes`, `cards`, `tags`, `media_assets`) has a **globally unique `id TEXT PRIMARY KEY`**, alongside a composite `UNIQUE(collection_id, id)` used for same-Collection foreign keys.
  - All native IDs are server-generated opaque UUIDs (`randomUUID()`, plus deterministic RFC 9562 UUIDv8 **Card** IDs derived from `(noteId, generationKey)` in `/api/v1` `createNote` at `apps/web/src/server/public-api/notes.ts:512-523`).
  - **Critical consequence for multi-user Packs**: Etude's Pack design uses human-chosen string IDs (`item.id = "bio-cell-1"`) directly as SQLite primary keys for idempotent upsert. In OpenStudy, using Pack-authored IDs as native primary keys would **fail across Users on the same Instance** (`ENTITY_ALREADY_EXISTS` / PK collision when User B imports the same Pack as User A) and could leak cross-User existence.
- **How OpenStudy already solves idempotent re-import (Anki ACL, ADR-0003)**:
  - **Isolated per-Collection provenance tables** (`packages/db/src/schema.ts:710-852`):
    - `anki_note_provenance (collection_id, guid) -> note_id` plus `field_hashes_json` and `observed_card_generation_keys_json`
    - `anki_card_provenance (collection_id, guid, generation_key) -> card_id`
    - `anki_note_type_provenance (collection_id, note_type_id, source_key, schema_json)`
    - `anki_deck_provenance (collection_id, source_key) -> deck_id`
    - `anki_preset_provenance (collection_id, source_key) -> preset_id`
    - `anki_review_provenance (collection_id, source_key) -> review_id`
    - `anki_import_baselines (collection_id, card_id, scheduling_hash, review_history_hash)`
  - **Three-way field-hash merge** (`packages/db/src/anki-import/reconcile-notes.ts:51-71`): compares each incoming field's SHA-256 against the stored provenance baseline hash and current local value—updating untouched fields, skipping unchanged fields, and flagging genuine conflicts without clobbering local **User** edits or **Scheduling State**.
  - **Content-deduplicated Media Assets** (`packages/db/src/anki-import/media.ts:34-43`, `packages/db/src/media-storage.ts`): `media_assets` has `media_assets_collection_sha256_idx` on `(collection_id, sha256)`, allowing imports to reuse identical bytes already in the **Collection** while storing files privately at `<mediaDir>/<collectionId>/<mediaAssetId>` (write-before-publish via temp `.part` + `fsync` + `linkSync`).
  - **Staged preflight & sync contract** (`packages/db/src/anki-import/sessions.ts`): imports run online-only in two phases (30-minute `anki_import_sessions` preflight with `32 MiB` plan cap → atomic commit) and call `advanceCollectionWithoutReplicaDelta()` (`packages/db/src/collection-sync.ts:30-39`) so offline devices perform a clean **Reseed** rather than streaming thousands of delta rows.

### What an Idempotent Portable JSON Pack Format Needs in OpenStudy

1. **Per-Collection Pack Provenance (never Pack IDs as native PKs)**:
   - Introduce Collection-scoped provenance (e.g., `pack_entity_provenance (collection_id, pack_id, entity_kind, external_id) -> native_id` + `content_hashes_json` for 3-way Note field merges), mirroring `anki_*_provenance`. This guarantees strict multi-user isolation when multiple **Users** on one **Instance** import or re-import the same Pack while preserving **Scheduling State** and local edits.
2. **Native-fidelity manifest beyond `.apkg`**:
   - Unlike `.apkg`/`.colpkg`, a native OpenStudy JSON Pack can losslessly serialize OpenStudy-native features: explicit parent-child **Deck** trees (by Pack-local IDs, avoiding `::` name collisions), **Deck Preset** FSRS-6 parameters and **Easy Days**, **Exam Deadline** templates, structured **Image Occlusion** JSON payloads, future interactive / `"programmable"` **Note Types** (and their assets), and deterministic `externalId`s for git-friendly authoring and CI/agent workflows.
3. **Media packaging & URI rewriting**:
   - Support either a single self-contained `.ospack` ZIP (`pack.json` + `media/<sha256_or_relpath>`) or a JSON manifest referencing already-uploaded `/api/v1/media` IDs/hashes. On import, reuse `planAnkiImportMedia`'s `(collection_id, sha256)` dedup + `writeMediaAssetToDisk` write-before-publish pipeline, rewriting Pack-relative media references to canonical `openstudy-media://<mediaAssetId>` URIs via `packages/card-runtime/src/media-references.ts`.
4. **Re-import modes & orphan safety**:
   - Reuse the Anki importer's explicit conflict modes (`merge` via 3-way field hashes, `skip_existing`, `copies`) and ADR-0005 **Orphaned Card** handling (moving removed templates/clozes to **Trash** rather than hard-deleting **Cards** or **Reviews**).
5. **Offline sync & `/api/v1` fit**:
   - Bulk Pack imports should follow the online-only staged preflight → commit pattern (and optionally expose a PAT-authenticated `/api/v1/packs/import` + `/api/v1/packs/export` endpoint for CLI/agent workflows), using `advanceCollectionWithoutReplicaDelta()` for large batches so PWA replicas cleanly **Reseed**.

---

## References (Primary Source Files Inspected)

- **ADRs & Runtime Contract**: `GLOSSARY.md`, `Dockerfile`, `apps/web/package.json`, `docs/adr/0003`..`0015`
- **Schema & Commands**: `packages/db/src/schema.ts`, `packages/domain/src/models.ts`, `packages/domain/src/command-catalog.ts`, `packages/db/src/commands.ts`, `packages/db/src/commands/{notes,note-types,note-authoring,study,offline-rating,collection-presets}.ts`, `packages/db/src/card-reconciliation.ts`
- **Public API & PATs**: `packages/domain/src/api-scopes.ts`, `apps/web/src/server/personal-access-tokens.ts`, `apps/web/src/server/public-api/{index,router,operations,authenticate,rate-limit,idempotency,confirmation,pagination,openapi,decks,decks-trash,notes,notes-patch,notes-trash,note-input,cards,note-types,deck-presets,media,media-upload}.ts`, `apps/web/src/server/config.ts`
- **Card Runtime, Sandbox & Media**: `packages/card-runtime/src/{index,types,runtime,grade,media-references,sanitize}.ts`, `packages/domain/src/media.ts`, `packages/ui/src/lib/{card-sandbox,card-stage-host}.ts`, `apps/web/src/lib/document-head.ts`, `apps/web/src/server/media-capability.ts`, `apps/web/src/server/study/{session,reveal}.ts`, `apps/web/src/offline/{study,card-media}.ts`, `packages/db/src/media-storage.ts`
- **Scheduler, Stats & Offline Sync**: `packages/scheduler/package.json`, `packages/scheduler/src/{fsrs,exam-deadline,presets,queue,reschedule,offline-study}.ts`, `packages/domain/src/validation/collection-presets.ts`, `packages/domain/src/search/types.ts`, `packages/db/src/{collection-snapshot,collection-sync}.ts`, `packages/db/src/stats/eligible-reviews.ts`, `apps/web/src/server/{stats-service,deck-preset-service,collection-service}.ts`, `apps/web/src/offline/pending-kinds/rating.ts`
- **Anki Interop**: `packages/anki-interop/src/content-export.ts`, `packages/db/src/anki-import/{reconcile-notes,media,sessions}.ts`
