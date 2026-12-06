# Stamp Study Days on Reviews and compute v1 analytics on read

Each **Review** persists an immutable calendar **Study Day** at review or import time (rather than dynamically re-bucketing UTC timestamps under the **User**'s current timezone and rollover hour), and v1 computes all statistics directly on read from current **Scheduling State** and retained **Reviews** with no materialized rollup tables. **Collection** review statistics scan all retained **Reviews** (including trashed, purged, and detached imported history), whereas **Deck** and search-scoped statistics join to active non-trashed **Cards** by live **Home Deck**. To keep the offline PWA replica lean, lifetime **Reviews** remain server-only; the offline statistics sync protocol will carry a compact today-and-streak baseline so offline browsers compute live **Card**-state metrics and today's progress locally while serving multi-day history online.

The offline study slice carries only the current Study Day’s per-Card queue usage, so daily limits can follow the active Home Deck even after local Trash. The separate offline statistics slice will add today’s progress and streak baseline; the replica will still exclude lifetime Review history.

## Consequences

- Historical streaks and heatmaps stay stable across travel, DST transitions, and later rollover-hour changes, and SQLite can group daily activity directly by indexed `studyDay` without loading rows into JS for IANA timezone conversion.
- Moving a **Card** moves its historical **Deck** statistics to its new **Home Deck**, while deleting or trashing a **Card** removes it from **Deck**/search analytics without shrinking lifetime **Collection** totals, heatmaps, or **True Retention**.
- Avoiding rollup tables prevents invalidation drift across multi-step undo, offline sync replays, deck moves, and `.apkg`/`.colpkg` imports; queries rely on minimal denormalized scalar columns on `reviews` (`studyDay`, `kind`, `rating`, `durationMs`, `cardStateBefore`, `scheduledDaysBefore`, `elapsedDays`) and partial SQLite indexes rather than parsing `stateBefore` JSON.

Decision details: [Define v1 statistics, heatmaps & retention analytics](https://github.com/soodoh/openstudy/issues/17).
