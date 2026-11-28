# CronDNS — API Contract

This is the shared contract between the backend (`routes/`, `functions/`, `libs/`) and the frontend (`screens/`, `public/`). Change both sides together.

## Conventions
- Data is JSON both ways. Auth uses a session cookie named `crondns.sid` (httpOnly, SameSite=strict, `secure` when `COOKIE_SECURE=true`).
- **CSRF:** call `GET /api/csrf` → `{ token }`. Every POST/PUT/PATCH/DELETE must send the header `x-csrf-token: <token>`.
- **Errors** come back as `{ error: "message", code?: "STRING" }` with a 4xx/5xx status.
  - `401` `{code:"AUTH"}` means you're not logged in.
  - `409` `{code:"SETUP_REQUIRED"}` means no admin exists yet.
- All times are ISO 8601 strings in UTC.
- Other error codes the backend uses: `400 VALIDATION | BAD_JSON | BAD_CODE`, `401 BAD_CREDENTIALS | BAD_TOKEN`, `403 CSRF | STEP_UP_REQUIRED | STEP_UP_FAILED | SETUP_DONE | TOKEN_REQUIRED | ACCOUNT_REQUIRED | SHELL_DISABLED`, `404 NOT_FOUND`, `409 CONFLICT | STALE_PREVIEW | NOT_NAMECHEAP_DNS`, `410 PREVIEW_EXPIRED`, `429 LOCKED | RATE_LIMIT`, `502 NAMECHEAP`. `400 NAMECHEAP_NOT_CONFIGURED` means the Namecheap API settings are missing.
- `GET /healthz` → `{ ok: true }` (no auth; used by the Docker HEALTHCHECK).

## Pages (HTML from `screens/`)
| Path | File | Access |
|---|---|---|
| `/setup` | setup.html | Only while no admin exists; otherwise redirects to `/login` |
| `/login` | login.html | Public; redirects to `/setup` while no admin exists |
| `/` | dashboard.html | Logged in only (otherwise redirects to `/login`) |
| `/activity` | activity.html | Logged in only |

Static files:
- `/public/*` comes from `public/`.
- `/assets/*` comes from `assets/`.
- `/vendor/chart.umd.js` comes from `node_modules/chart.js/dist/chart.umd.js`. No CDN is used; CSP is `'self'` only.

## Setup (first run, deploy token)
- `GET /api/setup/status` → `{ needsSetup: boolean }`
- `POST /api/setup/token` `{ token }` → `{ ok: true }`. Marks the session `setupTokenOk`. Rate-limited.
- `POST /api/setup/account` `{ username, password }` → `{ secret, otpauthUrl, qrDataUrl }`. The password must be 12+ characters. The pending account is held in the session only.
- `POST /api/setup/confirm` `{ code }` → `{ recoveryCodes: string[10] }`. This creates the user, burns the token and logs the user in.

## Auth
- `POST /api/auth/login` `{ username, password }` → `{ mfaRequired: true }`. Rate-limited; locks for 15 minutes after 5 failures. Unknown user, wrong password and locked account all return the same `401 BAD_CREDENTIALS` (`Invalid credentials`); `429 LOCKED` is only returned by `/api/auth/mfa`.
- `POST /api/auth/mfa` `{ code }` → `{ ok: true }`. The code is a 6-digit TOTP or a recovery code `xxxx-xxxx`.
- `POST /api/auth/logout` → `{ ok: true }`
- `GET /api/auth/me` → `{ username }`, or 401 if not logged in.

## Meta / IP
- `GET /api/meta` → `{ version, startedAt, uptimeSec, inDocker, allowShell, nodeVersion, storage: { persistent, mounted, warning } }`. `storage.persistent` is `false` (with a `warning`) when running in Docker and `/data` is not a mount, `true` when it is, `null` when unknown.
- `GET /api/metrics` → the same payload as the WebSocket `metrics` message. Used by the dashboard when the WebSocket can't connect.
- `GET /api/prefs` → the user's UI preferences (an object). `PUT /api/prefs` `{ key: value, key2: null }` merges (null removes a key) and returns the result. Keys: letters, digits, `. _ -`; max 16 KB in total. Used for theme, page sizes, `jobs.sort`, `jobs.hiddenColumns`, metrics selection, Activity live tail.
- `GET /api/ip` → `{ ip, changedAt, checkedAt, history: [{ ip, at }] }`. The history holds the last 20 changes.
- `POST /api/debug/ip` `{ ip }` exists only when `NODE_ENV=development`. It pretends the IP changed, which triggers every enabled job.

