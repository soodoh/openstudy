# Split Study Day from UTC instants with orthogonal Scheduling State

A **Card**'s **Scheduling State** stores **intraday** learning/relearning due times as UTC instants (`dueAt`), **interday** review and day-learn due dates as calendar **Study Days** (`dueDay`, evaluated against the **User**'s IANA timezone and `dayRolloverHour`), and availability flags as orthogonal fields (`suspended`, `buriedUntilDay` + `buryKind`, and non-destructive `filteredDeckId` + `filteredOrder` + `filteredCramDueAt` keeping `deckId` permanently as the **Home Deck**). This preserves Anki's "all due cards unlock together at daily rollover" contract across DST and timezone changes while eliminating polymorphic column swaps and nightly unbury jobs.

## Considered Options

- **Single UTC `dueAt` timestamp for all cards**: Simpler schema, but leaks time-of-day into interday reviews (reviewing at 11 PM delays the next review until 11 PM instead of the next Study Day's rollover) and shifts schedules across DST or travel.
- **Mirror Anki's polymorphic `cards.queue` / `cards.due` / `odid` / `odue` columns**: Minimizes `.apkg` translation code, but couples native multi-user storage to Anki's single-collection `col.crt` epoch integer and risks orphaned home decks or corrupted due states when filtered decks crash or conflict during offline sync.

## Consequences

- Burials expire automatically on read (`currentStudyDay > buriedUntilDay`) with no background rollover cron.
- Cram (`reschedule = false`) repeat delays live in `filteredCramDueAt` without touching the card's real `dueAt`/`dueDay` or **Home Deck**, making Filtered Deck Empty/Rebuild lossless.
- `.apkg`/`.colpkg` import/export translates `dueDay` cleanly to and from Anki's `col.crt + dayOffset` at the interop boundary (ADR-0003).
