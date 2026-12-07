# CronDNS

**A private, self-hosted dashboard that keeps your Namecheap Dynamic DNS records pointed at your home IP and creates or deletes subdomains for you.** No more logging in to Namecheap and hand-editing crontab lines.

![CronDNS dashboard](docs/screenshots/09-dashboard-job.jpg)

More screenshots (setup wizard, 2FA, metrics, themes, activity log, mobile) are in [docs/screenshots](docs/screenshots/).

## Features

- **Scheduled DDNS updates** per subdomain, using standard cron expressions with a human-readable hint and a live countdown to the next run.
- **CSV import/export of jobs**, with a dry-run preview before importing. Passwords are only exported with a 2FA code.
- **Live public IP** in the header. When it changes, every enabled job runs straight away.
- **Subdomain create/delete through the Namecheap API**, with a diff preview, an automatic backup before each change and one-click restore.
- **Health dot** per subdomain: green (DNS resolves and HTTP responds), amber (resolves, no HTTP), red (does not resolve).
- **Activity log** of runs, IP changes, logins, DNS changes and errors, with filters, live tail and CSV/JSON export.
- **Metrics panel** with container (cgroup v2) and host CPU, memory, disk and network, as live charts.
- **Secure by default**: deploy-token first run, password plus TOTP 2FA, recovery codes, CSRF, rate limiting, strict CSP, and secrets encrypted at rest.
- **Structured mode** by default (no shell), with an opt-in **raw shell mode** for custom commands.
- **Themes**: dark and light modes, accent presets and a custom colour.
- **One container**: Node LTS on Alpine, SQLite in a volume, non-root, read-only root filesystem.

See [FEATURES.md](FEATURES.md) for the full checklist.

## Quick start (Docker)

Requires Docker with Compose v2.

```bash
# bash (Linux / macOS)
git clone https://github.com/ohmcodes/Node.CronDNS.git
cd Node.CronDNS
cp .env.example .env            # then edit .env
mkdir -p crondns-data && sudo chown -R 1000:1000 crondns-data   # Linux only: the container runs as uid 1000
docker compose up -d --build
docker compose logs crondns     # copy the one-time DEPLOY TOKEN
```

```powershell
# PowerShell (Windows, Docker Desktop)
git clone https://github.com/ohmcodes/Node.CronDNS.git
cd Node.CronDNS
Copy-Item .env.example .env     # then edit .env
New-Item -ItemType Directory -Force data | Out-Null
docker compose up -d --build
docker compose logs crondns     # copy the one-time DEPLOY TOKEN
```

Then:

1. Open `http://<host>:3015/setup`.
2. Paste the deploy token.
3. Create your admin username and password (12+ characters).
4. Scan the QR code with an authenticator app and confirm a 6-digit code.
5. Save the 10 recovery codes somewhere safe. They are shown only once.

From then on, every login is password plus TOTP code. Lost access? Run `docker compose exec crondns node scripts/reset-admin.js`, then `docker compose restart crondns`, and read the new token in the logs.

Before adding jobs, turn on **Dynamic DNS** for your domain at Namecheap. To create or delete subdomains from the app, also turn on **API access** and whitelist your IP. The [User Guide](docs/USER_GUIDE.md) walks through both.

## Configuration

All settings live in `.env`. See [.env.example](.env.example) for comments on each one.