## Jobs
Job object:
```json
{
  "id": 1, "domain": "example.com", "subdomain": "home", "description": "",
  "mode": "structured",            // "structured" | "shell"
  "command": "curl \"https://dynamicdns.park-your-domain.com/update?host=home&domain=example.com&password=********&ip=<live-ip>\"",
  "rawCommand": null,              // shell mode: the raw string (shown to the logged-in admin)
  "hasPassword": false,             // true when the job has its own password
  "passwordSource": "domain",       // "job" | "domain" (saved for the domain) | null (none: runs fail)
  "dns": { "status": "error", "message": "...", "at": "..." },  // last create-at-Namecheap outcome: ok|pending|error, or null
  "schedule": "*/5 * * * *", "enabled": true,
  "nextRun": "2026-11-27T10:05:00.000Z",   // null when disabled
  "lastRun": { "at": "...", "status": "ok", "message": "...", "ip": "1.2.3.4", "trigger": "schedule" },  // or null
  "health": { "status": "green", "resolvedIp": "1.2.3.4", "httpStatus": 200, "checkedAt": "..." }       // status: green|amber|red|unknown
}
```
- `GET /api/jobs` → `Job[]`
- `POST /api/jobs` `{ domain, subdomain, description, mode, password?, rawCommand?, schedule, enabled }` → `Job`. `domain` must be the registered domain (SLD + TLD, e.g. `example.com`; `sub.example.com` → 400). `subdomain` may contain `_` labels (e.g. `_dmarc`). Shell mode is rejected with 403 unless `ALLOW_SHELL_COMMANDS=true`. A second job for the same domain + subdomain is refused with 409 `DUPLICATE` (also on `PUT` when renaming onto an existing host).
- `password` is optional when a password is saved for the domain (see Settings below). `rememberPassword: true` saves the given password for the whole domain instead of on the job.
- `PUT /api/jobs/:id` takes the same body. An empty or missing `password` keeps the stored one; `useDomainPassword: true` drops the job's own password so it uses the domain's. Returns `Job`.
- `PATCH /api/jobs/:id/enabled` `{ enabled }` → `Job`
- `POST /api/jobs/run-all` runs every enabled job now (trigger `manual`, 4 at a time) → `{ total, ok, error, results: [{ id, fqdn, status, message, ip }] }`.
- `PUT /api/jobs/order` `{ ids: [jobId, ...] }` saves the manual order (drag & drop) → `Job[]` in the new order. Ids left out keep their order after the listed ones. `GET /api/jobs` returns jobs in this order; each `Job` has `sortOrder`.
- `POST /api/jobs/:id/run` → `{ status: "ok"|"error", message, ip }`. Runs immediately with trigger `manual`.
- **Step-up 2FA:** job delete, DNS apply and DNS restore need a fresh code in the body as `totp` (6-digit TOTP or a recovery code), even when logged in. No code gives 403 `STEP_UP_REQUIRED`; a wrong or already-used code gives 403 `STEP_UP_FAILED` and counts toward the login lockout (429 `LOCKED`).
- `DELETE /api/jobs/:id` with body `{ totp, previewId? }`. If `previewId` is given (from a `remove` preview), the Namecheap change is applied first. If that fails, the job is **kept** and the call returns 502. Returns `{ ok: true, backupFile? }`.
### Jobs CSV
Columns: `domain, subdomain, description, mode, schedule, enabled, ddns_password, raw_command`. Cells that start with `= + - @` are written with a leading `'` (spreadsheet formula guard), which the import strips again.
- `GET /api/jobs/export.csv[?ids=1,2,3]` downloads every job (or only those ids) **without** secrets (`ddns_password` and `raw_command` left blank).
- `POST /api/jobs/export.csv` `{ totp, ids? }` downloads every job **with** DDNS passwords and shell commands. Step-up 2FA.
- `POST /api/jobs/import/preview` with the CSV as the body (`Content-Type: text/csv`, max 1 MB, 1000 rows) is a dry run that changes nothing. It returns `{ rows: [{ line, domain, subdomain, action, changes?, error? }], counts: { create, update, unchanged, error } }`. `action` is `create | update | unchanged | error`.
- `POST /api/jobs/import[?onExisting=skip|replace&lines=2,5,7]` takes the same body plus the header `X-2FA-Code` (step-up 2FA). `onExisting=skip` leaves jobs that already exist untouched (default `replace`); `lines` limits the import to those CSV line numbers. It applies the valid rows and returns `{ created, updated, unchanged, skipped, failed: [{ line, error }], rows }`. Rows match existing jobs by domain + subdomain. A blank `ddns_password` / `raw_command` keeps the stored value, and a blank `enabled` keeps the current state (new jobs default to enabled).

