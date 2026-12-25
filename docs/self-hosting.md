# Self-hosting OpenStudy

This runbook covers running one OpenStudy Instance with Docker Compose: first start, secrets, the reverse proxy, probes and logs, cold backup and restore, and upgrades. Each step names the exact command or file to use. The reference files are [`deploy/compose.yaml`](../deploy/compose.yaml), [`deploy/compose.caddy.yaml`](../deploy/compose.caddy.yaml), and [`deploy/Caddyfile`](../deploy/Caddyfile). CI runs them in the container smoke test.

- [Supported setup](#supported-setup)
- [Deployment directory](#deployment-directory)
- [Secrets](#secrets)
- [First start](#first-start)
- [Data volume and bind mounts](#data-volume-and-bind-mounts)
- [Reverse proxy and TLS](#reverse-proxy-and-tls)
- [Probes and logs](#probes-and-logs)
- [Host-only admin CLI](#host-only-admin-cli)
- [Cold backup](#cold-backup)
- [Restore](#restore)
- [Upgrades](#upgrades)
- [Verification checklists](#verification-checklists)

## Supported setup

An Instance is one non-root container (UID/GID `1000:1000`) with one local data mount at `/data`. That mount holds the SQLite database, its sidecar files, and the private Media Asset files. The Instance serves one `https://` origin on a dedicated host name, behind a reverse proxy that terminates TLS.

You need:

- a Linux host with Docker Engine and Docker Compose v2 (the overlay file uses the `!reset` tag);
- a dedicated host name, for example `study.example.com`, whose DNS record points at the host;
- ports 80 and 443 (and 443/udp for HTTP/3) reachable from the internet, so Caddy can obtain a certificate.

These setups are not supported:

- **Subpath hosting.** Serve OpenStudy at `/` of its own host name, not at `https://example.com/openstudy`.
- **Changing the origin.** Moving to a new host name, or migrating installed browsers from one origin to another, is not supported. Keep the same `OPENSTUDY_ORIGIN` and OIDC client identity when you move hosts.
- **Network filesystems.** Do not put `/data` on NFS, SMB/CIFS, or a cloud-synced folder.
- **Split volumes.** Keep the database and media on the one `/data` mount. Do not mount `/data/media` separately.
- **Replicas.** Run one OpenStudy container per data volume. Do not share a volume between containers or hosts, and do not run a writable recovery copy at the same origin.
- **Running an older image on a migrated volume.** Roll back by [restoring the pre-upgrade backup](#rollback-by-restore).
- **Collection exports as backups.** An Anki export moves a Collection between apps; it does not restore an Instance.

## Deployment directory

Keep everything for one Instance in one directory, for example `/srv/openstudy`. Run every `docker compose` command in this runbook from that directory.

```text
/srv/openstudy/
  compose.yaml          from deploy/ of the release you install
  compose.caddy.yaml    from deploy/ of the release you install
  Caddyfile             from deploy/ of the release you install
  compose.local.yaml    optional: your own additions (OIDC, SMTP, limits, bind mount)
  .env                  non-secret settings
  secrets/              secret files, readable only by UID 1000
```

Copy `compose.yaml`, `compose.caddy.yaml`, and `Caddyfile` from the `deploy/` directory of the OpenStudy release you are installing. Then create `.env`:

```sh
# .env: Compose reads this file automatically. None of these values are secret.
COMPOSE_FILE=compose.yaml:compose.caddy.yaml
OPENSTUDY_ORIGIN=https://study.example.com
OPENSTUDY_AUTH_MODE=local
OPENSTUDY_IMAGE=ghcr.io/soodoh/openstudy:X.Y.Z@sha256:<digest>
OPENSTUDY_CADDY_GLOBAL_OPTIONS="email ops@example.com"
```

- `COMPOSE_FILE` makes plain `docker compose` use both the app and the Caddy files. If you add `compose.local.yaml`, append it: `COMPOSE_FILE=compose.yaml:compose.caddy.yaml:compose.local.yaml`.
- `OPENSTUDY_ORIGIN` is required. It must be the `https://` origin users open, with no path. The app and Caddy both read it.
- `OPENSTUDY_AUTH_MODE` is `local` (email and password, the default) or `oidc`. Once the Instance has Users, it refuses to start with a different auth mode, OIDC issuer, or OIDC client ID.
- `OPENSTUDY_IMAGE` defaults to `ghcr.io/soodoh/openstudy:latest`. Always pin a release version and its digest instead, so restores and upgrades start exactly the image you expect. `docker buildx imagetools inspect ghcr.io/soodoh/openstudy:X.Y.Z` prints the `Digest:` to pin.
- `OPENSTUDY_CADDY_GLOBAL_OPTIONS` is optional. An `email` lets the certificate authority send you expiry notices.

Other optional inputs are documented at the top of each reference file: `OPENSTUDY_HTTP_PORT` and `OPENSTUDY_SECRETS_DIR` in `compose.yaml`, and `OPENSTUDY_CADDY_IMAGE` and `OPENSTUDY_CADDYFILE` in `compose.caddy.yaml`.

Settings that go into the container itself (`TZ`, OIDC, SMTP, operator limits) need a `compose.local.yaml`, because `.env` values only fill in the Compose files. All settings are read at startup; after changing one, run `docker compose up -d` to recreate the container.

```yaml
# compose.local.yaml
services:
  openstudy:
    environment:
      # The server's time zone, read once by the upgrade that adds the time zone choice (see Upgrades)
      TZ: America/New_York
      # OIDC (with OPENSTUDY_AUTH_MODE=oidc in .env)
      OPENSTUDY_OIDC_ISSUER: https://id.example.com
      OPENSTUDY_OIDC_CLIENT_ID: openstudy
      OPENSTUDY_OIDC_CLIENT_SECRET_FILE: /run/secrets/oidc_client_secret
      # SMTP, for email verification and password-reset emails (optional)
      OPENSTUDY_SMTP_HOST: smtp.example.com
      OPENSTUDY_SMTP_PORT: "587"
      OPENSTUDY_SMTP_TLS_MODE: starttls
      OPENSTUDY_SMTP_FROM: openstudy@example.com
      OPENSTUDY_SMTP_USERNAME: openstudy
      OPENSTUDY_SMTP_PASSWORD_FILE: /run/secrets/smtp_password
    secrets:
      - oidc_client_secret
      - smtp_password

secrets:
  oidc_client_secret:
    file: ${OPENSTUDY_SECRETS_DIR:-./secrets}/oidc_client_secret
  smtp_password:
    file: ${OPENSTUDY_SECRETS_DIR:-./secrets}/smtp_password
```

Keep only the blocks you use. `OPENSTUDY_SMTP_TLS_MODE` is `starttls` (default), `smtps`, or `none`, and `OPENSTUDY_SMTP_PORT` defaults to `587`. When SMTP is configured in local mode, each User must verify their email address from **Settings** before emailed password resets work (creating an admin with `create-local-admin` or redeeming an invitation does not verify the address). If a User is locked out before verifying their address, reset their password with `bun run admin reset-local-password --user-id <exact-user-id>`. The operator limits are `OPENSTUDY_MAX_UPLOAD_BYTES` (web uploads, default 25 MiB), `OPENSTUDY_API_MAX_UPLOAD_BYTES` (API uploads, default 50 MiB), `OPENSTUDY_MAX_API_BODY_BYTES` (API JSON bodies, default 2 MiB), `OPENSTUDY_API_RATE_LIMIT_PER_MIN` (default 120), and `OPENSTUDY_API_UPLOAD_RATE_LIMIT_PER_MIN` (default 10).

Never put a secret in `.env`, `compose.local.yaml`, or any environment variable. OpenStudy refuses to start when it sees a raw secret variable such as `OPENSTUDY_BETTER_AUTH_SECRET`; every secret is a file named by a `*_FILE` variable.

## Secrets

| File in `secrets/`   | Needed for          | Variable                            | Rotating it                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------- | ------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `better_auth_secret` | always              | `OPENSTUDY_BETTER_AUTH_SECRET_FILE` | Signs browser session cookies. Every browser is signed out and must sign in again; in-progress OIDC sign-ins must start over. Passwords, personal access tokens (PATs), offline data, and Pending Changes are unaffected.                                                                                                                                                                                                                                                        |
| `app_signing_key`    | always              | `OPENSTUDY_APP_SIGNING_KEY_FILE`    | Signs media links, offline browser grants, `/api/v1` list cursors, and delete confirmation tokens. Open pages fetch new media links; API clients restart paginated listings and request new confirmation tokens. Each browser gets a new offline grant at its next sign-in and keeps its Pending Changes; until then the Instance cannot lock that browser's offline copy if you disable the User. Rotate it together with `better_auth_secret` so every browser signs in again. |
| `oidc_client_secret` | `oidc` mode         | `OPENSTUDY_OIDC_CLIENT_SECRET_FILE` | Rotate it at the IdP, replace the file, and recreate the container. Users are unaffected. Keep the same client ID and issuer.                                                                                                                                                                                                                                                                                                                                                    |
| `smtp_password`      | SMTP authentication | `OPENSTUDY_SMTP_PASSWORD_FILE`      | Replace the file and recreate the container. Users are unaffected.                                                                                                                                                                                                                                                                                                                                                                                                               |

### Generate

`better_auth_secret` and `app_signing_key` must be independent random values: at least 32 characters, one line, and different from each other. In the deployment directory:

```sh
mkdir -p secrets
openssl rand -base64 48 | tr -d '\n' > secrets/better_auth_secret
openssl rand -base64 48 | tr -d '\n' > secrets/app_signing_key
```

For the OIDC client secret and the SMTP password, paste the value the provider gave you and press Ctrl-D (a trailing newline is ignored):

```sh
cat > secrets/oidc_client_secret
cat > secrets/smtp_password
```

### Permissions

Compose mounts each file read-only at `/run/secrets/<name>` with its host owner and mode. Make each file owned by UID/GID 1000 and readable by nobody else:

```sh
sudo chown 1000:1000 secrets/*
sudo chmod 0400 secrets/*
```

A missing, unreadable, empty, multi-line, or too-short secret stops startup with an error naming the variable, never the value, for example `- OPENSTUDY_APP_SIGNING_KEY_FILE: Secret file could not be read by the runtime UID/GID.` On many hosts UID 1000 is also the first login account, which can then read the secrets. If that matters, run OpenStudy on a host where UID 1000 is not a person.

### Rotate

Write the new value next to the old file, fix its permissions, move it into place, and recreate the container so the new file is mounted:

```sh
openssl rand -base64 48 | tr -d '\n' > secrets/better_auth_secret.new
sudo chown 1000:1000 secrets/better_auth_secret.new && sudo chmod 0400 secrets/better_auth_secret.new
sudo mv secrets/better_auth_secret.new secrets/better_auth_secret
docker compose up -d --force-recreate openstudy
```

### Back up

The data backup does not contain the secrets, and the secrets must not travel with it. Keep an encrypted, access-controlled copy of the whole `secrets/` directory off the host, stored apart from the data backups, and update it after every rotation. For example:

```sh
sudo tar -C secrets -cf - . | gpg --symmetric --cipher-algo AES256 -o openstudy-secrets.tar.gpg
```

A restore uses the matching secret set. If `better_auth_secret` or `app_signing_key` is lost, generate new values; the effect is the same as rotating them. The OIDC client secret and SMTP password in the copy must still be valid at the provider when you restore.

## First start

Start the Instance and the proxy, then wait until `docker compose ps` shows the `openstudy` service as `(healthy)`:

```sh
docker compose up -d
docker compose ps
```

**Local mode.** Create the first Instance Admin. The command prompts for the password:

```sh
docker compose exec openstudy bun run admin create-local-admin --email you@example.com --name "Your Name"
```

Sign in at the origin. Invite other Users from the Admin page. If SMTP is configured, verify your email address from **Settings** and ask invited Users to do the same so emailed password resets work; a User who is locked out before verifying needs `bun run admin reset-local-password --user-id <exact-user-id>`.

**OIDC mode.** Register OpenStudy at your IdP as a confidential client with the redirect URI `https://study.example.com/api/auth/callback/oidc` (your origin + `/api/auth/callback/oidc`). Sign in once through the IdP, then find your User ID and promote it:

```sh
docker compose exec openstudy bun run admin list-users
docker compose exec openstudy bun run admin promote-oidc-admin --user-id <exact-user-id>
```

The IdP decides who can sign in, so admit only the people who should reach this Instance.

## Data volume and bind mounts

The reference deployment uses the named volume `openstudy-data` (Docker names it `openstudy_openstudy-data`). A new named volume takes the image's `/data` ownership, `1000:1000` with mode `0750`, so it needs no preparation.

To use a host directory instead, create it owned by `1000:1000` before the first start. The directory itself must be writable: SQLite creates `openstudy.db-wal` and `openstudy.db-shm` next to `openstudy.db`, and Media Assets are written under `media/`.

```sh
sudo install -d -o 1000 -g 1000 -m 0750 /srv/openstudy/data
```

```yaml
# compose.local.yaml
services:
  openstudy:
    volumes:
      - /srv/openstudy/data:/data
```

OpenStudy never changes ownership itself. If the directory is not writable by UID 1000, startup stops with `Local data directory "/data" is not writable by the OpenStudy runtime process (...). Pre-create and chown the bind mount or volume before startup.`

## Reverse proxy and TLS

`compose.caddy.yaml` adds Caddy as the only published service and removes the app's published port, so the app is reachable only from the proxy over the Compose network. The `Caddyfile`:

- obtains a certificate for the origin's host name and redirects its HTTP to HTTPS;
- refuses every other host name: no certificate on HTTPS, a closed connection on HTTP, and `421` when the `Host` header does not match the TLS server name;
- replaces the client's `X-Forwarded-For`, `-Proto`, and `-Host` and removes the other forwarding headers (`Forwarded`, `X-Real-IP`, `X-Forwarded-Port`, `-Server`, `-Prefix`, `-Scheme`, `-Ssl`).

Before the first start, point the origin's DNS record at the host and open ports 80 and 443. Keep the `caddy-data` volume (`openstudy_caddy-data`): it holds the certificate and the ACME account. Losing it means a new certificate, and certificate authorities rate-limit repeated issuance. The reference proxy sets no `Strict-Transport-Security` header; add one in the `Caddyfile` if you want it.

### Using another proxy

To use nginx, Traefik, or a proxy that is already on the host, leave `compose.caddy.yaml` out of `COMPOSE_FILE`. The app then listens on `127.0.0.1:${OPENSTUDY_HTTP_PORT:-3000}` on the host only. The proxy must:

- serve only the origin's host name, at `/`, and reject other host names;
- terminate TLS and redirect HTTP to HTTPS;
- overwrite `X-Forwarded-For` with the real client address (OpenStudy's sign-in rate limiting and session records read it) and drop any client-supplied `Forwarded` and other `X-Forwarded-*` headers;
- keep the app port private.

OpenStudy builds links, OIDC redirects, and origin checks only from `OPENSTUDY_ORIGIN`. It never trusts `Host` or forwarding headers for them. Never set `TEST` or `NODE_ENV=test` in production.

## Probes and logs

| Probe               | Answers                                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health/live`  | `200 {"status":"ok"}` once the server responds. It does not mean the Instance can take traffic.                                                                                                      |
| `GET /health/ready` | `200 {"status":"ok"}` only after configuration, secrets, data access, schema checks, and startup migrations have passed; otherwise `503 {"status":"unavailable"}`. The image's health check uses it. |

Both answer with `cache-control: no-store` and no details. Neither answers until startup succeeds, and a failed startup exits instead of serving probes, so allow for the startup window (the image's health check has a 30-second start period). IdP and SMTP outages do not affect readiness; sign-in fails closed while the IdP is unreachable.

```sh
docker compose ps                                     # STATUS shows (healthy) when ready
curl -fsS https://study.example.com/health/ready
docker compose logs --tail=100 openstudy
docker compose logs --tail=100 caddy
```

A successful start logs one line:

```text
[openstudy] Instance ready (origin=https://study.example.com, auth=local, auto_migrate=true, migrations_applied=0).
```

`migrations_applied` counts the migrations this start applied. A failed start logs `[openstudy] Startup aborted (fail-closed):` and the reason, then exits. With `restart: unless-stopped` the container then keeps restarting, and `docker compose ps` shows `Restarting`. Fix the reason and run `docker compose up -d`. Common reasons:

| Log message                                                                       | Fix                                                                                     |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `Invalid OpenStudy instance configuration:` followed by `- <VARIABLE>: <problem>` | Correct that setting or secret file.                                                    |
| `Local data directory "/data" is not writable ...`                                | Fix the bind mount's ownership ([bind mounts](#data-volume-and-bind-mounts)).           |
| `Database ... is newer than this OpenStudy build supports ...`                    | You started an older image on an upgraded volume; see [rollback](#rollback-by-restore). |
| `Instance is in a restore hold ...`                                               | Finish [restore reconciliation](#4-reconcile-access) and run `restore-prep --complete`. |

Logs never contain secret values or passwords.

## Host-only admin CLI

The admin CLI runs inside the container image and works directly on the data volume; it has no HTTP endpoint. Print its usage with:

```sh
docker compose run --rm --no-deps openstudy bun run admin --help
```

While the Instance is running, use `docker compose exec openstudy bun run admin <command>`. While it is stopped or in a restore hold, use `docker compose run --rm --no-deps openstudy bun run admin <command>`, which starts a one-off container on the same volume without the proxy or any published port. Run `restore-prep` only that way, on a stopped Instance before `docker compose up`, never with `exec`.

Commands that set a password prompt for it on a terminal. To pipe it instead, add `-T` and `--password-stdin`:

```sh
printf '%s\n' "$NEW_PASSWORD" | docker compose exec -T openstudy bun run admin reset-local-password --user-id <exact-user-id> --password-stdin
```

`--password-file <path>` also works, but the path must be absolute inside the container. The CLI refuses `--password` on the command line.

| Command                                                                    | Does                                                                                                      |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `bun run admin list-users`                                                 | Lists every User's ID, email, role, and status.                                                           |
| `bun run admin create-local-admin --email <email> [--name <name>]`         | Creates the first Instance Admin in local mode.                                                           |
| `bun run admin promote-oidc-admin --user-id <exact-user-id>`               | Makes an OIDC User an Instance Admin.                                                                     |
| `bun run admin recover-admin --user-id <exact-user-id> [--reset-password]` | Re-enables a User and makes them an Instance Admin; `--reset-password` (local mode) also sets a password. |
| `bun run admin reset-local-password --user-id <exact-user-id>`             | Sets a local password and ends that User's browser sessions.                                              |
| `bun run admin disable-user --user-id <exact-user-id>`                     | Disables a User, ends their sessions, and revokes their PATs. Refuses the last active Instance Admin.     |
| `bun run admin enable-user --user-id <exact-user-id>`                      | Enables a User. Their revoked sessions and PATs stay revoked.                                             |
| `bun run admin demote-admin --user-id <exact-user-id>`                     | Makes an Instance Admin a regular User. Refuses the last active Instance Admin.                           |
| `bun run admin restore-prep`                                               | Prepares a restored volume before it serves traffic; see [Restore](#restore).                             |

## Cold backup

A backup is a copy of the whole data volume taken while OpenStudy is stopped: `openstudy.db`, its `-wal` and `-shm` sidecars when present, and `media/`. Copying the database alone, or copying while the app runs, is not a usable backup. Schedule a maintenance window; users cannot sync during it.

```sh
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
docker compose stop
docker compose run --rm --no-deps -T --user 0 --entrypoint tar openstudy \
  --numeric-owner -cf - -C /data . > "openstudy-data-$STAMP.tar"
{ echo "snapshot=$STAMP"; grep '^OPENSTUDY_' .env; docker compose images; } > "openstudy-data-$STAMP.txt"
tar -cf "openstudy-config-$STAMP.tar" .env compose*.yaml Caddyfile
docker compose up -d
```

This stops the app and the proxy, streams the volume out through a one-off container (the same command works for a bind mount), and records the snapshot time and the exact pinned image (`OPENSTUDY_IMAGE` with its digest) next to the archive. It also saves the non-secret deployment and proxy settings. Check that the archive lists the database and media before you rely on it:

```sh
tar -tvf "openstudy-data-$STAMP.tar" | head
```

The data archive holds every User's Collection and password hashes. Store it access-controlled, off the host, and apart from the [encrypted secrets copy](#back-up). Optionally, back up the `caddy-data` volume as well, to avoid re-issuing the certificate after a restore:

```sh
docker compose run --rm --no-deps -T --entrypoint tar caddy -cf - -C /data . > "caddy-data-$STAMP.tar"
```

## Restore

A restore rewinds the Instance to the snapshot. Anything accepted after the snapshot is lost, including access changes such as disabled Users and changed passwords. OpenStudy therefore requires `restore-prep` before it admits traffic again ([ADR-0012](adr/0012-cold-restore-breaks-access-and-sync-history.md)).

### 1. Prepare the host

On the host you restore to, recreate the deployment directory from `openstudy-config-<STAMP>.tar`. Keep the same `OPENSTUDY_ORIGIN` and the same `OPENSTUDY_IMAGE` (version and digest) that the backup's `.txt` file records; restore with the original image, never a newer one. Restore `secrets/` from the encrypted copy and set its [permissions](#permissions):

```sh
mkdir -p secrets && gpg -d openstudy-secrets.tar.gpg | sudo tar -C secrets -xf -
sudo chown 1000:1000 secrets/* && sudo chmod 0400 secrets/*
```

Make sure nothing is running: `docker compose down`. If you restore over a broken Instance on the same host, first save the current volume with the [backup command](#cold-backup) and then remove it with `docker volume rm openstudy_openstudy-data`. Use a new, empty directory for a bind mount.

### 2. Restore into an empty volume

Check that the volume is empty (this prints nothing), then unpack the archive into it:

```sh
docker compose run --rm --no-deps -T --entrypoint ls openstudy -A /data
docker compose run --rm --no-deps -T --user 0 --entrypoint tar openstudy \
  --numeric-owner -xpf - -C /data < openstudy-data-<STAMP>.tar
```

Do not run `docker compose up` yet. If you backed up `caddy-data`, restore it too; otherwise Caddy obtains a new certificate when it starts:

```sh
docker compose run --rm --no-deps -T --entrypoint tar caddy -xf - -C /data < caddy-data-<STAMP>.tar
```

### 3. Run restore prep

Run restore prep with the Instance stopped, in a one-off container, before `docker compose up`. If it reaches a volume that a running Instance is serving, that Instance stops admitting traffic and refuses sign-in until it is restarted after the hold is lifted.

In local mode, decide now whose passwords to distrust. A User whose password changed after the snapshot would otherwise sign in with the old one. If you cannot tell, require resets for everyone:

```sh
docker compose run --rm --no-deps openstudy bun run admin restore-prep --require-password-reset-all
```

Or name specific Users (repeat the flag), or omit both flags:

```sh
docker compose run --rm --no-deps openstudy bun run admin restore-prep --require-password-reset <user-id> --require-password-reset <user-id>
```

Restore prep, in one transaction:

- starts a new Instance sync history, so browsers holding offline data reseed instead of trusting their old position;
- ends every restored browser session, revokes every PAT, revokes outstanding invitations, and invalidates password-reset and email-verification links;
- flags the chosen Users so they cannot sign in until their password is reset (local mode only);
- puts the Instance in a **restore hold**: until it is lifted, startup aborts and `/health/ready` answers `503`.

It prints what it did and the access state to reconcile:

```text
[openstudy:admin] Restore prep complete.
[openstudy:admin] Started a new Instance sync history; returning offline replicas must reseed.
[openstudy:admin] Ended 3 browser sessions; Users must sign in again.
[openstudy:admin] Revoked 2 personal access tokens; Users must create replacement tokens.
[openstudy:admin] Revoked 1 outstanding invitations; re-invite anyone who has not signed up.
[openstudy:admin] Invalidated 0 password-reset links.
[openstudy:admin] Invalidated 0 email-verification links.
[openstudy:admin] The Instance is now held out of traffic: startup and readiness fail until the hold is lifted.
[openstudy:admin] Reconcile access against the state just before the restore:
[openstudy:admin] Sign-in mode: local
[openstudy:admin] Instance Admins (1):
[openstudy:admin]   user_id=... email=admin@example.com status=active
[openstudy:admin] Disabled Users (0):
[openstudy:admin] Required password resets (4):
[openstudy:admin]   user_id=... email=...
[openstudy:admin] Fix differences with list-users, promote-oidc-admin, recover-admin, demote-admin, disable-user, enable-user, and reset-local-password, then run "restore-prep --complete" to lift the hold.
```

Running `restore-prep` again is safe: it starts another sync history, keeps the hold, and adds any new password-reset flags.

### 4. Reconcile access

Compare the report and `list-users` with what you know changed between the snapshot and the restore. Fix each difference with `docker compose run --rm --no-deps openstudy bun run admin ...`:

| Changed after the snapshot                    | Command                                                                                                                                                                                                                            |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A User was disabled                           | `bun run admin disable-user --user-id <exact-user-id>`                                                                                                                                                                             |
| A User was re-enabled                         | `bun run admin enable-user --user-id <exact-user-id>`                                                                                                                                                                              |
| A User became an Instance Admin               | `bun run admin promote-oidc-admin --user-id <exact-user-id>` (OIDC) or `bun run admin recover-admin --user-id <exact-user-id>` (local; it also re-enables the User, so run `disable-user` afterwards if they should stay disabled) |
| An Instance Admin was demoted                 | `bun run admin demote-admin --user-id <exact-user-id>`                                                                                                                                                                             |
| A password changed, or you are unsure (local) | `bun run admin restore-prep --require-password-reset <user-id>`                                                                                                                                                                    |
| A User or invitation was created              | Gone from the restored data: invite them again after reopening.                                                                                                                                                                    |
| IdP access changed (OIDC)                     | Check at the IdP that it admits only the people who should reach this Instance; a restore cannot undo IdP-side changes.                                                                                                            |

A flagged User signs in again after either an emailed reset link (needs SMTP and a verified email address) or an operator reset:

```sh
docker compose run --rm --no-deps openstudy bun run admin reset-local-password --user-id <exact-user-id>
```

If an Instance Admin is flagged, reset their password the same way, or with `bun run admin recover-admin --user-id <exact-user-id> --reset-password`, so someone can still administer the Instance.

### 5. Lift the hold

Do not lift the hold until reconciliation is complete:

```sh
docker compose run --rm --no-deps openstudy bun run admin restore-prep --complete
```

It prints `Restore hold lifted; the next startup admits traffic.`

### 6. Verify, then reopen

[Restrict traffic](#restricting-traffic-during-verification), run `docker compose up -d`, and work through the [post-restore checklist](#after-a-restore). Hold traffic on any failed check. Then tell your Users:

- sign in again, and create replacement PATs on the API Tokens page;
- browsers with offline data download a fresh copy when they reconnect. Their Pending Changes are kept: changes that can be safely replayed are sent, and the rest wait in Sync Hub with an explanation that the Instance was restored;
- work the Instance accepted after the snapshot may be lost.

## Upgrades

OpenStudy supports upgrading only from the immediately preceding published release. To cross several releases, upgrade through each one in order, verifying after each hop. Releases are on the project's GitHub releases page; images are `ghcr.io/soodoh/openstudy:X.Y.Z`. Each version's upgrade notes are its entry in the [changelog](../apps/web/CHANGELOG.md). New releases repeat that entry in their release notes, followed by a list of pull requests; older releases list only pull requests.

1. Read the target release's changelog entry.
2. Take a [cold backup](#cold-backup) and keep it until the upgrade is verified.
3. Pin the target in `.env`: `OPENSTUDY_IMAGE=ghcr.io/soodoh/openstudy:X.Y.Z@sha256:<digest>`. Replace `compose.yaml`, `compose.caddy.yaml`, and `Caddyfile` with the target release's copies if they changed.
4. [Restrict traffic](#restricting-traffic-during-verification), then pull and start:

   ```sh
   docker compose pull openstudy
   docker compose up -d
   docker compose logs -f openstudy
   ```

   Startup applies forward migrations before readiness; the `Instance ready` line reports how many it applied. If a migration fails, the container stops without admitting traffic.

5. Work through the [post-upgrade checklist](#after-an-upgrade), then reopen traffic.

What carries across an adjacent upgrade: browser sessions stay signed in, PATs keep working, and browsers continue syncing without a reseed. Upgrading from 0.1.0: media links signed by 0.1.0 are rejected after the upgrade because media links are now bound to the browser session; open pages fetch new ones.

**Set `TZ` before upgrading to the release that adds the time zone choice** (its release notes say so). Earlier releases put some Users on UTC without telling them. The first start of that release moves every Collection still on UTC to the container's `TZ` (an IANA name such as `America/New_York`, set in `compose.local.yaml` as [above](#deployment-directory)). Browsers and offline devices pick up the change at their next sync and keep their Pending Changes.

- If `TZ` is unset, invalid, or UTC, those Collections stay on UTC and startup continues as usual.
- The move happens only during that upgrade. Setting or changing `TZ` later does nothing, and a User who then picks UTC in Settings keeps it.
- `TZ` has no other effect. Each User's Study Day follows the time zone in their own Settings, which new Users choose when they redeem an invitation or first sign in.

**Manual migrations.** To migrate as a separate offline step, add `AUTO_MIGRATE: "false"` to `environment` in `compose.local.yaml`, stop the Instance, and run:

```sh
docker compose run --rm --no-deps openstudy bun run db:migrate
```

This reads `TZ` from the same `environment`, so set it before running the command.

Startup then checks the schema and refuses to start if it does not match the image. A manual migration never bypasses that check.

### Rollback by restore

Never start the previous image on a volume the new release has migrated. OpenStudy refuses with `Database schema_version (N) is newer than this OpenStudy build supports (M). Refusing to start; restore a pre-upgrade backup or run a newer OpenStudy image.` (or the same message about `PRAGMA user_version`).

To roll back, stop the Instance, set `OPENSTUDY_IMAGE` back to the previous pinned image, and [restore](#restore) the pre-upgrade backup into an empty volume. A rollback is a restore: run `restore-prep`, reconcile access, verify the [post-restore checklist](#after-a-restore), and expect work done on the new release to be lost. Rolling back to 0.1.0 is different; see below.

#### Rolling back to 0.1.0

0.1.0 has no `restore-prep`. Restore the pre-upgrade backup into an empty volume with `OPENSTUDY_IMAGE` set to the pinned 0.1.0 image (the version and digest the backup's `.txt` file records), skip steps 3 to 5 of [Restore](#restore), and start it with `docker compose up -d` while traffic is still [restricted](#restricting-traffic-during-verification). Without restore prep, nothing restored is invalidated and nothing is held out of traffic:

- Browser sessions, PATs, invitations, and password-reset links from the backup stay valid, including any that were revoked on the new release.
- Everything done on the new release is lost: study and edits, and access changes such as new Users, disabled Users, demoted Instance Admins, changed passwords, and new PATs.
- Sync history is not marked as restored, so a browser that synced with the new release can miss changes or have a change applied twice.

The clean rollback is one made before reopening traffic, while only you have used the new release: the backup then matches what Users last saw. If Users worked on the new release, before reopening traffic:

- [Rotate](#rotate) `better_auth_secret` and `app_signing_key` together, so every browser is signed out and must sign in again. Rotation does not revoke PATs.
- In local mode, reset the password of each User whose password changed on the new release: `docker compose run --rm --no-deps openstudy bun run admin reset-local-password --user-id <exact-user-id>`.
- Disable Users and demote Instance Admins again from the Admin page, and ask Users to delete, on the API Tokens page, any PAT they had revoked.
- Verify the [every restore and upgrade](#every-restore-and-upgrade) checklist. The [post-restore checklist](#after-a-restore) does not apply: 0.1.0 accepts old PATs and invitation and reset links.

## Verification checklists

### Restricting traffic during verification

Verify with only yourself able to reach the Instance. For example, allow only your own address on ports 80 and 443 in your cloud provider's firewall or security group. Host firewalls such as `ufw` do not filter ports that Docker publishes. A firewall that admits only you also blocks the certificate authority, so on a new host let Caddy obtain the certificate first, or restore `caddy-data`.

### Every restore and upgrade

- [ ] `.env` and `docker compose images` show the intended pinned image, and `/health/ready` answers `200`.
- [ ] The public `https://` origin loads, and `http://` redirects to it.
- [ ] Sign-in works in the configured mode (local password or OIDC), and an Instance Admin can open the Admin page.
- [ ] The expected Users exist, and a representative Collection shows its Decks, Notes, and Review history.
- [ ] Private media renders for the owning User. With `curl`, its media URL answers `403` without the `?...` query, and the full signed URL answers `403` after you sign out of the browser session it came from. Until then, anyone with the full signed URL can open it for up to 15 minutes, even without a session.
- [ ] With a controlled test User and Deck, the PWA saves a change while offline and syncs it exactly once on reconnect: the change appears once, and Sync Hub shows nothing pending.
- [ ] If SMTP is configured, a password-reset email arrives (checked separately from sign-in).

### After a restore

- [ ] Old credentials are rejected: a browser signed in before the restore is signed out, a PAT created before the restore gets `401` (`curl -i -H "Authorization: Bearer <old-token>" https://study.example.com/api/v1/decks`), and old invitation, email-verification, and reset links no longer work.
- [ ] Users flagged for a password reset cannot sign in until they reset it.
- [ ] A returning browser with offline data reseeds without losing its Pending Changes.

### After an upgrade

- [ ] Browsers signed in before the upgrade are still signed in, and existing PATs still work.
- [ ] Existing offline browsers keep syncing without a restore reset or a fresh download, and no change is applied twice.

If any check fails, keep traffic held and fix it, or [roll back](#rollback-by-restore).
