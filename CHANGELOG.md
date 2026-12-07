# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Desktop app (Electron):** a standalone copy of CronDNS for your PC that runs in the system tray and keeps the Dynamic DNS schedules running when the hosted site is down. It uses its own data folder, listens on 127.0.0.1 only, shows a first-run setup token, restarts a crashed server and can start with Windows. Jobs move over with CSV export/import. `npm run desktop`, `desktop:smoke`, `desktop:dist` (Windows installer). New `BIND_HOST` setting. See [docs/DESKTOP.md](docs/DESKTOP.md).
- **Run all:** one button runs every enabled job and reports which ones failed.
- **Jobs table:** click a header to sort (ascending, descending, back to your order); drag rows by the ⋮⋮ handle (or use ↑/↓) to arrange them, saved on the server; a **Columns** menu hides/shows columns and also offers sorting on phones; page sizes 10, 20, 30, 50 and 100.
- **Preferences saved to your account:** theme, page sizes, hidden columns, sorting, metrics graph and Activity live tail are stored on the server, so they survive refreshes, redeploys and other browsers.
- **Export selection:** tick which jobs to export.
- **Import choice for existing jobs:** skip them (default) or replace them, and untick any row to leave it out.
- **Persistence check:** the log says at start whether an existing database is used (admin and 2FA already set up) or a new empty one was created, and the dashboard warns in red when `/data` is not a mounted folder.
- **Live updates without WebSockets:** when the WebSocket can't connect, the dashboard polls every 5 s (metrics, IP, jobs) and the status dot turns amber with an explanation. New `ALLOWED_ORIGINS` setting, and `X-Forwarded-Host` is accepted with `TRUST_PROXY`, for reverse proxies that rewrite the Host header.

### Fixed
- **Metrics layout in Docker:** the Container column's tiles, chart and label spilled over the Host column. The host disk list no longer shows Docker's file mounts (`/etc/hosts`, `/etc/hostname`, `/etc/resolv.conf`), `efivars` or other pseudo filesystems, and mounts of the same disk appear once.
- **"Waiting for metrics…" and a red status dot behind a reverse proxy:** the WebSocket was refused when the proxy changed the Host header; it now falls back to polling and logs the reason.
- **Domains with saved Dynamic DNS passwords:** Settings → Domains stores each domain's Dynamic DNS password once (encrypted). Add entry now picks the domain from a dropdown, with **+ Add domain…** to add a new one and its password inline; jobs use the domain's password unless given their own.
- **Namecheap failures are visible and retryable:** when "Also create this subdomain at Namecheap" fails, a dialog shows the reason with Retry and Open settings, the job row keeps a **Namecheap failed** badge, the failure is logged in Activity, and a new cloud button on each row retries it.
- **Clearer Namecheap errors:** IP-whitelist, API-key and username errors now say what to fix.

### Changed
- **One job per host:** Add entry warns as soon as the subdomain already has a job on that domain and won't save it; the API also refuses a duplicate with 409 `DUPLICATE`.
- **Default schedule:** new jobs default to every 30 minutes (`*/30 * * * *`), with a new **Every 30m** preset. Existing jobs keep their schedule.
- **Settings:** the separate "API user" and "Username" fields are now one **Namecheap username** field, with step-by-step help and a note that your Namecheap password is not needed.
- **Metrics:** each panel's graph now follows the tile or meter you click (CPU, memory, swap, load, network, each disk, container PIDs). CPU is shown by default.
- **Jobs CSV import/export:** export every job (DDNS passwords and shell commands only with a 2FA code) and import a CSV with a dry-run preview of new, updated, unchanged and invalid rows. Rows match by domain + subdomain; blank secrets keep the stored ones.
- **Pagination:** the jobs table and the Activity log have a pager with first/previous/numbered/next/last buttons and a rows-per-page choice that is remembered in the browser.
- **Step-up 2FA:** deleting a job (with or without removing it from Namecheap), applying a Namecheap DNS change and restoring a backup each ask for a fresh 2FA code.
- **Encryption key check:** the server refuses to start, with a clear message, when `ENCRYPTION_KEY` does not match the one the database was encrypted with.
- **Log retention:** `LOG_RETENTION` takes days, weeks, months or years (`30d`, `12w`, `6m`, `1y`, `0` = forever), and `LOG_MAX_EVENTS` caps the number of events kept. Pruning now runs hourly.

