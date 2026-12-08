# openstudy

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
