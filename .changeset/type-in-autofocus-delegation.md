---
"openstudy": patch
---

Fix Type-in card answer-input auto-focus in Chromium by delegating iframe focus from the host `CardStage` before focusing `input#typeans`, eliminating `focus-without-user-activation` Permissions Policy console errors and preventing open dialogs from losing focus on front updates.
