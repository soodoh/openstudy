# Unify Orphaned Cards and soft-deleted entities in Trash with scheduled retention

When a **Note** edit removes a generating **Card Template**, cloze ordinal, or Image Occlusion group, OpenStudy warns the user on save and—upon confirmation—moves affected **Orphaned Cards** into a per-**Collection** **Trash** rather than auto-deleting them or leaving broken blank cards in study queues. **Trash** serves as the single soft-delete holding area for deleted **Notes**, **Cards**, **Decks**, and **Orphaned Cards**, governed by configurable server-run scheduled cleanup jobs: purging trashed items older than a configurable retention window (default 30 days) and deleting unreferenced **Media Assets** daily at midnight.

## Considered Options

- **Anki-style manual "Empty Cards" tool + hard delete**: Keeps blank cards active in the review queue until manually cleaned up and offers no recovery window for accidental deletions.
- **Immediate auto-delete on Note edit**: Eliminates blank cards immediately, but a single typo in a cloze tag destroys years of FSRS **Scheduling State**.

## Consequences

- Restoring a removed cloze ordinal, template condition, or occlusion group before permanent purge seamlessly reactivates the **Orphaned Card** with its FSRS **Scheduling State** intact.
- A reactivated **Orphaned Card** keeps its **Home Deck** while that **Deck** is active; otherwise it gets the **Home Deck** a new **Card** from the same **Card Template** would get.
- **Media Assets** referenced by items in **Trash** remain pinned until those items are permanently purged (and newly uploaded unreferenced files respect a short grace window) so 30-day restore never resurrects broken images or audio.
- Deleting a **Deck** moves its subtree and contained **Cards** to **Trash**, but keeps a **Note** active whenever sibling **Cards** survive in another **Deck**; deleting a **Note Type** is blocked while any active or trashed **Note** references it.
