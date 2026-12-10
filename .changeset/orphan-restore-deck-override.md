---
"openstudy": patch
---

Fix: editing a Note (including find and replace, and offline edits) now puts a reactivated Orphaned Card in the Card Template's Deck override when the Card's own Deck is gone, instead of skipping straight to the fallback Deck. Editing a Note Type already did this; it now follows the same rule, so when it picks a fallback Deck it ignores the Decks of trashed Cards. Known edge: an offline edit queued by a tab running a pre-upgrade bundle can hit `OFFLINE_NOTE_CONFLICT` in Sync Hub when it restores an Orphaned Card whose own Deck is trashed and whose template has an active Deck override that differs from the Deck the old bundle picked. Nothing is lost; the edit appears as a conflict.
