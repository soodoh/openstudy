---
"openstudy": patch
---

Recover gracefully when a Collection changes in another tab or device while using Deck Presets, Note Types, or Settings. Instead of failing repeatedly with a raw revision error until reload, each page refreshes its data, keeps unsaved form edits where appropriate, shows errors inside open Create/Delete Deck Preset dialogs, closes stale Orphaned Card confirmation dialogs before displaying the notice, and asks you to try again in plain language.