### Changed
- **Data folder renamed:** the host folder is now `./crondns-data` instead of `./data`, so it can't clash with another project's `data` folder, and it can be changed with `HOST_DATA_DIR` in `.env`. Inside the container it is still `/data`. Existing installs: stop the container and run `mv data crondns-data`, or set `HOST_DATA_DIR=./data`.
- **Unwritable data folder:** instead of an `EACCES` stack trace, startup now says the data folder is not writable and prints the `chown` fix.
- **Port 3015:** CronDNS now uses port 3015 by default, both inside the container and on the host. The published port has its own setting, `HOST_PORT` in `.env`, so a `PORT` exported by a shell or deploy tool can no longer override it.
- `LOG_RETENTION_DAYS` is replaced by `LOG_RETENTION`; the old name still works when the new one is unset.

## [1.0.0] - 2026-11-27

Initial release.

### Added

- **Auth:** first-run deploy token (printed in container logs, or fixed via `SETUP_TOKEN`), admin setup wizard with mandatory TOTP 2FA enrolment and 10 single-use recovery codes, two-step login (password then TOTP or recovery code), rate limiting with 15-minute lockout after 5 failures, idle session timeout, CSRF tokens on all mutations, `scripts/reset-admin.js`.
- **Jobs:** scheduled Namecheap Dynamic DNS updates per subdomain with cron expressions, human-readable schedule hints, next-run countdown, enable toggle, Run now, edit and delete.
- **Structured mode** (default) that builds the DDNS request itself and checks Namecheap's XML reply; opt-in **raw shell mode** (`ALLOW_SHELL_COMMANDS`) with `{{IP}}` placeholder, timeout and capped output.
- **Live public IP** polling from several providers; an IP change triggers every enabled job immediately.
- **Namecheap API** subdomain create and delete through getHosts, merge, diff preview, JSON backup and setHosts; backup listing and one-click restore; sandbox support.
- **Health checks** per subdomain (DNS resolve plus HTTP) shown as green, amber or red dots.
- **Activity screen** with filters, paging, live tail and CSV/JSON export; retention via `LOG_RETENTION_DAYS`.
- **Metrics panel** with container (cgroup v2) and host (`/host/proc`, `/host/sys`) CPU, memory, disk and network, pushed over WebSocket into live charts.
- **Themes:** dark and light modes, accent presets and a custom colour, saved per browser.
- **Security:** secrets encrypted at rest with AES-256-GCM, scrypt password hashing, Helmet with a `'self'`-only CSP and no CDN assets.
- **Docker:** multi-stage `node:lts-alpine` image, non-root user, tini, healthcheck on `/healthz`; Compose file with read-only root filesystem, `cap_drop: ALL`, `no-new-privileges`, persistent `./data` volume and read-only host mounts.
- **Deploy extras:** nginx and Caddy reverse proxy examples with TLS and WebSocket support.
- **Docs:** README, User Guide, Developer Guide, Guideline (design reasoning), API contract, FEATURES checklist.

### Fixed

- Namecheap apply and backup restore on the same domain are serialised with a per-domain lock, so one can no longer overwrite the other.
- Restoring a backup validates every host entry (name, type, address present; known record type) before calling setHosts.
- Adding an A record that already exists with the same address is now a no-op (`added: []`), so the "already exists" path is shown instead of a pointless setHosts.
- Host metrics read network stats from `/host/proc/1/net/dev` (the host's network namespace) instead of the container's own, with a fallback.
- Subdomain validation now accepts underscore labels (e.g. `_dmarc`) on the server, matching the client.
- Job `domain` must be the registered domain (e.g. `example.com`, not `sub.example.com`); otherwise 400.

### Security

- Login returns the same 401 `Invalid credentials` for unknown users, wrong passwords and locked accounts (lockout is still enforced and logged as `auth.fail` with reason `locked`), so usernames cannot be enumerated.
- CSP `connect-src` tightened to `'self'` only.
- Docs: set `ENCRYPTION_KEY`/`SESSION_SECRET` via env so `/data` alone does not expose secrets; shell mode can read `/data` and host `/proc`; create and chown `./data` before first start; nginx example uses `$http_host` for WebSockets on non-443 ports.

[Unreleased]: https://github.com/ohmcodes/Node.CronDNS/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/ohmcodes/Node.CronDNS/releases/tag/v1.0.0