- `GET /api/cron/describe?expr=*/5 * * * *` → `{ valid, description, next: [iso, iso, iso] }`

## Namecheap DNS (getHosts/setHosts)
- `GET /api/settings` → `{ namecheap: { apiUser, username, clientIp, sandbox, hasApiKey }, ddnsPasswords: [{ domain, updatedAt, jobs }], allowShell }`. `jobs` counts the structured jobs that rely on the saved password.
- `PUT /api/settings` `{ namecheap: { username, apiKey?, clientIp, sandbox } }` → same shape as GET. `apiUser` defaults to `username` (both are the Namecheap login name for a normal account). An empty `apiKey` keeps the stored one. A username containing `@` is rejected (400).
- `PUT /api/settings/ddns-passwords/:domain` `{ password }` saves or replaces the domain's Dynamic DNS password (encrypted, write-only) → same shape as GET.
- `DELETE /api/settings/ddns-passwords/:domain` removes it → same shape as GET (404 if none).
- `POST /api/dns/preview` `{ domain, host, action: "add"|"remove", ip?, ttl?, jobId? }`. With `jobId` (must match domain + host), the outcome is stored on the job as `dns` (`pending` after the preview, `ok`/`error` after apply) and a failure is logged as a `dns.sethosts` error event. Namecheap error messages end with a plain next step (whitelist the IP, check the key, …). → `{ previewId, domain, before: Host[], after: Host[], added: Host[], removed: Host[] }`. `Host` is `{ name, type, address, ttl, mxPref? }`. The preview expires after 5 minutes.
- `POST /api/dns/apply` `{ previewId, totp }` → `{ ok: true, backupFile }`
- `GET /api/dns/backups?domain=` → `[{ file, domain, at, count }]`
- `POST /api/dns/restore` `{ file, totp }` → `{ ok: true, backupFile }`. The restore itself saves a backup first.

## Events (Activity screen)
Event object: `{ id, at, type, level, jobId, message, data }`.
- `type` is one of: `job.run | ip.change | auth.login | auth.fail | auth.logout | setup | job.create | job.update | job.delete | dns.sethosts | dns.restore | system | error`
- `level` is one of: `info | warn | error`
- `data` is an arbitrary JSON object.

Endpoints:
- `GET /api/events?type=&level=&jobId=&q=&from=&to=&page=1&pageSize=50` → `{ items: Event[], total, page, pageSize }`. Results are newest first.
- `GET /api/events/export?format=csv|json&<same filters>` downloads a file.

## WebSocket `/ws`
- The connection is authenticated with the session cookie. If you're not logged in, the server closes it with code 4401.
- The server sends `{ type, data }` messages:
  - `hello` → `{ ip, meta }`
  - `ip` → same shape as `GET /api/ip`
  - `metrics` → sent every 2s, shape below
  - `jobs` → `Job[]`, sent after any change, run or health check
  - `event` → `Event`, for the live tail

`metrics` shape:
```json
{
  "at": "...", "inDocker": true,
  "container": { "cpuPct": 1.2, "memUsed": 0, "memLimit": 0, "netRxSec": 0, "netTxSec": 0, "pids": 0 } ,
  "host": { "cpuPct": 0, "cores": 8, "load": [0,0,0], "memUsed": 0, "memTotal": 0, "swapUsed": 0, "swapTotal": 0,
            "disks": [{ "mount": "/", "used": 0, "size": 0 }], "netRxSec": 0, "netTxSec": 0, "uptimeSec": 0, "hostname": "", "os": "" }
}
```
`container` is `null` when the app is not running in Docker.
