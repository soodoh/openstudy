---
"openstudy": patch
---

Recover from concurrent Collection changes (`409 STALE_BASE_REVISION`) on `/app/deck-presets`, `/app/note-types`, and `/app/settings` by refreshing Collection state (and Note Types state on `/app/note-types`), preserving unsaved form edits and error banners, surfacing Create/Delete Deck Preset errors inside their open dialogs, closing stale Orphaned Card confirmation modals before displaying the notice, and showing a plain-language retry message without revision numbers.
