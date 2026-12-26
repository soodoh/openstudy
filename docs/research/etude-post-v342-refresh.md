# Research: Refresh of `Zibhelina/etude` Upstream Audit (v3.4.2 → v3.12.1 / `main`)

**Target repository:** [`Zibhelina/etude`](https://github.com/Zibhelina/etude)  
**Audited delta:** [`v3.4.2`](https://github.com/Zibhelina/etude/tree/v3.4.2) (`4bab62c`, our v1 baseline on [`research/etude-audit`](https://github.com/soodoh/openstudy/blob/research/etude-audit/docs/research/etude-audit.md)) → [`v3.12.1`](https://github.com/Zibhelina/etude/tree/v3.12.1) (`63dc106`, latest release) and `main` HEAD `bf8e3e0` (**710 commits** across 8 minor releases: `v3.5`–`v3.12`).  
**License & runtime:** Still `AGPL-3.0-only`, Node >= 24 (`package.json`), `node:sqlite` + `@sqlite.org/sqlite-wasm`, Hono, React/Vite, `ts-fsrs` `^5.4.2`, `quickjs-emscripten`.

## Summary

Between `v3.4.2` and `v3.12.1`, the majority of `Zibhelina/etude`'s commit volume went into out-of-scope workspace expansion (31 bundled flagship Courses, 3D Living Worlds & educational games, Notebook Databases + Notion import, Calendar, Etudex Terminal, Deck Skins, and Desktop/Mobile UI overhauls). However, Etude also shipped **substantial, directly relevant upgrades inside OpenStudy's post-v1 scope**:

1. **Scheduling (`v3.5`–`v3.12`):** Easy Days (`easyDays`), Load Balance (`enableLoadBalance`), collection-wide FSRS defaults, independent `buryReviewSiblings`, leech detection (`leechThreshold`/`leechAction`) with Undo rollback, non-inherited `todayLimits`, `optimizeIgnoreBefore` for FSRS optimization, `maxAnswerSeconds` clamping, non-destructive **FSRS Backlog Spreading** (`spreadBacklog`) + 15-card **Warmup** queues, adaptive level-check gating, and—surprisingly—a standalone **FIRe (Fractional Implicit Repetition)** mastery engine (`web/src/pages/course/v3/fire-engine.ts`) inside `course/3`.
2. **CLI, MCP & Guardrails:** Documented CLI commands grew from 351 to **441** (+90); `etude mcp` added **3 discovery profiles** (`--core`, `--slim`, `--read-only`), **21 tools**, `structuredContent`, **8-step guarded batches**, and **MCP Resources & Prompts**; `agent-guard.ts` hardened against SSRF, capability-toggle tampering, and dangling symlinks; SQLite dry-runs moved to isolated rollback-only savepoints (`Db.dryRunTx()`).
3. **Programmable Cards & Sandbox:** Still the same **12 built-in card types**, with important hardening: `std.parseNumber` replaced `Function()` with a recursive-descent parser; `cloze` marked `text` `private: true` with balanced TeX-brace scanning; `code` switched to structural value equality; `frameDocCsp()` added HTTP-header CSP for `/frame-doc/:id`; and card runtime gained sticky question pinning (`stickyPromptOf`), host-managed game fullscreen, audio autoplay/interrupt/replay controls, preview audio silencing, and HTML-safe card i18n (`runtime/i18n.js`).
4. **Opt-in BYOK / Local AI:** Added native **Anthropic Messages API** support, a 6-provider Direct API catalog (Anthropic, OpenAI, Gemini, Groq, DeepSeek, xAI), local OpenAI-compatible server auto-detection (`Ollama`, `LM Studio`, `llama.cpp`/`vLLM`), SSRF-safe **dry-run API key testing** before saving (`testAiCandidate()`), `response_format` fallback + balanced-brace JSON extraction for local models, and separate `assistantEnabled` / `gradingEnabled` capability toggles.
5. **Portable JSON Packs & Anki Interop:** `pack/1` gained optional self-contained **`mediaFiles`** (SHA-256 content-addressed base64 media + deck skins) with hash verification and atomic rollback on failure; Anki import hardened LaTeX cloze brace handling, `[$$]` math rendering, protobuf varint caps, and staged media rollback.
6. **Architecture & Self-Hosting:** `src/core/engine.ts` was decomposed from a 216 KB monolith into a 63 KB facade + 20 zero-cycle domain modules (`engine-*.ts`); Etude's own HTTP server remains **strictly single-user** with unauthenticated `/media/*` and `/frame/*`, while `Zibhelina/etude-cloud-public` (AGPL-3.0) was open-sourced and documented in [`docs/self-hosting.md`](https://github.com/Zibhelina/etude/blob/bf8e3e0/docs/self-hosting.md).

---

## 1. CLI & MCP Server Changes, Architecture & Guardrails

### CLI Expansion (`docs/cli.md`, `src/cli/`)
- **Surface growth:** Documented `etude` commands in [`docs/cli.md`](https://github.com/Zibhelina/etude/blob/bf8e3e0/docs/cli.md) grew from **351** (`v3.4.2`) to **441** (`v3.12.1`, **+90 commands**), adding 9 top-level command groups (`calendar`, `etudim`, `feedback`, `home`, `notify`, `skill`, `speech`, `telemetry`, `terminal`).
- **SRS/core additions since `v3.4.2`:**
  - `etude home summary`, `etude home spread-backlog`, `etude home undo-spread`, `etude home visit` (commit `d251df0`, `16308ab`) — CLI parity for local home summary and non-destructive FSRS backlog spreading.
  - `etude deck set/unset <deck> --today` (`7d4a3a6`) — temporary today-only daily limit overrides (`todayLimits`), plus `etude deck skin` (`deck` group: 19 → 20).
  - `etude study --warmup` (`d251df0`) — 15-card returning-learner warmup queue flag.
  - `etude speech {models,speak,transcribe}` (`v3.9.1`) — CLI parity for local/direct speech backends.
  - `etude notify {list,send,read,dismiss,clear}` (`df751c3`), `etude feedback send` (`5f5e0f3`), `etude skill {list,show,install}` (`d1b15b8`), `etude telemetry {status,internal,reset-id}` (`v3.9.1`).
- **Savepoint-isolated transactional dry runs (`src/core/db.ts`, commit `df751c3`):** Added `Db.dryRunTx()`, `Db.savepoint()`, and `Db.afterCommit()`, plus a `rollbacks` counter in `Db.changeStamp()`. Previously, `--dry-run` rolled back an outer transaction; savepoint isolation lets nested Pack and Anki dry runs roll back cleanly without corrupting an outer transaction or firing post-commit hooks.

### MCP Server Overhaul (`src/cli/commands/mcp*.ts`, `docs/mcp.md`)
Decomposed from a single 516-line `mcp.ts` into five modules (`mcp.ts`, `mcp-protocol.ts`, `mcp-tools.ts`, `mcp-tools-core.ts`, `mcp-tools-notes.ts`; commits `726fc35`, `d1b15b8`, `d251df0`, `f5cb4af`, `6802d90`):
- **21 tools & 3 discovery profiles (`docs/mcp.md`, `src/cli/commands/mcp-tools.ts`):**
  - **Default:** 21 tools (`notify`, Notebook/DB tools, `home_summary`, `calendar_read`/`write`, `plugins_info`, `widget_ui`, `etudim`, `etude_help`, `etude_run`).
  - **`--core` (`ETUDE_MCP_PROFILE=core`):** Lists **16** everyday tools upfront to keep LLM context compact; 5 deferred tools (`notes_block`, `notes_kanban`, `notes_database`, `notes_organize`, `notes_view`) remain directly callable by name or via `etude_help` + `etude_run`.
  - **`--slim` (`ETUDE_MCP_PROFILE=slim`):** Lists **only** `etude_help` and `etude_run` (discovery-only; permissions unchanged).
  - **`--read-only`:** Restricts to **11** read-only tools, mutates tool schemas dynamically to restrict `notes_database.action` to `DATABASE_READS` and `notify.action` to `["list"]`, refuses `etudim` `save_note`, and blocks write commands in `etude_run` (while still permitting `--help` and `--dry-run`).
- **Structured outputs & guarded batches (`src/cli/commands/mcp-protocol.ts`, `mcp-tools.ts`, commit `726fc35`):**
  - Emits MCP **`structuredContent`** alongside serialized JSON text when a tool returns structured data.
  - `etude_run` now accepts a `batch` array of **1–8** `{ argv, stdin? }` steps executed sequentially; stops on first failure **without rollback**, validating every step against the full guardrails before running.
- **MCP Resources & Prompts (`src/cli/commands/mcp-protocol.ts`, commit `d1b15b8`):**
  - `resources/list` & `resources/read`: serves bundled Markdown resources `etude://skills/etude-tutor`, `etude://skills/etude`, and `etude://etudim/guide`.
  - `prompts/list` & `prompts/get`: exposes `etude-tutor` prompt with optional `topic`, `level`, and `deck` arguments.

### Prompt-Injection Guardrail Hardening (`src/core/agent-guard.ts`, commits `0a72fef`, `b7c7db3`)
- **Decoupled contract:** Replaced direct CLI coupling with `CommandDescriptor` (`src/core/command-contract.ts`) so core has zero upward dependency on `src/cli/`.
- **Settings allowlist vs. capability locks:** Expanded `AGENT_SETTINGS` to include the 23 new collection-wide study/FSRS/review-UX settings (`newPerDay`, `reviewsPerDay`, `desiredRetention`, `learningSteps`, `relearningSteps`, `newOrder`, `reviewOrder`, `newMix`, `burySiblings`, `buryReviewSiblings`, `newCardsIgnoreReviewLimit`, `leechThreshold`, `leechAction`, `maxAnswerSeconds`, `audioAutoplay`, `showButtonIntervals`, `showRemainingCount`, `showCardTimer`, `spaceAnswersCard`, `audioInterruptOnAnswer`, `minimalReviewChrome`, `reduceMotion`), while explicitly **blocking** agents from flipping `ai.assistantEnabled`, `ai.gradingEnabled`, `ai.floatingAsk`, or `aiConsent`.
- **Expanded user-only deny boundaries:** Blocked agents/MCP from `calendar subscribe`/`sync` (outbound SSRF fetches), `skill install` (writes host skill directories), `feedback send`, `telemetry internal`/`reset-id`, `etudim render --out` (any disk write), `terminal`, `market publish`, `media prune`, and `sync password`.
- **Fail-closed symlink checks (`v3.9.7`, `b7c7db3`):** Attachment-directory containment now uses `lstatSync` + `realpathSync` and fails closed when a symlink is dangling or unresolvable (`if (!root || !resolved || !inside(resolved, root))`).

---

## 2. Programmable & Interactive Card Types

### Built-In Card Types & Watch Mode
- **No new built-in flashcard types:** `types/` still contains the exact same **12** built-in types from `v3.4.2` (`basic`, `typed`, `cloze`, `numeric`, `mcq`, `match`, `order`, `free`, `math`, `code`, `draw`, `occlusion`).
- **Watch mode (`mode: "watch"`):** Architecture and `demo.js` contract are unchanged; received 18-locale localization (`ed3d8e8`, `53238e0`) and query optimization for `watchList` (`v3.10.4`).

### QuickJS Sandbox & Built-In Grader Hardening
- **Eliminated `Function()` inside QuickJS prelude (`src/core/sandbox.ts`):** `std.parseNumber()` previously evaluated sanitized arithmetic strings via `Function('"use strict"; return (' + s + ');')()`. It is now a pure recursive-descent parser (`depth <= 100`) handling unary signs, right-associative `^`/`**`, `×`/`−`, scientific notation, and decimal commas (`1,5`). Resource limits (**64 MiB** memory, **256 KiB** stack, **500 ms** timeout / **1,000 ms** grade) and `dropModule()` crash recovery remain unchanged.
- **Built-in card type fixes (`types/*`, commits `c128c8c`, `5aa142c`, `6e96238`):**
  - **`cloze` (`types/cloze/type.json`, `prepare.js`):** Marked `text` as **`private: true`** (preventing raw answer leakage into the client view before submission) and rewrote blank extraction with balanced single-brace scanning so TeX expressions like `x^{{{2}}}` don't break cloze boundaries, using a collision-free placeholder prefix (`⟦`, `⟦#`, …).
  - **`code` (`types/code/grade.js`):** Replaced naive `JSON.stringify` equality with structural deep value comparison (object-key-order independent, handles `NaN`, `undefined`, and `±Infinity` accurately).
  - **`numeric` (`types/numeric/grade.js`):** Strips declared `p.unit` case-insensitively first, then falls back to an exponent-aware unit regex (`FALLBACK_UNIT`) that preserves scientific notation (`e`/`e^`).
  - **`occlusion` (`types/occlusion/grade.js`):** Tightened Levenshtein fuzzy-match pruning (`Math.abs(given.length - t.length) <= allowed(t.length)`) so a short exact-only alias never shadows an equally close typo of a longer label.
  - **`order` (`types/order/grade.js`):** Uses `Map` lookup, guards empty orders (`score: null`), and caps non-exact LIS partial credit at `0.9`.
  - **`typed` (`types/typed/grade.js`):** Explicitly rejects empty/whitespace-only answers (`given.trim() !== ""`) even if a regex answer could match empty.
  - **Math expression parser (`runtime/mathexpr.js`, `src/shared/math-expr*.ts`, commits `c128c8c`, `6e96238`, `095d15d`):** Shared symbolic math AST/expression evaluation hardened and extracted for reuse across `math` cards and `course/3` symbolic math drills.

### Frame CSP & Client Card Runtime (`src/server/frame.ts`, `runtime/*`, `docs/types.md`)
- **HTTP-header CSP for `/frame-doc/:id` (`src/server/frame.ts`):** Added `frameDocCsp()` enforcing `sandbox allow-scripts allow-pointer-lock` and strict directives at the HTTP header level for unsaved card previews and HTML widget frames so unclosed HTML comments or leading markup can never bypass `<meta>` CSPs. Hardened `frameCsp()` `base-uri` handling for Capacitor's opaque `capacitor://localhost/` origin.
- **Sticky question pinning (`runtime/dock.js`, commit `97a8cbe`):** `stickyPromptOf()` inspects the card's prompt text and bottom edge on layout changes so the Study screen pins a compact sticky question header when learners scroll long cards (disabled in Browse/editor previews).
- **Host-managed fullscreen (`runtime/runtime.js`, `docs/types.md`, commit `2a902d6`):** Extended `etude.screen` from `{ height }` to `{ height, canFullscreen, fullscreen }` and added `etude.setFullscreen(active)` for `fitScreen: true` interactive games in Study.
- **Audio controls & preview silencing (`runtime/audio.js`, `runtime/runtime.js`, commits `7d4a3a6`, `3c38a3a`):**
  - Honors `audioAutoplay` (front audio on reveal, answer audio after grading), `audioInterruptOnAnswer` (stops front audio on submit/reveal), and `R` shortcut replay via postMessage `play`/`replay`.
  - In non-interactive preview frames (e.g., Card Types gallery thumbnails), `runtime/audio.js` installs a `MutationObserver` and overrides playback hooks to silence `<audio>`, `<video>`, `etude.play()`, Web Audio, and speech synthesis.
- **HTML-safe card i18n (`runtime/i18n.js`, commits `a70e3b1`, `3e2978b`, `2f18fb3`):** Added `etude.t()`, `etude.onLocale()`, and slot-based `[data-i18n-slots]` text-node replacement so all 12 built-in card types update live on locale switches without granting translated strings HTML injection access.
- **Adjacent declarative widget runtime (`Etudim` / Widget UI Kit, `v3.8.4`, `v3.8.8`, `d1b15b8`):** Built primarily for Ask Etude, Courses, and Notebook (`src/shared/etude-widgets-runtime.ts`, `src/shared/widget-ui-css.ts`), supporting declarative JSON widgets (`tree`, `graph`, `plane`, `trace`, `plot`, `surface3d`, `equation`, `manim`) plus a lazy Manim-TS WebGL2 renderer and `--ew-*` / `.ew-*` tokens. Not directly embedded as a new built-in flashcard type, though its CSS/schema patterns inform rich STEM visuals.

---

## 3. Advanced Scheduling

### FSRS-6 Enhancements & New Deck/Collection Controls (`src/core/scheduler.ts`, `src/core/model.ts`, `src/core/engine-reviews.ts`, `src/core/engine-queue.ts`)
Shipped primarily in `v3.5.0`, `v3.8.5` (`8676d60`), `v3.8.6` (`7d4a3a6`), and `v3.10.4` (`5aa142c`):

| Capability | Primary Source | Behavior & Architectural Details |
| --- | --- | --- |
| **Easy Days** | `PresetConfig.easyDays`, `pickBalancedInterval()`, `applyEasyDays()` in [`src/core/scheduler.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/scheduler.ts) | 7 Sun–Sat multipliers in `[0, 1]` (`Normal`/`Reduced`/`Minimum`). Shifts review cards (`state === 2`, `scheduled_days >= 2`) within FSRS-style fuzz bounds (`delta = max(2, ...)` up to ±14d) away from lighter days while respecting `deadline - deadlineMargin`. Deterministic `applyEasyDays()` runs during sync replay (`utc = true`) and local `reschedule()` (`utc = false`). |
| **Load Balance** | `PresetConfig.enableLoadBalance`, `pickBalancedInterval()` in [`src/core/scheduler.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/scheduler.ts) | Scores candidate days in the fuzz window via `(countsByDay + 1) / max(easyWeight, 0.01)` (with `1e9` penalty on zero-weight days unless all candidates are zero) to steer reviews toward quieter upcoming days. Live-only (replay falls back to deterministic Easy Days without live collection counts). |
| **Collection-wide FSRS defaults** | `src/core/model.ts`, `docs/schedulers.md`, `8676d60`, `7d4a3a6` | Promoted `newPerDay`, `reviewsPerDay`, `desiredRetention`, `learningSteps`, `relearningSteps`, `newOrder`, `reviewOrder`, `newMix`, `burySiblings`, `buryReviewSiblings`, `newCardsIgnoreReviewLimit`, `leechThreshold`/`leechAction`, `maxAnswerSeconds`, and `audioAutoplay` into `settings` (`/api/defaults`) as the base inheritance layer below parent decks → presets → deck overrides. |
| **Independent review-sibling burying** | `PresetConfig.buryReviewSiblings` (`v3.5.0`) | Split `buryReviewSiblings` (default `false`) from `burySiblings` (new siblings, default `true`). Learning siblings are never buried. |
| **Leech detection + Undo** | `leechThreshold` (default `8`), `leechAction` (`"tag"` \| `"suspend"`), [`src/core/engine-reviews.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/engine-reviews.ts) | Flags cards on review lapses reaching threshold, adds `"leech"` tag, and optionally sets `suspended = 1`. `ReviewSnapshot` stores `leechAdded` and prior `suspended` state so Undo cleanly removes the tag and unsuspends. |
| **Today-only limits** | `PresetConfig.todayLimits` (`{ day, newPerDay?, reviewsPerDay? }`), [`src/core/engine-queue.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/engine-queue.ts) | Non-inherited single-day (`YYYY-MM-DD`) limit override on a deck via UI or `etude deck set <deck> --today`. |
| **Queue orders & limits** | `src/core/model.ts` | Added `newOrder: "added-desc"` (Newest first), `reviewOrder: "retrievability-desc"` (Highest recall first), `newCardsIgnoreReviewLimit` (default `true`), and `maxAnswerSeconds` (default `60`, clamps recorded `duration_ms`). |
| **Fractional learning steps** | `stepMinutes()` in `src/core/scheduler.ts` | Converts fractional steps (e.g., `0.5h`, `1.5d`) to integer `${minutes}m` before passing to `ts-fsrs` (which parses only integer prefixes). |
| **Exam deadline replay fix** | `capToDeadline()` & `replay()` in `src/core/scheduler.ts` | Fixed `capToDeadline()` to return `min(due, target)` and moved deadline capping + Easy Days shifting inside the per-review `replay()` loop (previously applied once at the end of `replay()` against wall-clock `now`). |
| **Scoped Study Undo & Batch Queue** | `src/server/routes-study.ts`, `src/core/engine-reviews.ts` (`5aa142c`) | `POST /api/study/undo` now accepts optional `deck` scoping + `expectedReviewId` optimistic concurrency check (`409`); `POST /api/study/next` and `POST /api/study/counts` accept bounded `allowedCardIds` batches (`batchScope`). |

### Non-Destructive FSRS Backlog Spreading & Warmup Queues (`src/core/home.ts`, commit `16308ab`)
- **`spreadBacklog(etude, { days = 7 })`** (valid range `2..30` days, triggered when returning learners have backlog `> 2 × dailyReviewGoal`, default goal `25`):
  - Distributes due/overdue review cards' `due` timestamps across `[today, today + days)` ordered by **descending FSRS retrievability** (easiest recoveries stay due today; harder overdue cards spread across subsequent days).
  - Leaves FSRS `stability`, `difficulty`, `reps`, and `lapses` strictly untouched.
  - Persists up to 12 reversible undo tokens in a local-only table `local_home_spread_undo` (explicitly excluded from sync CRDT tables in `src/core/sync/log.ts`). Exposed via `/api/home/spread-backlog`, `/api/home/spread-backlog/undo`, and `etude home spread-backlog` / `undo-spread`.
- **Warmup queue:** 15-card returning-learner session (`warmup: true` on `/api/study/next`, `etude study --warmup`) to ease back into overdue collections.

### FSRS Optimizer, Pluggable Schedulers, Adaptive Decks & Prerequisite DAGs (including `course/3` FIRe)
- **FSRS Optimizer (`src/core/optimize.ts`, `src/core/model.ts`):** Still dynamically loads optional native Rust `@open-spaced-repetition/binding` (`MIN_REVIEWS = 400`), now with **`optimizeIgnoreBefore`** (ISO date/timestamp cutoff in `PresetConfig`) so decks can exclude legacy/corrupted review history from weight fitting, plus strict `FsrsBinding` TypeScript typing.
- **Pluggable Schedulers (`src/core/schedulers.ts`, `src/core/review-replay.ts`):** Still built-in `drill` + `leitner` + custom QuickJS `schedule.js`. Added **`readScheduler()`** defensive normalization at the persistence read boundary (validating option names, `groupBy` paths, numeric defaults/bounds, and blocking `__proto__`), and extracted incremental sync checkpoint replay into `src/core/review-replay.ts`.
- **Adaptive Decks (`src/core/adaptive.ts`, `v3.7.0`):**
  - **Level-check gating:** `levelFrontier()` now gates `checkLevel` cards until *every* card in that level has been seen (`unseen === 0`) and `st.progress >= cfg.levelAdvanceAt`.
  - **Study-day pace fix:** `pace()` now computes `activeDays` via `sched.studyDayStart(new Date(r.ts), hour)` instead of UTC `substr(x.ts, 1, 10)`, fixing timezone/day-rollover drift.
- **Prerequisite DAGs (`src/core/prereqs.ts`) vs. NEW `course/3` FIRe Mastery Engine (`web/src/pages/course/v3/fire-engine.ts`, commit `095d15d`, `v3.12.0`):**
  - Core deck prerequisites (`src/core/prereqs.ts`, `concept::`/`needs::` + boolean `implicitReviews`) received only refactoring/type cleanup since `v3.4.2`.
  - **Surprising new upstream addition:** Inside `course/3`, Etude implemented a pure-TypeScript **FIRe (Fractional Implicit Repetition)** mastery engine (`web/src/pages/course/v3/fire-engine.ts`, statically validated by `src/core/courses-v3-validate.ts`). Key design mechanics:
    - Enforces strictly downward **transitive prerequisite ancestor** edges (`fireEncompassings`) — upward, lateral, and self FIRe edges are statically rejected.
    - Mastering a downstream skill pushes weighted fractional repetition credit (`fireWeight`, default `0.35`, attenuated at bounded depth 2) down encompassed prerequisites.
    - Supports soft **FIRe knockdown** when a prerequisite needs surgical refresh, and prioritizes explicit-FSRS skills (those with 0 incoming FIRe edges) when ordering due reviews.
    - *Scope note:* Currently wired only into `course/3` skill graphs—not yet bridged into core deck `prereqs.ts`—but serves as a concrete upstream reference for advanced DAG scheduling.

---

## 4. Opt-In BYOK / Local AI & Hybrid Grading

### Native Direct API & Local Model Providers (`src/core/ai-providers.ts`, `src/core/ai.ts`, commit `8a025a9`, `v3.6.0`)
- **First-class Anthropic Messages API (`kind: "anthropic"`):** Added `AnthropicProvider` and `postAnthropic()` (`https://api.anthropic.com/v1/messages`, `anthropic-version: 2023-06-01`, `x-api-key`) with native `anthropicImageBlock()` supporting both base64 data URLs and remote URLs for vision grading.
- **6 built-in Direct API presets (`DIRECT_PROVIDERS` in `src/core/ai-providers.ts`):**
  - **Anthropic** (`ANTHROPIC_API_KEY`, `anthropic`), **OpenAI** (`OPENAI_API_KEY`, `openai-chat`), **Google Gemini** (`GEMINI_API_KEY`, OpenAI-compat `/v1beta/openai/chat/completions`), **Groq** (`GROQ_API_KEY`), **DeepSeek** (`DEEPSEEK_API_KEY`), and **xAI** (`XAI_API_KEY`) — all alongside OpenRouter, ChatGPT OAuth, and hosted `etude-cloud` (whose default model updated to `meta/muse-ember-1.1` in `793d7e9`).
- **Local OpenAI-compatible servers (`LOCAL_SERVER_PRESETS`, `ai.localUrl`, `GET /api/ai/local/detect`):**
  - Built-in probing for local servers (Ollama, LM Studio, llama.cpp / vLLM) and custom loopback URLs, auto-normalizing bare loopback inputs (`127.0.0.1:11434` → `http://127.0.0.1:11434/v1/chat/completions`).
  - `ai.localUrl` lets local models remain available even when cloud providers are configured elsewhere.
- **Resilient JSON grading for local models (`src/core/ai.ts`):**
  - If an OpenAI-compatible server rejects `response_format: { type: "json_object" }` with HTTP 400, `chat()` automatically retries without `response_format`.
  - Replaced the single greedy regex `/\{[\s\S]*\}/` in `parseJson()` with a 3-stage parser: direct JSON object → fenced ```` ```json ```` blocks → string-aware balanced-brace scan.

### Capability Toggles, Consent & SSRF-Safe Key Verification (`src/core/engine-ai-access.ts`, `src/core/engine-grading.ts`, `src/server/routes-settings.ts`, commit `1c8306f`)
- **Explicit capability flags (`AiSettings`):** Added device-local `assistantEnabled`, `gradingEnabled`, and `floatingAsk` booleans independent of saved credentials. `gradingReady()` checks `gradingEnabled !== false`, local credential/URL readiness (zero network calls), and `aiConsent`. Fresh-install Quick AI Connect (`1c8306f`) now enables `gradingEnabled` alongside assistant.
- **SSRF-safe dry-run key verification (`testAiCandidate()` in `src/core/engine-grading.ts`, `POST /api/ai/test`):**
  - Verifies candidate `{ provider, apiKey, model, baseUrl }` **before** writing `.env` or SQLite settings so invalid keys never corrupt state.
  - Enforces strict SSRF rules: rejects embedded URL credentials, allows only `https:` matching the provider's canonical host or anchored IPv4/IPv6 loopback (`^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$`, `localhost`, `*.localhost`, `::1`), uses `redirect: "manual"` on local probes (`GET /api/ai/local/detect`), rejects `\r\n\0` in keys, and redacts candidate keys (`redactSecret`) from error responses.
- **Consent hardening (`src/core/ai-providers.ts`, `src/core/ai.ts`):** Uses `Object.hasOwn(consent, id)` to block prototype keys, and keys custom `chatgpt.baseUrl` / `etude-cloud.server` overrides as `chatgpt:<host>` / `etude-cloud:<host>` so redirecting a provider to a third-party proxy requires fresh consent.
- **Multi-provider Speech / Dictation (`src/core/speech.ts`, `src/core/speech-providers.ts`, commit `b881e75`):** Added offline local `voxtype` CLI transcription alongside Groq, OpenAI, Gemini Direct API, and OpenRouter backends, enforcing `aiConsent` before sending audio remotely (`2132741`).

---

## 5. Portable JSON Packs, Anki Interop & Other SRS/Runtime Upgrades

### Portable JSON Packs (`pack/1` — `src/core/engine-packs.ts`, `src/cli/pack-check.ts`, `docs/packs.md`)
- **Self-contained media bundling (`mediaFiles`, commits `5478aa7`, `5aa142c`):**
  - `exportPack()` (with `includeMedia !== false`) now collects local images, audio, video, PDFs, and fonts referenced by exported items, deck descriptions, custom card types/templates, **and** custom deck skins (`skin`, `skinBundle.{card,square,banner}`) into an optional `mediaFiles` object mapping `"<sha256>.<ext>"` to base64 data.
  - Repeated media references share a single entry; Anki media paths (`/media/anki/<name>`) are rewritten to content-addressed hashes in the exported copy.
- **Strict validation & atomic rollback (`importPack()`):**
  - `checkPackEnvelope()` validates top-level wire shapes before opening a SQLite transaction.
  - `importPackMedia()` validates `<64-hex>.<ext>` filenames, base64 encoding, `MAX_MEDIA_BYTES`, and SHA-256 content hashes; tracks `addedMedia` so any failed import deletes only newly written files and leaves preexisting media untouched.
  - Runs inside `db.dryRunTx()` for dry runs (isolated rollback-only savepoint) and `db.savepoint()` for real imports.
- **`etude pack check` (`src/cli/pack-check.ts`):** Tightened static checks, including rejecting `mcq` items with `multiple: false` and >1 correct option and validating boolean types on `multiple` / `option.correct`.

### Anki `.apkg` / `.colpkg` Import Hardening (`src/core/anki/*`, commits `5aa142c`, `c128c8c`)
- **LaTeX cloze brace balancing & `[$$]` math (`src/core/anki/cloze.ts`):**
  - `walk()` now maintains a brace-depth stack per cloze level and honors escaped `\\`, `\{`, `\}` so LaTeX commands inside Anki clozes (`{{c1::\frac{1}{2}}}`) don't break parsing.
  - `ANKI_CARD_JS` now renders Anki's legacy `[$]...[$]` and `[$$]...[/$$]` delimiters in addition to `\(...\)` / `\[...\]`, and substitutes placeholder tokens around `span.cloze` inside math expressions before KaTeX rendering so cloze-inside-LaTeX displays cleanly.
- **Import safety & edge cases (`src/core/anki/package.ts`, `convert.ts`, `engine-packs.ts`):**
  - Guarded protobuf varint decoding against runaway shifts (`shift >= 70n`).
  - Staged overwritten Anki media files beside the import until the SQLite transaction commits, rolling back filesystem changes on failure.
  - Fixed dotted media filenames and sparse cloze face limits (`5aa142c`).

### Other SRS, Core Architecture, PWA & Self-Hosting Changes
- **Search query hardening (`src/core/query.ts`, commit `5aa142c`):** Added `quoteQueryValue()` with `\"` / `\\` escape handling, `MAX_PAREN_DEPTH = 64` recursion guard, and `cardText()` indexing Markdown image alt captions without leaking `/media/...` storage paths.
- **Core modularization & verification harness (`v3.9.1`, `v3.10.2`, `v3.12.0`):**
  - Split the 216 KB `src/core/engine.ts` monolith into a 63 KB facade + 20 focused domain modules (`src/core/engine-*.ts`) with automated architecture invariant checks (zero static runtime cycles, zero upward core dependencies).
  - Added `oxlint` (`@nkzw/oxlint-config` + custom rules), `knip` dead-code auditing, `fast-check` property-based tests (including FSRS invariants), Bombadil UI fuzzing (`test/fuzz/`), and mutation testing (`scripts/mutate.mjs`).
- **Offline PWA, realtime & performance (`v3.8.18`, `v3.9.2`, `v3.9.3`, `v3.10.4`):**
  - Cut serverless `/app` PWA startup from 160 → 10 initial chunks (deferring the 756 KB frame runtime); precached `kit/kit.js` for offline `code`/`free` cards; added Safari 16–18 OPFS `createSyncAccessHandle` fallback and `PRAGMA quick_check` backup validation before overwriting the browser DB.
  - Multiplexed live updates over a single `/api/ws` WebSocket per window (`src/server/ws.ts`, `src/server/realtime.ts`, commit `236339d`) to prevent HTTP/1.1 connection pool starvation, plus lightweight `/api/study/due-badge` and `/api/collection/activity` endpoints and `reviews_practice_ts` composite index (`src/core/db.ts`).
- **Self-hosting & multi-user stance (`src/server/app.ts`, `docs/self-hosting.md`, commit `434e6a1`):**
  - **Etude app server unchanged:** Still strictly single-user / single-collection with bearer token on `/api/*`, `Referrer-Policy: no-referrer`, strict native-origin CORS, and **unauthenticated `/frame/*` and `/media/*`**.
  - **Open-sourced sync server (`Zibhelina/etude-cloud-public`, AGPL-3.0):** Previously closed/unverifiable at `v3.4.2`, now published and documented in [`docs/self-hosting.md`](https://github.com/Zibhelina/etude/blob/bf8e3e0/docs/self-hosting.md) with Docker Compose (`compose.proxy.yaml` for Tailscale/Synology/Nginx or Caddy auto-HTTPS), `ETUDE_CLOUD_BILLING=off`, `ETUDE_CLOUD_MARKET=off`, and `ETUDE_CLOUD_MAILER=file` (local outbox 6-digit verification codes with zero SMTP requirement).

---

## 6. Out-of-Scope Upstream Additions (Boundary Reference)

Included briefly for boundary clarity against OpenStudy's post-v1 scope in `#372`:

| Out-of-Scope Area | Major Post-`v3.4.2` Additions in `Zibhelina/etude` |
| --- | --- |
| **Courses (`course/2` & `course/3`)** | `/courses` hub and 31 bundled university flagship courses (2,906 flashcards, Manim animations, interactive labs); `course/3` introduced the FIRe mastery engine noted in §3 (`v3.10.4`–`v3.12.1`). |
| **Games & 3D Living Worlds** | `/games` hub with 3 Three.js/GLSL 3D worlds (*Lumina Grove*, *Aether Drift*, *Sonora*) + 5 educational games + Daily Challenges (`v3.12.0`). |
| **Notebook & Databases** | Embedded Notion-style Databases (Table, Board, Gallery, List, Calendar, Timeline, Chart, Form, Feed views; Formula 2.0; sub-items; dependencies; automations; Notion `.zip` import), Lecture Capture audio blocks, Folder Explorer Quick Peek (`v3.8.20`, `v3.9.3`, `v3.9.7`). |
| **Calendar & Agenda** | Full Calendar redesign with RRULE recurrence, `.ics` export (`/api/agenda.ics`), Daily Planner blocks, and `calendar` CLI/MCP group (`v3.5.0`, `v3.9.3`, `v3.10.4`). |
| **Ask Etude / ACP / Etudex** | One-click local ACP auto-detection, Etudex Terminal (`@xterm/xterm` + Python PTY), Agents Cluster Graph (`/agents/graph`), `/btw` side chats, CodeMirror live-Markdown composer, offline 18-locale typing corrector, inline question cards, Notification Inbox (`v3.6.1`–`v3.11.1`). |
| **Deck Skins & Visual Chrome** | 52 px Studio Rail sidebar, Morning Desk Home, Pure Neutral themes, 129 animated/editorial deck skins across 10 collections, Winter Edition reveal modal (`v3.5.0`, `v3.8.13`–`v3.10.6`). |
| **Sandboxed Plugins, Market, Local Folders, Telemetry, i18n** | Declarative plugin UI styles/layouts + Safe Mode (`fd8523a`), Market sorting/ratings, local-folder CLI/MCP notes & canvases, Telemetry v2 + traffic classification, full 18-locale UI localization (`v3.5.0`–`v3.10.4`). |

---

## 7. Key Takeaways for OpenStudy Post-v1 Decision Tickets (`#375`–`#378`)

- **`#375` (Agent CLI, MCP & `/api/v1`):** Etude's `--core` / `--slim` / `--read-only` MCP discovery profiles, `structuredContent`, bounded multi-step batching, and explicit `AGENT_SETTINGS` vs. capability-lock guardrails (`agent-guard.ts`) are directly applicable patterns—even more important for OpenStudy's PAT-authenticated remote `/api/v1` architecture.
- **`#376` (Programmable Cards & Interactive Note Types):** No new built-in card types were added upstream since `v3.4.2`, validating that the 12 core types remained stable. Key security/UX lessons to adopt if OpenStudy builds programmable cards: pure-parser `std.parseNumber` (zero `Function()` in prelude), marking `cloze.text` `private: true`, HTTP-header `frameDocCsp()`, sticky question headers, and preview audio silencing.
- **`#377` (Advanced Scheduling):** Upstream's biggest post-`v3.4.2` SRS additions are **Easy Days**, **Load Balance**, **Leeches** (with Undo), **Today-only limits**, **non-destructive FSRS Backlog Spreading**, **`optimizeIgnoreBefore`**, and **`course/3`'s FIRe fractional credit propagation** (worth contrasting with simpler boolean `concept::`/`needs::` prerequisites).
- **`#378` (BYOK / Local AI & Portable Packs):** Direct API presets (including native Anthropic Messages API), local-server auto-detection with `response_format` fallback + balanced-brace JSON extraction, **SSRF-safe dry-run key verification** (`testAiCandidate()`), and **`pack/1` `mediaFiles`** (SHA-256 content-addressed base64 media with atomic rollback) directly address multi-user security and offline portability constraints.

---

## Sources

All claims were verified directly against primary sources in [`Zibhelina/etude`](https://github.com/Zibhelina/etude) across `v3.4.2` (`4bab62c`) .. `v3.12.1` (`63dc106`) / `main` (`bf8e3e0`):
- **Releases & Metadata:** GitHub Releases `v3.5.0`–`v3.12.1`, [`package.json`](https://github.com/Zibhelina/etude/blob/bf8e3e0/package.json), [`SECURITY.md`](https://github.com/Zibhelina/etude/blob/bf8e3e0/SECURITY.md).
- **CLI, MCP & Guardrails:** [`docs/cli.md`](https://github.com/Zibhelina/etude/blob/bf8e3e0/docs/cli.md), [`docs/mcp.md`](https://github.com/Zibhelina/etude/blob/bf8e3e0/docs/mcp.md), [`src/cli/commands/mcp.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/cli/commands/mcp.ts), [`mcp-protocol.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/cli/commands/mcp-protocol.ts), [`mcp-tools.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/cli/commands/mcp-tools.ts), [`src/core/agent-guard.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/agent-guard.ts), [`src/core/db.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/db.ts).
- **Programmable Cards & Runtime:** [`docs/types.md`](https://github.com/Zibhelina/etude/blob/bf8e3e0/docs/types.md), [`src/core/sandbox.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/sandbox.ts), [`src/server/frame.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/server/frame.ts), [`runtime/runtime.js`](https://github.com/Zibhelina/etude/blob/bf8e3e0/runtime/runtime.js), [`runtime/audio.js`](https://github.com/Zibhelina/etude/blob/bf8e3e0/runtime/audio.js), [`runtime/dock.js`](https://github.com/Zibhelina/etude/blob/bf8e3e0/runtime/dock.js), [`runtime/i18n.js`](https://github.com/Zibhelina/etude/blob/bf8e3e0/runtime/i18n.js), [`types/cloze/`](https://github.com/Zibhelina/etude/tree/bf8e3e0/types/cloze), [`types/code/grade.js`](https://github.com/Zibhelina/etude/blob/bf8e3e0/types/code/grade.js), [`types/numeric/grade.js`](https://github.com/Zibhelina/etude/blob/bf8e3e0/types/numeric/grade.js), [`types/occlusion/grade.js`](https://github.com/Zibhelina/etude/blob/bf8e3e0/types/occlusion/grade.js), [`types/order/grade.js`](https://github.com/Zibhelina/etude/blob/bf8e3e0/types/order/grade.js), [`types/typed/grade.js`](https://github.com/Zibhelina/etude/blob/bf8e3e0/types/typed/grade.js).
- **Scheduling & FIRe:** [`docs/schedulers.md`](https://github.com/Zibhelina/etude/blob/bf8e3e0/docs/schedulers.md), [`src/core/scheduler.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/scheduler.ts), [`src/core/schedulers.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/schedulers.ts), [`src/core/model.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/model.ts), [`src/core/optimize.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/optimize.ts), [`src/core/adaptive.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/adaptive.ts), [`src/core/prereqs.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/prereqs.ts), [`src/core/home.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/home.ts), [`src/core/engine-reviews.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/engine-reviews.ts), [`src/core/engine-queue.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/engine-queue.ts), [`src/core/review-replay.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/review-replay.ts), [`src/server/routes-study.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/server/routes-study.ts), [`web/src/pages/course/v3/fire-engine.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/web/src/pages/course/v3/fire-engine.ts), [`src/core/courses-v3-validate.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/courses-v3-validate.ts).
- **AI & Speech:** [`src/core/ai.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/ai.ts), [`src/core/ai-providers.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/ai-providers.ts), [`src/core/engine-ai-access.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/engine-ai-access.ts), [`src/core/engine-grading.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/engine-grading.ts), [`src/server/routes-settings.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/server/routes-settings.ts), [`src/core/speech.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/speech.ts), [`src/core/speech-providers.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/speech-providers.ts).
- **Packs, Anki, Search & Self-Hosting:** [`docs/packs.md`](https://github.com/Zibhelina/etude/blob/bf8e3e0/docs/packs.md), [`docs/self-hosting.md`](https://github.com/Zibhelina/etude/blob/bf8e3e0/docs/self-hosting.md), [`src/core/engine-packs.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/engine-packs.ts), [`src/cli/pack-check.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/cli/pack-check.ts), [`src/core/anki/cloze.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/anki/cloze.ts), [`src/core/anki/package.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/anki/package.ts), [`src/core/query.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/core/query.ts), [`src/server/app.ts`](https://github.com/Zibhelina/etude/blob/bf8e3e0/src/server/app.ts).
