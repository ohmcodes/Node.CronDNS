# Features

Status key: **Done** = shipped in the current release, **Planned** = accepted but not built yet, **Idea** = under consideration.

## Authentication and access

| Feature | Status |
|---|---|
| One-time deploy token for first run (random or `SETUP_TOKEN`) | Done |
| Setup wizard: token, admin account, TOTP enrolment with QR code | Done |
| 10 hashed, single-use recovery codes | Done |
| Two-step login: password then TOTP or recovery code | Done |
| Rate limiting and 15-minute lockout after 5 failures | Done |
| Idle session timeout (`SESSION_IDLE_MINUTES`) | Done |
| httpOnly, SameSite=strict session cookie; `COOKIE_SECURE` for HTTPS | Done |
| CSRF token on every mutating request | Done |
| Step-up 2FA: fresh code required to delete a job or change Namecheap records | Done |
| Startup refuses to run with the wrong `ENCRYPTION_KEY` | Done |
| `reset-admin` script to recover access | Done |
| Multiple users / roles | Idea |

## DDNS jobs

| Feature | Status |
|---|---|
| Add, edit, delete jobs (domain, subdomain, description) | Done |
| Cron schedule with presets, validation and plain-English hint | Done |
| Live next-run countdown | Done |
| Enable / disable toggle | Done |
| Run now | Done |
| Run all enabled jobs | Done |
| Desktop app (Electron): standalone failover copy with tray, 127.0.0.1 only, Windows installer | Done |
| Sortable columns, drag-and-drop row order, column visibility | Done |
| Page sizes 10/20/30/50/100 | Done |
| Export selected jobs; import skip-or-replace existing | Done |
| UI preferences saved per user on the server | Done |
| Data persistence check (log + dashboard warning) | Done |
| REST polling fallback when WebSockets are blocked | Done |
| CSV export (secrets optional, 2FA-protected) and import with a dry-run preview | Done |
| Structured mode (Namecheap DDNS URL built in code, XML reply checked) | Done |
| Raw shell mode with `{{IP}}` placeholder, timeout and output cap (opt-in) | Done |
| DDNS password encrypted at rest, masked in previews | Done |
| Domains list with one saved Dynamic DNS password per domain; domain dropdown in the job form | Done |
| Optional per-job password override | Done |
| Overlap prevention (a job never runs twice at once) | Done |
| Last result with DNS-vs-live-IP match | Done |
| Other DNS providers (Cloudflare, DuckDNS, ...) | Idea |

## Public IP

| Feature | Status |
|---|---|
| Polls several IP providers every `IP_POLL_SECONDS` | Done |
| Live IP in the header over WebSocket | Done |
| IP change triggers every enabled job immediately | Done |
| IP change history (last 20) | Done |
| IPv6 / AAAA records | Idea |

## Namecheap DNS management

| Feature | Status |
|---|---|
| Create subdomain A record via API (getHosts, merge, setHosts) | Done |
| Delete subdomain records via API when deleting a job | Done |
| Diff preview before every change (expires after 5 minutes) | Done |
| JSON backup before every setHosts | Done |
| Backup list and one-click restore | Done |
| Job is kept if the Namecheap delete fails | Done |
| Create-at-Namecheap outcome stored per job, failure dialog, retry button on each row | Done |
| Single "Namecheap username" setting (used as ApiUser and UserName) | Done |
| API key encrypted at rest | Done |
| Sandbox mode (`NAMECHEAP_SANDBOX`) | Done |

## Monitoring

| Feature | Status |
|---|---|
| Health dot per subdomain (green / amber / red) | Done |
| Container metrics from cgroup v2 | Done |
| Host metrics from read-only `/host/proc` and `/host/sys` | Done |
| Live graph per column: CPU by default, click any tile or meter to graph it | Done |
| Disk, memory and swap meters | Done |
| Notifications (email / webhook) on failure or IP change | Planned |

## Activity log

| Feature | Status |
|---|---|
| Events for runs, IP changes, logins, setup, job changes, DNS changes, errors | Done |
| Filters: type, level, job, text, date range; paging | Done |
| Live tail over WebSocket | Done |
| CSV and JSON export | Done |
| Per-job filtered view from the jobs table | Done |
| Retention by age (`LOG_RETENTION`: days/weeks/months/years) and count (`LOG_MAX_EVENTS`) | Done |

## Interface

| Feature | Status |
|---|---|
| Dark and light themes | Done |
| Accent presets (cyan, magenta, lime, amber, violet) and custom colour | Done |
| Responsive layout down to phone width | Done |
| Pagination with rows-per-page for jobs and the Activity log | Done |
| No CDN; `'self'`-only CSP | Done |

## Deployment

| Feature | Status |
|---|---|
| Multi-stage `node:lts-alpine` image, no native modules | Done |
| Non-root, tini, `/healthz` healthcheck | Done |
| Compose: read-only root fs, `cap_drop: ALL`, `no-new-privileges`, log rotation | Done |
| Persistent `./crondns-data` volume, folder set by `HOST_DATA_DIR` (SQLite, secrets, backups) | Done |
| Auto-generated secrets when not set in `.env` | Done |
| nginx and Caddy reverse proxy examples | Done |
| Prebuilt image on a container registry | Planned |
