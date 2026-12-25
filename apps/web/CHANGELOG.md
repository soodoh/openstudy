# openstudy

## 0.3.38

### Patch Changes

- 8199054: Allow clicking outside the **Custom Study**, **Filtered Deck Builder**, and **Delete Filtered Deck** dialogs to dismiss them (separated from the dialog panel and blocked while submitting), and prevent `Escape`, backdrop clicks, and **Cancel** from closing **Note Type Editor** create, delete, or **Orphaned Card** confirmation dialogs while a save is in flight.

## 0.3.37

### Patch Changes

- cfdcb33: Exclude dialog backdrops from keyboard `Tab` order across the Browser bulk-action dialogs (**Set Due Date**, **Reset / Forget**, **Move to Trash**, **Find & Replace**, and **Change Note Type**), keep busy-state `Escape`/backdrop guards active without tearing down focus traps, and reset the mobile Filter Sidebar viewport state on close so reopening it after a desktop resize traps focus immediately.

## 0.3.36

### Patch Changes

- cad46e1: Prevent an underlying modal's deferred initial-focus pass from stealing focus back when another modal or overlay (such as the Command Palette or a nested dialog) opens right after it in the same frame.

## 0.3.35

### Patch Changes

- 3a39510: Restore keyboard focus reliably when closing stacked dialogs (such as **Orphaned Card** confirmations inside the **Edit Note** drawer or **Trash** editor), keep `Tab` focus trapped when all modal buttons disable during saves, and prevent `Escape` from leaking behind busy dialogs or out of study card frames.
- b3f0427: Restore focus to the TipTap rich text field after confirming an Orphaned Card save (or when that save fails) triggered with `Ctrl+Enter` / `Cmd+Enter`, instead of dropping focus to the document body.

## 0.3.34

### Patch Changes

- 0046586: Recover gracefully when a Collection changes in another tab or device while using Deck Presets, Note Types, or Settings. Instead of failing repeatedly with a raw revision error until reload, each page refreshes its data, keeps unsaved form edits where appropriate, shows errors inside open Create/Delete Deck Preset dialogs, closes stale Orphaned Card confirmation dialogs before displaying the notice, and asks you to try again in plain language.

## 0.3.33

### Patch Changes

- 85c2542: Restore focus to the triggering control (such as **Save Note**) after confirming an Orphaned Card save when the Note Editor stays open, instead of dropping focus before disabled form controls re-enable.

## 0.3.32

### Patch Changes

- a5a9e22: Fix offline Reviews failing with a spurious sync conflict after an offline switch from a fixed time zone to Automatic converges with another device's manual time zone edit and another device later moves automatically.

## 0.3.31

### Patch Changes

- 6bfc3b4: Trap keyboard focus inside the Delete Filtered Deck, Create/Delete Deck Preset, and mobile Browser Filter Sidebar dialogs, support Escape dismissal (ignored while submitting or deleting), and restore focus to the triggering button when closed.

## 0.3.30

### Patch Changes

- 76b5081: Recover Custom Study, Decks, Deck Overview, Browser, and Trash actions from stale Collection revisions (`409 STALE_BASE_REVISION`) by refreshing revision/Note state and showing a plain-language notice so retries succeed without reloading.

## 0.3.29

### Patch Changes

- b108ddf: Fix the sign-in and invitation forms using GET when submitted before page scripts finish loading, preventing plaintext passwords from appearing in URL query strings.

## 0.3.28

### Patch Changes

