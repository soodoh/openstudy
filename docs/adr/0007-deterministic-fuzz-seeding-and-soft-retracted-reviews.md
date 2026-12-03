# Deterministic `(cardId, reps)` FSRS fuzz seeding and soft-retracted Reviews

`@openstudy/scheduler` wraps `ts-fsrs` as a pure, runtime-agnostic module and overrides its fuzz RNG (`StrategyMode.SEED`) with a deterministic seed derived strictly from `(cardId, reps)`—excluding timestamps and floating-point math—so rating button previews, committed server reviews, offline PWA scheduling, and sync replays produce identical due dates across JS engines for identical scheduler inputs. Undoing a **Review** restores the card's `stateBefore` snapshot (plus buried siblings and any newly added `leech` tag) and marks the **Review** row with a soft-retraction `undoneAt` timestamp rather than hard-deleting it.

## Considered Options

- **Default non-deterministic fuzz RNG**: Simpler setup, but causes rating button interval previews to disagree with committed due dates and makes offline PWA reviews diverge from server replay.
- **Hard-deleting undone Reviews**: Slightly simpler stats queries, but creates resurrection bugs during offline PWA sync when one device uploads a review before another device's undo propagates.

## Consequences

- Rating previews need not persist speculative intervals. On sync, an accepted offline Review may receive a different final due date if aggregate Easy Days load changed; incompatible changes to the Card's state or effective rules are conflicts, not silent replays. See [Replicate the Collection locally and sync domain commands](0009-local-collection-replica-and-command-sync.md).
- All statistics, True Retention, and future FSRS optimizer queries must filter `undoneAt IS NULL` (alongside excluding `cram`, `manual`, and `rescheduled` review kinds where appropriate), extending ADR-0004's append-only **Review** log cleanly for multi-device sync.
