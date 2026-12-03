# Decouple Attempts from Reviews and retain Review history permanently

OpenStudy separates study execution into three distinct concepts: mutable **Scheduling State** on a **Card**, learner **Attempts** (prompt seed, submitted answer, automated grading/diff output), and immutable append-only **Reviews** (rated or logged spaced-repetition transitions optionally linked to an **Attempt**, carrying a before/after snapshot for undo and analytics). **Reviews** are retained permanently even after their parent **Card** or **Note** is deleted or purged from **Trash**.

## Considered Options

- **Single fused `revlog` table (Anki-style)**: Simpler for pure self-rated flashcards, but mixes non-rating practice interactions, type-in diffs, retries, and future programmable graders into FSRS scheduling history.
- **Cascade-deleting Reviews with Cards/Notes**: Simplifies foreign-key cleanup, but retroactively shrinks lifetime heatmaps, study streaks, and retention statistics whenever a user deletes old notes.

## Consequences

- Preserves the post-v1 programmable `CardRuntime` seam (`prepare`/`grade` retries and unrated practice) without polluting FSRS scheduling logs.
- Lifetime statistics, calendar heatmaps, and true-retention calculations remain historically accurate across note deletions and **Trash** purges; **Review** references to deleted **Cards** must tolerate a detached/nullable target.
