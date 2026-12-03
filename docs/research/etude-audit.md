# Research: Audit of `Zibhelina/etude` (v3.4.2)

**Target repository:** [`Zibhelina/etude`](https://github.com/Zibhelina/etude) (audited at `main`, `package.json` version `3.4.2`, license `AGPL-3.0-only`, author Joao Araujo).

## Summary

`Zibhelina/etude` is an AGPL-3.0 local-first, self-hosted spaced repetition and study workspace built on Node >= 24 (native TypeScript execution + `node:sqlite`), Hono, React/Vite, and a WebAssembly browser edition (`@sqlite.org/sqlite-wasm`). Its core architectural bet is that **every card type is a small sandboxed program**—HTML/CSS/JS rendered in an opaque-origin `<iframe sandbox="allow-scripts">` paired with server-side QuickJS WebAssembly scripts (`prepare`, `grade`, `generator`, `demo`)—coupled with `ts-fsrs` (FSRS-6) + pluggable script schedulers, optional multi-provider AI grading, a comprehensive `.apkg`/`.colpkg` importer, and a 364-command JSON-first CLI / MCP / ACP agent layer. Crucially for OpenStudy, Etude is **strictly single-tenant** (one SQLite collection per server, bearer-token network boundary, unauthenticated `/media/*` and `/frame/*` routes), relying on an external cloud sync server (`etude-cloud`) or shared folders for multi-device sync and collaborative Notebook sharing.

---

## 1. Feature Inventory & Core Domain Model

### Complete Feature Inventory
Based on [`README.md`](https://github.com/Zibhelina/etude/blob/main/README.md) and [`package.json`](https://github.com/Zibhelina/etude/blob/main/package.json):
- **Spaced repetition & practice:** 12 built-in editable card types (`basic`, `typed`, `cloze`, `numeric`, `mcq`, `match`, `order`, `free`, `math`, `code`, `draw`, `occlusion`), custom card types with shared binary assets, 20 showcase types, Watch mode (guided tour with example answers), FSRS-6 scheduling, pluggable script schedulers (`drill`, `leitner`, custom), exam-deadline mode, FSRS weight optimization, prerequisite gating (`concept::`/`needs::` + implicit reviews), and adaptive decks (`learner` ability/difficulty estimates, adaptive pace, levels, placement).
- **Study workspace (beyond flashcards):** Built-in **Notebook** (TipTap rich block pages with KaTeX math, numbered pseudocode, runnable Pyodide Python & JS blocks, embedded flashcards, wiki links/backlinks, Excalidraw canvases, Kanban boards, PDF viewer, plain code/text files with optional Vim keys, `/portal` embeds, split panes/tab groups), **Local Folders** opened in place from disk (e.g., Obsidian vaults), sandboxed **Courses** (`course/1` or standalone HTML), and **Agenda** (unified deck exam deadlines + Kanban due dates).
- **Ecosystem & automation:** **Market** (free GitHub catalog + paid Stripe Connect creator marketplace), idempotent JSON **Packs**, Anki `.apkg`/`.colpkg` importer, sandboxed **Plugins** (`sandbox="allow-scripts"` with granular revocable permissions, desktop/web only), **Ask Etude** in-app agent panel + external **ACP** agents + `etude mcp` server, and a 364-command CLI.
- **Sync, sharing & clients:** End-to-end encrypted **Sync** (via `etude-cloud` or shared folder), E2EE **Shared Notebook Spaces** with live presence/cursors, Desktop (Electron), WebAssembly offline PWA (`etude.study/app`), and Capacitor iOS/Android apps.

### Core Domain Model (SQLite Schema)
Defined in [`src/core/db.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/db.ts) and [`src/core/model.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/model.ts):

| Entity | Table(s) | Key Design Details |
| --- | --- | --- |
| **Presets** | `presets (id, name, config)` | Named `Partial<PresetConfig>` JSON blobs shared across decks. |
| **Decks** | `decks (id, name, preset_id, config, description, instructions, archived, position, icon)` | Hierarchy encoded by `::` path in `name` (`"Parent::Child"`). Effective config resolves via `resolveConfig()` ([`src/core/scheduler.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/scheduler.ts)) across defaults → parent presets/decks → deck preset → deck overrides. `home` (Deck Home) does not inherit. |
| **Card Types** | `types (id, def, builtin, updated)`, `type_folders`, `type_placement`, `type_assets (type_id, name, hash, size, bytes)` | Full JSON definition stored in `def`; binary assets stored separately in `type_assets` (up to 20 MiB per asset, 40 MiB per type). Built-ins flip `builtin = 0` when edited so updates don't overwrite them. |
| **Schedulers** | `schedulers (id, def, builtin, updated)` | Non-FSRS script schedulers (`drill`, `leitner`, custom). |
| **Items** (Notes) | `items (id, type, deck_id, fields, tags, source, notes, archived, created, updated, ord, title, search)` | String IDs (user-chosen or generated; enables idempotent upsert in Packs & Anki imports). `fields` is a JSON object matching the type's schema. `title` and `search` are derived columns indexed on save. |
| **Tags** | `item_tags (item_id, tag)`, `tag_meta (tag, instructions, description)` | Hierarchical `a::b::c` strings. `tag_meta` stores per-tag AI grading instructions and descriptions. |
| **Cards** | `cards (id, item_id, face, state, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, learning_steps, last_review, suspended, buried_until, sched_state)` | One row per `(item_id, face)` pair. Holds FSRS columns directly plus `sched_state` (JSON) for non-FSRS schedulers. |
| **Attempts** | `attempts (id, card_id, ts, seed, view, answer, grade, practice, review_id)` | Decoupled from reviews: records the exact RNG `seed`, prepared `view`, learner `answer`, and grader output (`grade`) before/independently of rating. |
| **Reviews** | `reviews (id, card_id, attempt_id, ts, rating, state, card_before, due_after, duration_ms, score, practice)` | Append-only review log storing `card_before` JSON snapshot (enabling undo) and `duration_ms` / `score`. |
| **Exams / Deadlines** | Stored inside `PresetConfig` (`deadline`, `deadlineMargin`) | Not a separate table; deadlines are ISO timestamps on presets/decks, aggregated into the unified Agenda view alongside Kanban due dates ([`src/core/agenda.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/agenda.ts)). |
| **Media** | Filesystem (`~/.etude/media/files/<sha256>`, `media/anki/<name>`) | Stored outside SQLite on disk (or OPFS in browser), content-addressed by SHA-256 for user uploads; Anki imports keep original filenames under `media/anki/`. |

---

## 2. "Every Card Type Is a Program" Architecture

### Authoring & Storage
A card type (`CardTypeDef` in [`src/core/model.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/model.ts), documented in [`docs/types.md`](https://github.com/Zibhelina/etude/blob/main/docs/types.md)) consists of:
- **`fields`**: Typed schema (`markdown`, `text`, `number`, `boolean`, `list`, `json`, `code`, `html`), optional `private: true` flag, `default`, and structured editor hints (`choices`, `pairs`, `parts`, `occlusion`).
- **`faces` & `facesWhen` & `leadFaces`**: Multi-face card generation per item (e.g., forward/reverse or cloze `c1`, `c2`). `facesWhen` is a sandboxed JS body `function (fields)` dynamically selecting active faces; removed faces become "leftover cards" (`is:leftover`) rather than being silently deleted, preserving review history. `leadFaces` gates other faces until lead cards are introduced.
- **`template`**: `{ html, css, js }`. HTML supports lightweight Mustache-like expansion (`{{field}}`, `{{md:field}}`, `{{mdi:field}}`, `{{#field}}...{{/field}}`, `<template data-on="result">`).
- **Server-side scripts**: `prepare` (`function (fields, face, rng, learner) -> { view, key, grader?, retry?, variant?, reason? }`), `grader` (`self | script | ai | hybrid`), and optional `demo` (`function (view, key, fields, rng)`) for Watch mode. Any item can also define `fields.generator` (`function (rng, learner)`) to dynamically override fields per review seed.
- **Directory form & built-ins**: Built-in types live in `types/<id>/` (`type.json`, `template.html`, `style.css`, `card.js`, `prepare.js`, `grade.js`, `demo.js`, `assets/*`). On save, `prepare`, `grader.code`, and `template.js` are syntax-checked in the sandbox before persisting.

### Sandboxing, Execution & Security Boundaries
Etude enforces a **two-tier sandbox** ([`SECURITY.md`](https://github.com/Zibhelina/etude/blob/main/SECURITY.md), [`src/core/sandbox.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/sandbox.ts), [`src/server/frame.ts`](https://github.com/Zibhelina/etude/blob/main/src/server/frame.ts)):

1. **Server-side script sandbox (`quickjs-emscripten` WASM):**
   - Generators, `prepare`, `grade`, `demo`, `facesWhen`, and custom schedulers run in QuickJS WebAssembly—never in Node's V8.
   - Zero host access (no network, filesystem, timers, or host objects); only JSON crosses the boundary.
   - Resource limits in [`src/core/sandbox.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/sandbox.ts): **64 MiB memory cap**, **256 KiB stack cap** (`runtime.setMaxStackSize(256 * 1024)`), and **500 ms** timeout (1,000 ms for grading).
   - **Notable resilience detail:** `src/core/sandbox.ts` explicitly handles a QuickJS WASM bug where host stack overflow leaves `rt->gc_obj_list` non-empty and leaks memory; on abort, `dropModule()` discards the WASM module and asynchronously instantiates a fresh one.
   - **Injected pure prelude (`std` & `rng`):** Deterministic Mulberry32 PRNG (`rng.int`, `float`, `pick`, `shuffle`, `bool`) and `std` helpers (`normalize`, `looseEqual`, `parseNumber`, `within`, `lis`, `round`, plus lazy-loaded `std.math` shared with `runtime/mathexpr.js` so client live previews and server grading agree).
   - **Code card execution:** In [`types/code/grade.js`](https://github.com/Zibhelina/etude/blob/main/types/code/grade.js), JavaScript answers with hidden test arrays execute inside QuickJS via `new Function(...)` + `eval(__expr)`, while non-JS languages or cards without tests return `{ defer: true }` to fall back to the AI grader.

2. **Client-side rendering sandbox (`<iframe sandbox="allow-scripts">`):**
   - Card frames are served from `/frame/*` (or `srcdoc` with nonce-based CSP in serverless web/mobile builds) into `<iframe sandbox="allow-scripts">` **without `allow-same-origin`**, giving each card an opaque origin isolated from the host app, cookies, storage, and API.
   - Strict per-frame CSP in [`src/server/frame.ts`](https://github.com/Zibhelina/etude/blob/main/src/server/frame.ts) (`frameCsp`): `default-src 'none'`, `frame-src 'none'`, `form-action 'none'`, and `connect-src`/`img-src`/`media-src` locked strictly to the Etude server origin + `data:`/`blob:`. This prevents a malicious Market card type from exfiltrating study data to external hosts.
   - Communication with the host app occurs exclusively via `postMessage` through the `etude` runtime API (`etude.view`, `etude.getAnswer()`, `etude.submit()`, `etude.onResult()`, `etude.asset()`, `etude.play()`, `etude.codeEditor()`, `etude.markdownEditor()`, `etude.prefs`/`setPref()`).
   - **Answer secrecy:** Private fields (or `key` returned by `prepare`) are never sent to the iframe until after submission/grading.

---

## 3. Scheduling: FSRS-6, Exam Deadlines & Pluggable Schedulers

### FSRS-6 Implementation & Optimization
- **Core library:** [`ts-fsrs`](https://github.com/open-spaced-repetition/ts-fsrs) (`^5.4.2` in [`package.json`](https://github.com/Zibhelina/etude/blob/main/package.json)), wrapped in [`src/core/scheduler.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/scheduler.ts). Supports 17-, 19-, or 21-parameter FSRS weights (FSRS-6 defaults when omitted), `desiredRetention`, `learningSteps`, `relearningSteps`, `maximumInterval`, `enableFuzz`, and `enableShortTerm`.
- **Deterministic fuzz seeding:** Etude overrides `ts-fsrs`'s `StrategyMode.SEED` with `fuzzSeed(cardKey, reps)` (`"${cardKey}:${review}"`)—using no timestamps and no floating-point math—so rating preview buttons, actual ratings, `reschedule`, and multi-device sync replays produce identical due dates across JS engines ([`src/core/scheduler.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/scheduler.ts)).
- **Weight optimization:** [`src/core/optimize.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/optimize.ts) dynamically loads the optional native Rust binding `@open-spaced-repetition/binding` (`fsrs-rs`, same optimizer as Anki). Requires at least `MIN_REVIEWS = 400`, converts review history to CSV with timezone-aware day-start offsets, and reports before/after `logLoss` and binned `rmse`.

### Exam-Deadline Scheduling Algorithm
Implemented directly in `capToDeadline()` in [`src/core/scheduler.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/scheduler.ts):
1. FSRS computes the uncapped `due` date as normal (leaving stability/difficulty math untouched).
2. If `cfg.deadline` is set and in the future, `latest = deadline - cfg.deadlineMargin` hours (default 12 hours).
3. If `due <= latest`, no change.
4. If `due > latest`, Etude computes `half = now + (deadline - now) / 2` and returns `latest > now ? min(half, latest) : half`.
- **Design effect:** No card is scheduled after `deadline - margin`, and well-known cards whose natural interval exceeds the exam date are pulled in to half the remaining time so they still get a final review before exam day.

### Review Lifecycle & Extensions
- **Lifecycle ([`src/server/routes-study.ts`](https://github.com/Zibhelina/etude/blob/main/src/server/routes-study.ts)):**
  1. `GET /api/study/next` selects the next due/new card (respecting daily limits, `newPerFace`, `newMix`, `leadFaces`, `prerequisites`, and `levels`).
  2. `GET /api/study/card/:cardId` runs `generator` + `prepare` with a review `seed` and returns only `view` (plus `asOf` for adaptive decks).
  3. `POST /api/study/submit` re-runs `prepare` with the same `seed`, executes the grader (`script`/`ai`/`hybrid`), optionally returns `{ retry: { hint, view }, attemptId: null }` without recording anything, or inserts an `attempts` row and returns `{ grade, key, suggestedRating }` (using `autoRate` thresholds: default `good >= 0.95`, `hard >= 0.5`, else `again`).
  4. `POST /api/study/rate` (or `POST /api/study/record` for ratingless drills) applies the rating via FSRS or custom scheduler, writes a `reviews` row with `card_before`, updates `cards`, and optionally buries siblings (`burySiblings`, `buryReviewSiblings`).
  5. `POST /api/study/undo` restores `card_before` (or logs a retraction tombstone in synced collections).
- **Pluggable schedulers ([`src/core/schedulers.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/schedulers.ts), [`docs/schedulers.md`](https://github.com/Zibhelina/etude/blob/main/docs/schedulers.md)):** Built-in `drill` (unrated, `perDay`/`everyDays`, charts grader `metrics`) and `leitner` (rated boxes, histogram via `stats.groupBy`), plus user-authored QuickJS `schedule.js` scripts with fixed `ctx.now` clock and deterministic seeded `Math.random()`. Switching schedulers replays full review history non-destructively.
- **Prerequisites & Adaptive Decks:** Tag-based DAG gating (`concept::`/`needs::` with optional `implicitReviews` that credit due reviews without polluting FSRS logs) and Elo-style skill/variant difficulty estimation (`teach`/`measure`/`practice` goals in [`docs/types.md`](https://github.com/Zibhelina/etude/blob/main/docs/types.md) and [`src/core/adaptive.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/adaptive.ts)) designed specifically so difficulty adaptation does not corrupt FSRS's memory signal.

---

## 4. AI Grading & AI Features

### Integration with Card Types
- **Four grader modes** ([`docs/types.md`](https://github.com/Zibhelina/etude/blob/main/docs/types.md), [`src/core/ai.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/ai.ts)): `self`, `script`, `ai` (optional `vision: true`; drawings `{ image: "data:image/png;base64,..." }` always route to vision), and `hybrid` (script runs first; returning `{ defer: true }` or `score: null` escalates to AI).
- **Two-stage grading architecture:** For text answers, Etude separates **verdict** (default: OpenRouter's typed decisions endpoint `/api/alpha/decisions` with `liquid/d1-ultra`, returning calibrated probabilities across `incorrect`/`partial`/`correct` in ~8s timeout) from **feedback** (a chat model writing 2–4 concise markdown sentences). When no decision model is configured, or for images/vision or `retry.when` cards, a single `judgeWithLlm()` JSON call handles both verdict and feedback.
- **Cascading instructions:** Most-specific-first priority: (1) item fields (e.g., `rubric`), (2) item tag instructions (`a::b::c` → `a::b` → `a`), (3) deck → parent deck instructions, (4) card type `instructions`.
- **Other AI features:** `item ai-edit` (`aiEditFields()` proposes JSON field diffs without saving), on-demand feedback (`POST /api/study/feedback`), and in-app Ask Etude / external ACP agents.

### Provider Abstraction, Privacy & BYOK / Local Models
Defined in [`src/core/ai.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/ai.ts) and [`src/core/ai-providers.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/ai-providers.ts):
- **Four provider kinds:**
  1. `openrouter-decisions` (typed decision endpoint, BYOK via `OPENROUTER_API_KEY`).
  2. `openai-chat` (any OpenAI-compatible `/v1/chat/completions` endpoint: OpenRouter, OpenAI, local `llama.cpp`, `vLLM`, `Ollama`).
  3. `chatgpt` (user's ChatGPT Plus/Pro plan via OAuth to OpenAI's Responses API; tokens stored in `~/.etude/chatgpt.json` mode `0600`, never exposed to browser).
  4. `etude-cloud` (Etude's hosted AI credit proxy using `~/.etude/account.json` bearer token).
- **Privacy & secret handling ([`SECURITY.md`](https://github.com/Zibhelina/etude/blob/main/SECURITY.md)):**
  - AI is **off by default**; nothing leaves the machine until configured.
  - API keys live in `~/.etude/.env` (mode `0600`) or environment variables—never stored in SQLite and never returned by APIs. Settings store only the env var name (`apiKeyEnv`).
  - **Explicit per-provider consent (`aiConsent`):** `aiProviderId()` maps providers to IDs (`chatgpt`, `etude-cloud`, or hostname) and returns `null` for `localhost` / `127.*` / `::1` so local models bypass remote-data consent checks.
  - **Data minimization:** Only the prepared card fields (excluding `generator`), cascading instructions, and the student's answer/image are sent.

### Failure Modes & Graceful Degradation
Verified in [`src/core/ai.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/ai.ts) and [`docs/types.md`](https://github.com/Zibhelina/etude/blob/main/docs/types.md):
- If the decision model fails (timeout, HTTP error, bad JSON), `aiVerdict()` automatically **falls back to `judgeWithLlm(settings.feedback)`**—except on `AiConsentError` or when both decision and feedback use `etude-cloud` (avoiding double-calling on auth/rate-limit/credit errors).
- If AI grading fails entirely (network outage, out of credits, invalid JSON), the engine catches `AiError`, keeps the attempt as **ungraded**, and falls back to **self-rating** so study sessions are never blocked.

---

## 5. Anki Import Pipeline

Implemented in [`src/core/anki/`](https://github.com/Zibhelina/etude/tree/main/src/core/anki) (`package.ts`, `collection.ts`, `convert.ts`, `occlusion.ts`, `cloze.ts`) and documented in [`docs/anki.md`](https://github.com/Zibhelina/etude/blob/main/docs/anki.md):

### Supported Formats & Defenses
- **Packages:** Both `.apkg` (deck exports) and `.colpkg` (collection exports).
- **Storage formats:**
  - **New format (Anki 2.1.50+):** `collection.anki21b` (zstd-compressed SQLite with protobuf columns in `notetypes`, `fields`, `templates`, `decks`, `deck_config`) + protobuf `media` index (`MediaEntries`) + zstd-compressed numbered media entries.
  - **Legacy format:** `collection.anki21` / `collection.anki2` (plain SQLite with JSON in `col.models`/`decks`/`dconf`) + JSON `media` map.
- **Zero-external-proto parser & zip-bomb limits:** [`src/core/anki/package.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/anki/package.ts) implements a compact custom ZIP reader (no Zip64) and custom protobuf wire decoder using Node's built-in `inflateRawSync` and `zstdDecompressSync` with hard decompression caps (`2 GiB` collection, `100 MiB` per media file, `64 MiB` index, `16 GiB` total).
- **`COLLATE unicase` handling:** Anki's SQLite schema uses a custom `unicase` collation unknown to standard SQLite. [`src/core/anki/collection.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/anki/collection.ts) strips `COLLATE unicase` from `sqlite_master` via `PRAGMA writable_schema = ON` on a temporary copy (or in-memory in WASM mode).

### Mapping into Etude's Domain Model
- **Notetypes → Card Types (`anki-<slug>`):** Each Anki notetype becomes a programmable Etude card type whose `prepare` script embeds a JS Anki template renderer supporting `{{FrontSide}}`, `{{#F}}`/`{{^F}}`, `{{cloze:F}}`, `{{type:F}}`, `{{type:cloze:F}}`, `{{hint:F}}`, `{{text:F}}`, `{{furigana:F}}`, `{{Tags}}`, `{{Deck}}`, `{{Subdeck}}`, `{{Card}}`, `{{Type}}`, MathJax `\(…\)`/`\[…\]`, and `.nightMode` dark-theme adaptation. `{{type:}}` templates receive a script grader; others are self-graded.
- **Image Occlusion → Built-in `occlusion` type:** Both Anki 23.10+ built-in IO (`{{c1::image-occlusion:rect:...}}`) and the Image Occlusion Enhanced add-on (SVG masks merged into one item per mask) are converted directly into Etude's native `occlusion` card type, preserving review history.
- **Notes, Cards, Decks, Configs, Media, Revlog:**
  - Notes → items (`id: anki-<guid>`, fields stored as `html` kind); cards → faces `t0…` or `c1…`.
  - Decks (`\x1f` → `::`) & deck configs → presets (`anki-<slug>` with learning/relearning steps, limits, max interval, desired retention, sibling burying, and 17/19/21 FSRS weights). Filtered decks are skipped; their cards return to home decks.
  - Media files copied to `<collection>/media/anki/<name>` with `<img src>`, `url()`, and `[sound:]` rewritten to `/media/anki/<name>` (and `<audio controls>`).
  - Review logs (`revlog`) and FSRS memory states (`data` JSON `s`/`d`/`lrt`) carry over.
- **Idempotency & limitations:** Re-importing updates items/presets in place by `anki-<guid>` without duplicating reviews or overwriting progress made in Etude. Dry runs execute inside a rolled-back SQLite transaction. Limitations: add-on JS/TTS template tags don't run; `{{Tags}}`/`{{Deck}}` are static import-time snapshots; scheduling import is one-way; deleted clozes leave existing cards intact.

---

## 6. Agent CLI, MCP & In-App Agent Design

### JSON-First CLI Architecture
Defined in [`src/cli/registry.ts`](https://github.com/Zibhelina/etude/blob/main/src/cli/registry.ts) and [`docs/cli.md`](https://github.com/Zibhelina/etude/blob/main/docs/cli.md):
- **Single source of truth:** All **364 commands** (across `deck`, `preset`, `item`, `card`, `tag`, `study`, `note`, `folder`, `course`, `agenda`, `stats`, `pack`, `anki`, `type`, `scheduler`, `plugin`, `market`, `sync`, `share`, `account`, `agent`, `agents`, `settings`, `media`, `db`, `mcp`, `serve`, etc.) are declared in `src/cli/registry.ts`. `--help`, machine-readable `etude commands`, `docs/cli.md`, and the in-app agent's `etude_help` tool are all generated from this registry.
- **Agent-ergonomic I/O:**
  - Default output is stable JSON on stdout (pretty on TTY, compact on pipe); errors go to stderr as `{"error": "...", "code": "..."}` with semantic exit codes (`0` ok, `1` internal, `2` usage, `3` not_found, `4` validation, `5` conflict, `6` external, `7` sync_required).
  - Shell-safe inputs: dynamic `--<field>`, `--<field>-file`, `-` (stdin), `--fields`, `--set key=value`, and bulk piped IDs (`--ids | ... -`).
  - **Safe writes:** 118 write commands support `--dry-run` (implemented generically by running the command in a SQLite transaction and rolling it back, returning `"dryRun": true`). Destructive commands require `--yes`.
- **Direct DB access:** The CLI opens SQLite directly in WAL mode (no running server required; safe to run concurrently with `etude serve` or Electron, which detects external commits via `PRAGMA data_version` in `Db.changeStamp()`).

### MCP Server, Ask Etude & Guardrails
- **MCP (`etude mcp`, [`docs/mcp.md`](https://github.com/Zibhelina/etude/blob/main/docs/mcp.md)):** Stdio server exposing dedicated Notebook tools (`notes_tree`, `notes_read`, `notes_patch`, `notes_block`, `notes_canvas`, `notes_kanban`, `notes_view`, etc.) plus universal `etude_help` and `etude_run`, with optional `--read-only`.
- **Ask Etude & ACP ([`docs/agent.md`](https://github.com/Zibhelina/etude/blob/main/docs/agent.md)):** In-app chat supporting both direct LLM tool-calling (`etude_help`, `etude_run`, `read_attachment`, `ui`) and external **Agent Client Protocol (ACP)** subprocesses (Hermes, Claude Code, Codex, Gemini CLI), with mid-turn **Steer**, SSE streaming, rich reply embeds (`widget`, `chart`, `note`, `::card`), and automatic `VACUUM INTO` collection snapshots (last 10 kept) for one-click undo (disabled in synced collections to protect CRDT causality).
- **Prompt-injection guardrails ([`src/core/agent-guard.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/agent-guard.ts)):** Both Ask Etude and `etude mcp` are blocked from modifying `ai.agents`, agent profiles, `aiConsent`, provider URLs/API key env names, plugins, sync/share/account credentials, Market catalog URLs, or reading/writing arbitrary filesystem paths (Ask Etude may only read files inside its own conversation attachment directory).

---

## 7. Self-Hosting, Storage, Auth/Multi-User Stance & Lessons for OpenStudy

### Self-Hosting, Storage & Auth Stance
- **Storage:** Single SQLite file (`~/.etude/etude.db`) + local `media/` directory. Dual-driver abstraction ([`src/core/sql.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/sql.ts)) lets the exact same core run on `node:sqlite` (Node >= 24) and `@sqlite.org/sqlite-wasm` + OPFS (browser PWA / Capacitor mobile).
- **Network & auth model ([`SECURITY.md`](https://github.com/Zibhelina/etude/blob/main/SECURITY.md), [`src/server/app.ts`](https://github.com/Zibhelina/etude/blob/main/src/server/app.ts)):**
  - **Single-user / single-collection:** One server instance = one SQLite database. No built-in multi-user accounts, RBAC, or per-user tenant isolation in the self-hosted server.
  - Binds to `127.0.0.1` by default; refuses non-loopback hosts unless `--token` / `ETUDE_TOKEN` is set.
  - Protects local servers against DNS rebinding (`hostAllowed()` allows only localhost, `.ts.net` Tailscale MagicDNS, or `--allow-host`) and cross-site writes (mutating `/api/*` requests require `application/json` and same-host `Origin`).
  - **Important caveat:** `/frame/*`, `/runtime/*`, and `/media/*` are served **without the bearer token** (`SECURITY.md` explicitly warns: *"treat drawings and attachments as readable by anyone who can reach the port"*).
- **Multi-device Sync & Collaboration ([`docs/sync.md`](https://github.com/Zibhelina/etude/blob/main/docs/sync.md), [`docs/sharing.md`](https://github.com/Zibhelina/etude/blob/main/docs/sharing.md)):**
  - Multi-device sync uses SQLite triggers + Hybrid Logical Clocks (HLC) + state-based field-register CRDT + deterministic FSRS replay + chunked gzipped AES-256-GCM snapshots, syncing over either a shared folder or an external `etude-cloud` server (which also handles email/passkey accounts, paid Market Stripe Connect, and E2EE Shared Spaces using ECDH P-256 + ECIES per-device epoch keys).

### Key Architectural Lessons & Trade-Offs for OpenStudy
Because OpenStudy is an **AGPL-3.0 self-hostable multi-user spaced repetition PWA**, Etude's source code offers concrete architectural lessons (and pitfalls to avoid):

1. **Adopt: Two-tier sandboxing for programmable cards (QuickJS WASM + opaque-origin iframe + strict CSP).**
   - Running untrusted `prepare`/`grade`/`generator` scripts in QuickJS WASM (with memory/stack/time caps and module recovery on abort) and rendering templates in `<iframe sandbox="allow-scripts">` (no `allow-same-origin`, `connect-src` locked to origin) is a clean, battle-tested security model.
   - *Multi-user caveat for OpenStudy:* Unlike Etude's unauthenticated `/media/*` and `/frame/*` routes, a multi-user server **must** authorize media/asset access (e.g., via short-lived signed URLs or capability tokens scoped to the card/session) so opaque-origin iframes can fetch a user's private media without exposing it to other users or the public internet.
2. **Adopt: Deterministic FSRS fuzz seeding & decoupled `attempts` vs `reviews`.**
   - Seeding `ts-fsrs` fuzz with `(cardKey, reps)` guarantees identical scheduling across rating previews, offline clients, and sync replays.
   - Separating `attempts` (seed + view + answer + grade) from `reviews` (rating + `card_before` + scheduling delta) cleanly supports practice mode, AI retries, undo, and non-FSRS drills.
3. **Adopt: Simple, non-corrupting exam-deadline capping.**
   - `capToDeadline()` (halving remaining time when uncapped due > `deadline - margin`) gives useful exam cramming without breaking FSRS stability/difficulty math.
4. **Adopt: Single-registry JSON-first CLI / MCP design with transactional `--dry-run` and prompt-injection guardrails.**
   - Generating CLI help, docs, and agent tool schemas from one typed registry—and enforcing an explicit allowlist/guard layer (`agent-guard.ts`) for agent-driven writes—scales cleanly to an API-first multi-user app.
5. **Watch out for: Scope creep & SQLite-per-instance lock-in.**
   - Etude has grown into a full Notion/Obsidian + Excalidraw + Kanban + Courses + Marketplace + ACP host suite (`src/core/engine.ts` alone is ~216 KB, `src/core/agent.ts` is ~125 KB). For OpenStudy, keeping the core focused on spaced repetition, clean multi-user data isolation, and offline-first PWA sync avoids massive maintenance surface.
   - Etude's sync architecture (SQLite triggers + HLC + CRDT projection + separate `etude-cloud` server) is a direct consequence of being single-user local-first; a multi-user self-hostable server (e.g., PostgreSQL or per-user SQLite with a first-class sync API) can simplify auth, sharing, and multi-device sync substantially if designed multi-tenant from day one.
6. **Watch out for: Licensing & contributor terms.**
   - Both Etude and OpenStudy are `AGPL-3.0`, so direct code copying would require strict AGPL-3.0 attribution/compliance (and Etude also has a `CLA.md` and `TRADEMARK.md`); treat Etude as an architectural reference rather than a copy-paste source.

---

## Contradictions & Discrepancies Found in Primary Sources

1. **QuickJS stack limit:** [`docs/types.md`](https://github.com/Zibhelina/etude/blob/main/docs/types.md) documents "a 1 MB stack", whereas [`src/core/sandbox.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/sandbox.ts) actually enforces `runtime.setMaxStackSize(256 * 1024)` (256 KiB) to prevent host WASM stack unwinding.
2. **Minimum Node version:** [`package.json`](https://github.com/Zibhelina/etude/blob/main/package.json) (`"node": ">=24"`) and [`README.md`](https://github.com/Zibhelina/etude/blob/main/README.md) specify Node 24+, whereas [`docs/cli.md`](https://github.com/Zibhelina/etude/blob/main/docs/cli.md) casually refers to "Node 26 runs the TypeScript directly".

## Missing Evidence / Open Questions

- **`etude-cloud` server implementation:** The sync/account/sharing/hosted-AI cloud server (`sync.etude.study`) is a separate repository/service not included in `Zibhelina/etude`, so its server-side storage and multi-tenant implementation could not be audited directly.
- **Browser/WASM QuickJS performance & mobile limits:** While `package.json` includes `quickjs-emscripten` and `@sqlite.org/sqlite-wasm` and `test:wasm`, we did not benchmark cold-start latency or memory pressure of running QuickJS WASM + SQLite WASM simultaneously on low-end mobile browsers.

## Sources

- **Kept (primary sources, all from `Zibhelina/etude` `main` / v3.4.2):**
  - [`package.json`](https://github.com/Zibhelina/etude/blob/main/package.json) — version, license, dependencies (`ts-fsrs`, `quickjs-emscripten`, `@sqlite.org/sqlite-wasm`, `hono`, `@open-spaced-repetition/binding`).
  - [`README.md`](https://github.com/Zibhelina/etude/blob/main/README.md) — feature inventory, quick start, client matrix.
  - [`SECURITY.md`](https://github.com/Zibhelina/etude/blob/main/SECURITY.md) — trust model, single-tenant boundary, unauthenticated frame/media caveat, AI data disclosure.
  - [`src/core/db.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/db.ts) & [`src/core/model.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/model.ts) — SQLite schema and TypeScript domain model.
  - [`src/core/sandbox.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/sandbox.ts) & [`src/server/frame.ts`](https://github.com/Zibhelina/etude/blob/main/src/server/frame.ts) — QuickJS WASM sandbox, prelude, iframe CSP, plugin CSP.
  - [`src/core/scheduler.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/scheduler.ts), [`src/core/schedulers.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/schedulers.ts), [`src/core/optimize.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/optimize.ts) — FSRS-6 integration, deterministic fuzz, `capToDeadline`, pluggable schedulers, `fsrs-rs` optimizer.
  - [`src/core/ai.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/ai.ts) & [`src/core/ai-providers.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/ai-providers.ts) — AI grading pipeline, provider abstraction, consent, fallbacks.
  - [`src/core/anki/package.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/anki/package.ts), [`collection.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/anki/collection.ts), [`convert.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/anki/convert.ts) — `.apkg`/`.colpkg` parser, zstd/protobuf decoding, schema patching, mapping.
  - [`src/cli/registry.ts`](https://github.com/Zibhelina/etude/blob/main/src/cli/registry.ts), [`src/core/agent-guard.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/agent-guard.ts), [`src/server/app.ts`](https://github.com/Zibhelina/etude/blob/main/src/server/app.ts), [`src/server/routes-study.ts`](https://github.com/Zibhelina/etude/blob/main/src/server/routes-study.ts), [`src/core/sql.ts`](https://github.com/Zibhelina/etude/blob/main/src/core/sql.ts) — CLI registry, agent guardrails, HTTP auth/CSRF/DNS-rebinding, study routes, dual SQL driver.
  - [`types/code/type.json`](https://github.com/Zibhelina/etude/blob/main/types/code/type.json), [`types/code/grade.js`](https://github.com/Zibhelina/etude/blob/main/types/code/grade.js), [`types/free/type.json`](https://github.com/Zibhelina/etude/blob/main/types/free/type.json) — concrete built-in card types.
  - [`docs/types.md`](https://github.com/Zibhelina/etude/blob/main/docs/types.md), [`docs/schedulers.md`](https://github.com/Zibhelina/etude/blob/main/docs/schedulers.md), [`docs/anki.md`](https://github.com/Zibhelina/etude/blob/main/docs/anki.md), [`docs/cli.md`](https://github.com/Zibhelina/etude/blob/main/docs/cli.md), [`docs/agent.md`](https://github.com/Zibhelina/etude/blob/main/docs/agent.md), [`docs/mcp.md`](https://github.com/Zibhelina/etude/blob/main/docs/mcp.md), [`docs/sync.md`](https://github.com/Zibhelina/etude/blob/main/docs/sync.md), [`docs/sharing.md`](https://github.com/Zibhelina/etude/blob/main/docs/sharing.md), [`docs/account.md`](https://github.com/Zibhelina/etude/blob/main/docs/account.md), [`docs/plugins.md`](https://github.com/Zibhelina/etude/blob/main/docs/plugins.md) — official technical docs.
- **Rejected/deprioritized:** Secondary GitHub release snippets from web search — superseded by direct inspection of the cloned repository source code and docs.

## Next Steps

1. Decide OpenStudy's card-extensibility boundary: whether OpenStudy wants full programmable card types (requiring a two-tier QuickJS + opaque-iframe sandbox and signed media capability URLs for multi-user isolation) or a curated set of declarative card templates first.
2. Design OpenStudy's multi-user media & iframe auth strategy early so opaque-origin card frames cannot leak private attachments across tenants.