- 35ad27c: Fix the reset-password forms dropping or ignoring email and password fields entered before page scripts finish loading.
- bde1189: Prevent an out-of-order Collection overview refresh response from overwriting a newer overview (for example, keeping unburied Cards visible when clicking Unbury while the caught-up study view's mount refresh is still in flight).

## 0.3.27

### Patch Changes

- 6de4577: Fix a race where pressing `Escape` immediately after opening a dialog (such as `Card Info` from inside the Card view) could be ignored and leave the dialog open.

## 0.3.26

### Patch Changes

- 8ad7b5d: Add an Automatic time zone option (default for new and upgraded Collections) that follows the User's device on app open, return, or study session end without moving the Study Day backwards, while keeping a fixed IANA time zone option in Settings (recommended for privacy-focused browsers that always report UTC).

## 0.3.25

### Patch Changes

- 2c57127: Fix Type-in card answer-input auto-focus in Chromium so the input reliably receives focus on card load, card advance, and front updates without logging `focus-without-user-activation` Permissions Policy console errors or stealing focus from open dialogs.

## 0.3.24

### Patch Changes

- 7dfdb60: Count buried and suspended pulled Cards in the Filtered Decks section on `/app`, keep **Empty** enabled and report the true pulled Card count in the Delete confirmation dialog when no eligible Cards remain, and disable **Study** while showing how many pulled Cards are eligible versus buried or suspended.

## 0.3.23

### Patch Changes

- 8112010: Trap keyboard focus and handle `Escape` in the Orphaned Card confirmation dialog shown when editing a Note. Focus now moves to **Keep editing** when the dialog opens, `Tab` and `Shift+Tab` cycle inside the dialog, `Escape` is ignored while saving (with `Tab` staying on the dialog), and cancelling returns focus to the triggering editor control even when the Note Editor is inside the Edit Note drawer or another modal.

## 0.3.22

### Patch Changes

- 53d2911: Show **Empty to Home Decks** on the caught-up Filtered Deck screen when buried or suspended Cards are still pulled into the Filtered Deck, so Users can return them to their Home Decks directly from study.

## 0.3.21

### Patch Changes

- 64a0920: Recover automatically on caught-up study actions and the Edit Note drawer during review when the Collection changes in another tab or device. Unbury, saving or resetting today-only daily limits, saving an Exam Deadline, rebuilding or emptying a Filtered Deck, and saving Note edits now refresh stale revisions and show a plain-language notice without revision numbers so the User can retry without reloading, keeping typed limit inputs and Note drafts intact while refusing to overwrite a Note that changed or was moved to Trash elsewhere.

## 0.3.20

### Patch Changes

- 54d2425: Fix the sign-in form dropping an email address or password entered before page scripts finish loading.

## 0.3.19

### Patch Changes

- 9f69612: Recover automatically on the study page when the Collection changes in another tab or device after a Card is loaded or revealed. Rating, Bury, Suspend, Set Due Date, Reset Card, and Undo now refresh the study session and show a plain-language notice without revision numbers so the User can retry without reloading, keeping the undo entry on a failed Undo and showing "This card is no longer due." when a Card was answered elsewhere.
- 88a5c80: Fix study polite live-region announcements and modal-close reading focus restoration. Hint reveals (`H`) and cancelled swipes now announce reliably after prior reveal, rating, Card action, or Undo announcements without shadowing or stale resurfacing, and closing global dialogs (`?` Shortcut Cheat Sheet, `Cmd/Ctrl+K` Command Palette, Add Note, or Custom Study) during study restores silent reading focus inside the Card without leaving a focus ring stranded on the iframe.

## 0.3.18

### Patch Changes

- c646bd8: New Users now choose their time zone, preselected from their browser, when they redeem an invitation or first sign in with OIDC or as the first local Instance Admin. Before, OIDC Users and the first Admin silently started on UTC, so their Due Cards, daily limits and streaks could roll over mid-evening. Nothing can be studied until a time zone is saved.

  **Before upgrading, set `TZ`** in the container's `environment` to your IANA time zone, for example `America/New_York`. This upgrade moves existing Collections that are still on UTC to it, once. If `TZ` is unset, invalid or UTC, they stay on UTC. You can change your time zone in Settings at any time.

## 0.3.17

### Patch Changes

- aa91ba5: Let local-mode Users verify their email address from Settings when SMTP is configured, using rate-limited, expiring, single-use links built from `OPENSTUDY_ORIGIN`, so emailed password resets can be sent. `restore-prep` now invalidates outstanding email-verification links alongside password-reset links.

## 0.3.16

### Patch Changes

- ef17343: Remove the development hydration test button, counter, and internal scheduling constants from the public home page at `/`, style the **Sign in** link as a primary button, and redirect signed-in Users straight to `/app`.
- ef17343: Defer initial `CardStage` reading-focus delegation until the sandboxed iframe finishes its `MessageChannel` handshake so keyboard shortcuts pressed while a Card loads are no longer dropped.

## 0.3.15

### Patch Changes

- 4bb3dda: Improve screen-reader navigation and announcements during study: move reading focus directly to the question or answer inside the card iframe without adding a spurious focus ring, keep a single polite live region mounted across study states with clearer Undo wording, and set per-route `"<Page> · OpenStudy"` page titles that update on client-side navigation.

## 0.3.14

### Patch Changes

- c765653: Study offline for longer: a device now holds up to 400 Pending Changes instead of 50. At the limit, OpenStudy names it and says to reconnect to clear the queue.

## 0.3.13

### Patch Changes

- 94129b8: Running Find & Replace in the Browser no longer forces your other signed-in browsers to download the whole Collection again, unless the change is very large. They now pull just the changed Notes and Cards. Offline edits to those Notes merge or ask you to resolve a conflict field by field, as they already do after you edit a Note.

## 0.3.12

### Patch Changes

- b36dcf7: Checking a typed answer or undoing a Review online no longer forces your other signed-in browsers to download the whole Collection again. They now pull just what changed. Offline changes made before either action are also less likely to need a refresh, and an offline Undo is no longer refused just because you checked a typed answer or undid a different Card's Review online in the meantime.

## 0.3.11

### Patch Changes

- 10fd3e9: Prevent the compact `AudioPlayerDock` seek slider from overflowing and overlapping the playback clock and `Audio` badge inside narrow Note Editor Card previews.

## 0.3.10

### Patch Changes

- cecaab8: Changing a Card's scheduling (editing it, setting a due date, resetting it, or suspending and burying in bulk) no longer forces other signed-in browsers to download the whole Collection again. They now pull just the changed Cards, and offline changes made before the edit can be replayed instead of needing a refresh.

## 0.3.9

### Patch Changes

- b60cf3a: Rating a Card in a study tab now checks that the Card is still due in the Deck you are studying, the same rule offline ratings already use. A tab that is out of date (for example after you answered the Card in another tab) shows "This card is no longer due." and loads the next Card instead of recording a Review for a Card that was not due.

## 0.3.8

### Patch Changes

- 15c6f36: Fix studying offline when a Pending Change saved by a newer version of OpenStudy is queued. Study now says a newer version's change is blocking it, and Sync Hub can discard that change while offline.

## 0.3.7

### Patch Changes

- 10b0413: Fix: editing a Note (including find and replace, and offline edits) now puts a reactivated Orphaned Card in the Card Template's Deck override when the Card's own Deck is gone, instead of skipping straight to the fallback Deck. Editing a Note Type already did this; it now follows the same rule, so when it picks a fallback Deck it ignores the Decks of trashed Cards. Known edge: an offline edit queued by a tab running a pre-upgrade bundle can hit `OFFLINE_NOTE_CONFLICT` in Sync Hub when it restores an Orphaned Card whose own Deck is trashed and whose template has an active Deck override that differs from the Deck the old bundle picked. Nothing is lost; the edit appears as a conflict.

## 0.3.6

### Patch Changes

- ac1ffbf: Fix the Add Note composer sometimes flashing a duplicate warning for the Note you just added when you submit right after typing.

## 0.3.5

### Patch Changes

- 75d7432: Moving several Notes to Trash now leaves a Note already in Trash, and its Cards, untouched and sends no replica change for it, matching moving that Note on its own.

## 0.3.4

### Patch Changes

- 5852fce: Offline sync now runs through one replica lifecycle and sync loop that unit tests drive against an in-memory replica, covering lost acknowledgements, a reseed mid-pass, a grant change mid-upload and late responses after opt-out. No behavior change.

## 0.3.3

### Patch Changes

- 762f1d0: Fix: moving a Note that is already in Trash to Trash again no longer restarts its Trash retention window, so it is purged on its original schedule.

## 0.3.2

### Patch Changes

- 05b9218: Fix: study settings changes made offline are now replayed after the app reseeds from the Instance or the Instance is restored from a backup, instead of being held in Sync Hub.

## 0.3.1

### Patch Changes

- 70008e2: The study screen's Bury, Suspend, Set Due Date, Reset and Delete to Trash, and their Undo, are now planned on the Instance inside the write transaction.
  - Undoing Bury or Suspend lifts only the burial or suspension and keeps any later change to the Card. Siblings that were already buried or suspended are left as they were. Suspending a buried Sibling still ends its burial, and Undo does not bury it again.
  - Bury, Suspend and their Undo no longer make offline browsers download the whole Collection again.

## 0.3.0

### Minor Changes

- 2b78bde: Restructure offline sync, the domain command pipeline and the server runtime so that the Instance and the browser share each rule.
  - Fix: when a Deck is moved to Trash on a device, Decks already in Trash under it keep their own Trash time, as on the Instance.
  - Fix: changing a Deck's name, parent and Deck Preset together in the web app is now one atomic change, as in `/api/v1`.
  - Fix: offline Note changes made after an offline Review Undo, Deck change or study settings change are no longer reported as conflicts.
  - The Study Settings page now syncs right after saving, like other pages.
  - Breaking: the undocumented `/api/collection/commands` endpoint has been removed. Ratings are scheduled on the Instance, and a client can no longer supply its own next Scheduling State. Use `/api/v1` for scripted access.

## 0.2.0

### Minor Changes

- e15f6f1: Self-hosting operations and hardening (M9). The operator runbook is `docs/self-hosting.md`: secrets, the reference deployment, reverse proxy and TLS, cold backup, restore, upgrades, and verification checklists.

  **Upgrade notes (from 0.1.0)**
  - Upgrade only from the immediately preceding release (0.1.0). Cross several releases one adjacent hop at a time, verifying after each.
  - Take a cold backup first. Startup applies two forward migrations: `0020_restore_hold` and `0021_password_reset_required`. They are one-way: never start the 0.1.0 image on a migrated volume (it refuses to start). Roll back by restoring the pre-upgrade backup into an empty volume and starting the pinned 0.1.0 image. Work done after the upgrade is lost. 0.1.0 has no `restore-prep`, so sessions, PATs, invitations, and reset links from the backup stay valid; if Users worked on the new release, rotate `better_auth_secret` and `app_signing_key` before reopening traffic (see "Rolling back to 0.1.0" in the runbook).
  - Browser sessions and personal access tokens carry over, and browsers keep syncing without a reseed.
  - Media links signed by 0.1.0 are rejected after the upgrade, because media links are now bound to the browser session. Open pages fetch new ones.
  - Links, OIDC redirects, and Origin checks now use only `OPENSTUDY_ORIGIN` and never trust `Host` or forwarding headers. Better Auth's Origin and callback URL checks stay on even if `TEST` or `NODE_ENV=test` is set. A wrong `OPENSTUDY_ORIGIN` now makes sign-in fail rather than falling back to proxy headers, so confirm it matches the `https://` origin users open.

  **New**
  - `restore-prep` admin command for cold restores. Run it on a restored volume before reopening traffic. It starts a new sync history so returning browsers reseed, ends restored sessions, and revokes PATs, outstanding invitations, and password-reset links. It holds the Instance out of traffic (startup aborts, `/health/ready` answers 503) until `restore-prep --complete`. In local mode, `--require-password-reset <user-id>` or `--require-password-reset-all` makes Users reset their password before signing in again.
  - After a restore, browsers keep their Pending Changes: changes that can be safely replayed are sent, and the rest wait in Sync Hub with an explanation.
  - `disable-user`, `enable-user`, and `demote-admin` admin commands.
  - Reference deployment files in `deploy/`: `compose.yaml` (named volume, secret files) plus `compose.caddy.yaml` and `Caddyfile` for a Caddy reverse proxy that terminates TLS and strips client forwarding headers.
  - Installable web app manifest and icons.

  **Changed**
  - Buttons and controls meet 44px touch targets, and pages no longer overflow on phone screens. All routes pass automated WCAG 2.1 AA audits.
  - Card templates can no longer navigate their frame, open links without a user click, or load anything other than Media Assets.

## 0.1.0

### Minor Changes

- fbd0bc9: Publish the 0.1.0 baseline release: the first stable v0 release of the self-hostable OpenStudy server, published as a multi-arch container image to GHCR. OpenStudy stays on v0 until a separate 1.0 decision, so later v0 minor releases may contain breaking changes; read each release's notes before upgrading.
