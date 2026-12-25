---
"openstudy": patch
---

Let local-mode Users verify their email address from Settings when SMTP is configured, using rate-limited, expiring, single-use links built from `OPENSTUDY_ORIGIN`, so emailed password resets can be sent. `restore-prep` now invalidates outstanding email-verification links alongside password-reset links.
