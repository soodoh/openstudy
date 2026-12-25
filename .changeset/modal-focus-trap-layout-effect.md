---
"openstudy": patch
---

Register modal focus traps and `NoteEditorOrphanDialog` focus capture before paint via an SSR-safe layout effect so pressing `Escape` immediately after opening a dialog (such as `Card Info` from inside the Card iframe) reliably dismisses it.
