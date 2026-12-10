---
"openstudy": patch
---

Fix: editing a Note (including find and replace, and offline edits) now puts a reactivated Orphaned Card in the Card Template's Deck override when the Card's own Deck is gone, instead of skipping straight to the fallback Deck. Editing a Note Type already did this; it now follows the same rule, so when it picks a fallback Deck it ignores the Decks of trashed Cards.