| Variable | Default | Purpose |
|---|---|---|
| `HOST_DATA_DIR` | `./crondns-data` | Folder on the Docker host for the database, keys and backups |
| `HOST_PORT` | `3015` | Port published on the Docker host (the one you browse to) |
| `PORT` | `3015` | Port the app listens on; fixed to 3015 inside Docker, only change it for `npm start` |
| `NODE_ENV` | `production` | `development` enables the fake-IP debug endpoint |
| `DATA_DIR` | `/data` | SQLite DB, `secrets.json` and `backups/` |
| `TZ` | `UTC` | Time zone for cron schedules |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `SESSION_SECRET` | auto | Signs the session cookie. Auto-generated into `secrets.json` if empty |
| `ENCRYPTION_KEY` | auto | 64 hex chars, AES-256-GCM key for stored secrets. Auto-generated if empty |
| `COOKIE_SECURE` | `false` | Set `true` when served over HTTPS |
| `BIND_HOST` | empty | Interface to listen on (empty = all; the desktop app uses `127.0.0.1`) |
| `TRUST_PROXY` | `false` | Set `true` behind a reverse proxy |
| `ALLOWED_ORIGINS` | empty | Extra origins allowed to open the live WebSocket (e.g. `https://dns.example.com`), for proxies that rewrite `Host` |
| `SESSION_IDLE_MINUTES` | `30` | Idle logout |
| `SETUP_TOKEN` | random | Optional fixed first-run deploy token |
| `IP_POLL_SECONDS` | `60` | Public IP check interval |
| `HEALTH_CHECK_SECONDS` | `60` | DNS and HTTP health check interval |
| `METRICS_INTERVAL_MS` | `2000` | Metrics push interval |
| `LOG_RETENTION` | `30d` | How long Activity log events are kept: `30d`, `12w`, `6m`, `1y`; `0` = forever |
| `LOG_MAX_EVENTS` | `0` | Keep at most this many events (oldest deleted first); `0` = no limit |
| `ALLOW_SHELL_COMMANDS` | `false` | Enables raw shell job mode (dangerous) |
| `SHELL_TIMEOUT_MS` | `30000` | Shell command timeout |
| `NAMECHEAP_SANDBOX` | `false` | Use the Namecheap API sandbox |
| `NAMECHEAP_DDNS_URL` | Namecheap endpoint | Override for testing against a mock |
| `HOST_PROC` / `HOST_SYS` | `/host/proc` / `/host/sys` | Read-only host mounts for host metrics |

Generate a key: `openssl rand -hex 32` or `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

## Desktop app (failover)

CronDNS also runs as a **desktop app** (Electron): a standalone copy on your PC, with a tray icon, that keeps your Dynamic DNS schedules running if the hosted site is down. It listens on 127.0.0.1 only and has its own data. See [docs/DESKTOP.md](docs/DESKTOP.md).

```bash
npm install
npm run desktop        # run it
npm run desktop:dist   # build a Windows installer
```

## Security notes

- The port is published on **every interface**. Do not expose it to the internet as plain HTTP. Use a firewall, or a TLS reverse proxy ([deploy/](deploy/README.md) has nginx and Caddy examples) with `COOKIE_SECURE=true` and `TRUST_PROXY=true`.
- Back up `crondns-data/`. It holds the database and, if you did not set the keys in `.env`, `secrets.json`. Without the encryption key, stored API keys and DDNS passwords cannot be decrypted.
- Keep `ALLOW_SHELL_COMMANDS=false` unless you need it. With it on, admin access means shell access inside the container, and shell commands can read `/data` (database, backups, `secrets.json`) and the host's `/proc` mounted at `/host/proc`.
- Unless `ENCRYPTION_KEY` and `SESSION_SECRET` are set in the environment, the encryption key and session secret are generated into `/data/secrets.json`, next to the encrypted data. Set both in `.env` (or as Docker secrets) so a copy of `crondns-data/` alone does not expose the stored API keys and DDNS passwords.
- Create `./crondns-data` **before** the first `docker compose up`. On Linux run `mkdir -p crondns-data && sudo chown -R 1000:1000 crondns-data`; otherwise the non-root container cannot write to it and crash-loops.
- Behind nginx on a port other than 443 (e.g. `https://host:8443`), use `proxy_set_header Host $http_host;` so the port is kept and the WebSocket origin check passes. [deploy/nginx.conf.example](deploy/nginx.conf.example) already does this.
- Namecheap's `setHosts` **replaces every record** on a domain. CronDNS always reads, merges, shows a diff, and saves a backup first, but review each diff before you confirm it.

## Documentation

- [User Guide](docs/USER_GUIDE.md): setup, Namecheap prerequisites, jobs, health, activity, metrics, themes
- [Developer Guide](docs/DEVELOPER.md): layout, local development, tests, architecture, adding a DNS provider
- [Guideline](docs/GUIDELINE.md): the reasoning behind the design decisions
- [API contract](docs/API.md)
- [Deploy extras](deploy/README.md): reverse proxy examples
- [Changelog](CHANGELOG.md)

## Local development

```bash
npm install
npm run dev      # http://localhost:3015, data in ./crondns-data
npm test
```

Requires Node.js 24 or later. See [docs/DEVELOPER.md](docs/DEVELOPER.md).

## License

[MIT](LICENSE)
