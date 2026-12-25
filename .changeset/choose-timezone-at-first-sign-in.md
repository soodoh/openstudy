---
"openstudy": patch
---

New Users now choose their time zone, preselected from their browser, when they redeem an invitation or first sign in with OIDC or as the first local Instance Admin. Before, OIDC Users and the first Admin silently started on UTC, so their Due Cards, daily limits and streaks could roll over mid-evening. Nothing can be studied until a time zone is saved.

**Before upgrading, set `TZ`** in the container's `environment` to your IANA time zone, for example `America/New_York`. This upgrade moves existing Collections that are still on UTC to it, once. If `TZ` is unset, invalid or UTC, they stay on UTC. You can change your time zone in Settings at any time.
