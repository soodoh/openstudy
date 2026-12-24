# OpenStudy

OpenStudy is self-hostable, multi-user spaced repetition. Run it on your own server and study your flashcards on any device, online or offline.

- **Self-hosted**: one container image, `ghcr.io/soodoh/openstudy`, with one data volume, behind your own HTTPS reverse proxy. Users sign in with local passwords or through your OIDC provider.
- **Offline study**: install it as a PWA and keep studying without a connection. Changes made offline sync when you reconnect, each applied exactly once.
- **FSRS-6 scheduling**: the open-source FSRS-6 algorithm schedules every review.
- **Anki interop**: import `.apkg` and `.colpkg` packages with their review history and media, and export back to Anki.

## Status: v0

OpenStudy is v0. Minor releases (`0.x.0`) may include breaking changes. Read the upgrade notes in the [changelog](apps/web/CHANGELOG.md) before you upgrade, and upgrade one release at a time. New [GitHub releases](https://github.com/soodoh/openstudy/releases) repeat their version's changelog entry; some older ones list only pull requests.

## Quickstart

This is the short path for a new Instance with local sign-in and the reference Caddy proxy. The [self-hosting runbook](docs/self-hosting.md) explains each step, along with OIDC, SMTP, other proxies, backups, restores, and upgrades.

You need a Linux host with Docker Engine and Docker Compose v2, a dedicated host name (for example `study.example.com`) whose DNS record points at the host, and ports 80 and 443 open to the internet.

1. **Create a deployment directory**, for example `/srv/openstudy`, and copy [`compose.yaml`](deploy/compose.yaml), [`compose.caddy.yaml`](deploy/compose.caddy.yaml), and [`Caddyfile`](deploy/Caddyfile) into it from the `deploy/` directory of the release you install. Run every command below from that directory.

2. **Configure the Instance and pin the image.** `docker buildx imagetools inspect ghcr.io/soodoh/openstudy:X.Y.Z` prints the `Digest:` of the release you install. Create `.env`, replacing the origin, version, digest, and email:

   ```sh
   COMPOSE_FILE=compose.yaml:compose.caddy.yaml
   OPENSTUDY_ORIGIN=https://study.example.com
   OPENSTUDY_AUTH_MODE=local
   OPENSTUDY_IMAGE=ghcr.io/soodoh/openstudy:X.Y.Z@sha256:<digest>
   OPENSTUDY_CADDY_GLOBAL_OPTIONS="email ops@example.com"
   ```

   `COMPOSE_FILE` includes `compose.caddy.yaml`, so Caddy runs in front of the app, obtains the TLS certificate for the origin, and strips client-supplied forwarding headers. To use another proxy instead, see [Reverse proxy and TLS](docs/self-hosting.md#reverse-proxy-and-tls).

3. **Generate the secrets**, readable only by the container's UID 1000:

   ```sh
   mkdir -p secrets
   openssl rand -base64 48 | tr -d '\n' > secrets/better_auth_secret
   openssl rand -base64 48 | tr -d '\n' > secrets/app_signing_key
   sudo chown 1000:1000 secrets/*
   sudo chmod 0400 secrets/*
   ```

   Keep an encrypted copy of `secrets/` off the host; see [Secrets](docs/self-hosting.md#secrets).

4. **Pull the image and start** the Instance and the proxy. Wait until `docker compose ps` shows `openstudy` as `(healthy)`:

   ```sh
   docker compose pull openstudy
   docker compose up -d
   docker compose ps
   ```

5. **Create the first Instance Admin.** The command prompts for the password:

   ```sh
   docker compose exec openstudy bun run admin create-local-admin --email you@example.com --name "Your Name"
   ```

   Then sign in at your origin and invite other Users from the Admin page.

Before you rely on the Instance, set up [cold backups](docs/self-hosting.md#cold-backup) and work through the [verification checklist](docs/self-hosting.md#verification-checklists).

## License

OpenStudy is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only).
