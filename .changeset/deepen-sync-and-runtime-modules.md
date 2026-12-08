---
"openstudy": minor
---

Restructure offline sync, the domain command pipeline and the server runtime so that the Instance and the browser share each rule.

- Fix: when a Deck is moved to Trash on a device, Decks already in Trash under it keep their own Trash time, as on the Instance.
- Fix: changing a Deck's name, parent and Deck Preset together in the web app is now one atomic change, as in `/api/v1`.
- Fix: offline Note changes made after an offline Review Undo, Deck change or study settings change are no longer reported as conflicts.
- The Study Settings page now syncs right after saving, like other pages.
- Breaking: the undocumented `/api/collection/commands` endpoint has been removed. Ratings are scheduled on the Instance, and a client can no longer supply its own next Scheduling State. Use `/api/v1` for scripted access.
