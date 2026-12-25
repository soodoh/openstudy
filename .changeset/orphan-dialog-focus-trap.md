---
"openstudy": patch
---

Trap keyboard focus and handle `Escape` in the Orphaned Card confirmation dialog shown when editing a Note. Focus now moves to **Keep editing** when the dialog opens, `Tab` and `Shift+Tab` cycle inside the dialog, `Escape` is ignored while saving (with `Tab` staying on the dialog), and cancelling returns focus to the triggering editor control even when the Note Editor is inside the Edit Note drawer or another modal.
