# CronDNS Guideline: why it is built this way

This is the "copilot" document. It explains the reasoning behind the main decisions so that future changes keep the same guarantees. Before changing one of these areas, read its section. If you decide to go a different way, update this file with the new reasoning.

Each section follows the same pattern: **Decision**, **Why**, **Guardrails** (what must stay true).

---

## 1. Built-in `node:sqlite` and `crypto.scrypt`: no native builds

**Decision.** Storage uses Node's built-in `node:sqlite`. Password and recovery-code hashing uses `crypto.scrypt`. There are no native npm modules (no `better-sqlite3`, no `argon2`, no `bcrypt`).

**Why.**
- Native modules need Python, make and a C++ compiler at install time. That means a builder stage with build tools in Docker, slower builds, larger attack surface, and frequent breakage on Alpine (musl), Windows and new Node majors.
- `node:sqlite` is synchronous, fast for a single-user app, and ships with Node 24.
- `scrypt` is a memory-hard KDF, a solid choice for password hashing, and built into `node:crypto`.
- Result: `npm ci --omit=dev` is all the Docker image needs, and `npm install` works the same on Windows, macOS and Linux.

**Guardrails.**
- Do not add a dependency that needs node-gyp. Check `npm ls` and the package's `binding.gyp` before adding anything.
- Keep `engines.node >= 24`. Do not lower it.
- Compare hashes with `crypto.timingSafeEqual`, never `===`.
- Store scrypt parameters (N, r, p, salt) with each hash so they can be raised later without breaking old hashes.

## 2. Structured mode is the default; raw shell is opt-in

**Decision.** Jobs default to **structured** mode: the app builds the Namecheap DDNS URL from fields and calls it with `fetch`. **Raw shell** mode only exists when `ALLOW_SHELL_COMMANDS=true`.

**Why.**
- The original workflow was a crontab line with `curl` and a nested `` `curl -s ifconfig.me/ip` ``. Copying that literally means running admin-supplied strings through `/bin/sh`, which is remote code execution by design.
- Structured mode gives the same result with no shell, encrypts the DDNS password, masks it in the UI, and checks the reply's `ErrCount` instead of trusting curl's exit code (Namecheap returns HTTP 200 even on errors).
- Some users still want custom commands, so shell mode exists, but off by default and visibly labelled as dangerous.

**Guardrails.**
- The structured path must never touch `child_process`.
- Build URLs with `URL` and `URLSearchParams` so user input is always encoded.
- The shell runner must enforce `SHELL_TIMEOUT_MS`, cap captured output, kill the process on timeout, and refuse to run (with 403) when `ALLOW_SHELL_COMMANDS` is false, even for jobs saved earlier when it was on.
- `{{IP}}` is filled only with a validated IP address string, never with other user data.
- The container runs as non-root with `cap_drop: ALL`, `no-new-privileges` and a read-only root filesystem, to limit what a shell command can do.

## 3. `setHosts` replaces everything: the safeguards

**Decision.** Every Namecheap DNS change goes through **getHosts → merge → diff preview → backup → setHosts**, and a restore is always available.

**Why.**
- `namecheap.domains.dns.setHosts` does not add or update one record. It **replaces the full host list** for the domain. Sending only the new A record would wipe MX, TXT (SPF, DKIM, verification), CNAME and every other record. That breaks email and other services silently.
- The preview lets the user see exactly what will change before anything is written.
- The JSON backup in `/data/backups/` makes any mistake recoverable in one click.

**Guardrails.**
- Never call `setHosts` with a list that did not come from a fresh `getHosts` in the same flow.
- The merge must keep every field Namecheap returns: `type`, `address`, `ttl`, `mxPref`, and the domain's email type (`EmailType`). Losing `EmailType` changes mail routing.
- A preview expires after 5 minutes. Applying an expired preview must fail, so the user does not apply a diff based on stale data.
- Write the backup **before** `setHosts`. If the backup write fails, do not call `setHosts`.
- When deleting a job with "also delete at Namecheap", if the Namecheap step fails, **keep the job**. The app and DNS must not drift.
- The unit tests for the merge (records are kept) must stay green. Add a test for every bug found here.

## 4. Deploy-token bootstrap instead of public signup

**Decision.** There is no signup page. On first start, while no admin exists, the server prints a one-time **deploy token** to the logs (or uses `SETUP_TOKEN`). Only someone who has the token can create the admin. After setup, the token is burned and `/setup` is closed for good.

**Why.**
- The port is published on every interface. A "first visitor becomes admin" flow would let anyone who finds the port before you take over the server.
- Reading container logs proves you control the host. That is the right trust anchor for a self-hosted tool.
- 2FA enrolment happens inside setup, so there is never an admin account without TOTP.

**Guardrails.**
- Store only the token's hash. Compare in constant time. Rate-limit the token endpoint.
- The pending account lives in the session only. The user row is created at the final confirm step, after a valid TOTP code.
- After setup, `/setup` and `/api/setup/*` must refuse, regardless of session state.
- `reset-admin` requires shell access to the server. Do not add a web-based reset.

## 5. Sessions and CSRF

**Decision.** Server-side sessions in SQLite with a `crondns.sid` cookie (`httpOnly`, `SameSite=strict`, `secure` when `COOKIE_SECURE=true`), idle timeout, and a CSRF token header (`x-csrf-token` from `GET /api/csrf`) on every mutating request. Login is two steps: password, then TOTP or recovery code.

**Why.**
- Server-side sessions can be revoked (logout, reset-admin) instantly. JWTs cannot without a deny list.
- `SameSite=strict` already blocks most cross-site requests. The CSRF token is a second layer for older browsers and same-site subdomains (the user may host other apps on sibling subdomains of the same domain).
- The password step alone never yields a full session. It only marks the session as "password OK, MFA pending".

**Guardrails.**
- Regenerate the session ID at login and at setup completion (prevents session fixation).
- Every route except setup/login/health/csrf must require a fully authenticated session.
- The WebSocket checks the same session cookie and closes with 4401 when not logged in.
- Lock the account for 15 minutes after 5 failures and log `auth.fail` events.
- `COOKIE_SECURE=true` only works over HTTPS. `TRUST_PROXY=true` is needed behind a proxy or all clients share one rate-limit bucket.
- Recovery codes are hashed and single-use.

## 6. Secrets encrypted at rest

**Decision.** Namecheap API key, DDNS passwords and the TOTP secret are encrypted with **AES-256-GCM** using `ENCRYPTION_KEY`. If the key is not set, a random one is generated into `DATA_DIR/secrets.json` on first start.

**Why.**
- A copied database file or backup should not hand over DNS control.
- GCM is authenticated: a tampered ciphertext fails to decrypt instead of returning garbage.
- Auto-generation makes the first run zero-config, while `.env` lets advanced users keep the key outside the data volume.

**Guardrails.**
- Use a fresh random 12-byte IV for every encryption. Never reuse an IV with the same key.
- Store `iv`, `authTag` and ciphertext together, with a version prefix so the format can change later.
- Secrets are write-only from the browser's view: the API returns `hasApiKey` / `hasPassword`, never the value. An empty field on update means "keep the stored one".
- Never log secrets or put them in events. Mask DDNS passwords as `********` in command previews.
- Changing `ENCRYPTION_KEY` makes old secrets unreadable. If key rotation is ever added, it must re-encrypt every secret in one transaction.
- `libs/keyCheck.js` stores an encrypted canary on first boot and refuses to start when it no longer decrypts. Without it a changed key fails silently: every 2FA code is "invalid" and the admin is locked out with no clue why. `reset-admin` deletes the canary so a new key can be adopted.
- **Step-up 2FA** (`functions/stepUp.js`): deleting a job, every Namecheap write (apply, restore), a jobs CSV import and an export that includes secrets need a fresh code in the request body (or the `X-2FA-Code` header for CSV uploads). A stolen or unattended session can browse but cannot destroy anything. Codes are single-use, and failures count toward the login lockout so the prompt cannot be brute-forced.

## 7. No CDN: CSP `'self'`

**Decision.** Every script, style, font and image is served by the app itself. Chart.js comes from `node_modules` at `/vendor/chart.umd.js`. Helmet sets a Content-Security-Policy that only allows `'self'`.

**Why.**
- This page controls your DNS. A compromised or hijacked CDN script would have full access to it.
- A `'self'`-only CSP blocks injected inline scripts and third-party exfiltration, which limits the damage of any XSS bug.
- Works offline and on air-gapped LANs. No SRI hashes to maintain.

**Guardrails.**
- No inline `<script>` or `onclick=` attributes. Put code in `public/js/` and attach listeners in JS.
- No `unsafe-inline` or `unsafe-eval` in the CSP. If something needs it, change the something.
- Render user-supplied text (descriptions, event messages, command output) with `textContent`, never `innerHTML`.
- QR codes are generated server-side as data URLs (`img-src 'self' data:`).

## 8. Metrics: cgroup v2 plus `/host/proc`

**Decision.** Container metrics come from cgroup v2 files (`/sys/fs/cgroup/cpu.stat`, `memory.current`, `memory.max`, `pids.current`). Host metrics come from the host's `/proc` and `/sys`, mounted read-only at `/host/proc` and `/host/sys` (`HOST_PROC`, `HOST_SYS`).

**Why.**
- Inside a container, `/proc` describes the container's view, which mixes container and host numbers confusingly. Reading cgroup files gives the real container limits and usage.
- Mounting the host's `/proc` read-only gives true host load, memory and uptime without privileged mode or the Docker socket. Mounting the Docker socket would give root on the host and is deliberately avoided.
- Outside Docker, one "System" view is enough, so `container` is `null`.

**Guardrails.**
- Never mount `/var/run/docker.sock`.
- Host mounts stay `:ro`.
- CPU percentage is a delta between two samples. Keep the previous sample in memory; do not block to measure.
- Treat missing files (cgroup v1 hosts, Docker Desktop VMs, no host mount) as "unavailable", not as errors that crash the sampler.
- Sample once per interval and broadcast to all clients. Do not sample per client.

## 9. Scheduler overlap prevention

**Decision.** A job never runs twice at the same time. If a trigger fires while the job is running (cron tick, Run now, IP change), it is skipped or coalesced and logged, not queued without limit.

**Why.**
- An IP change triggers every enabled job at once, possibly at the same moment as their cron ticks. Without a guard you get duplicate DDNS calls, which Namecheap may rate-limit, and racing `lastRun` writes.
- Shell commands can hang until the timeout. Piling up copies would exhaust processes.

**Guardrails.**
- Keep a per-job "running" flag in the scheduler and always clear it in a `finally`.
- When a job is edited, disabled or deleted, stop its cron timer before creating a new one. Leaked timers cause ghost runs.
- The IP poller needs agreement between providers before declaring a change, so one bad response does not trigger every job.
- Next-run times shown to the user come from the same croner instance that fires the job, so the countdown and reality match.

## 10. Pitfalls and tech-debt guardrails

- **Namecheap returns HTTP 200 for errors.** Always parse the XML (`ErrCount`, `Errors`). Never treat a 200 as success.
- **API IP whitelist.** Namecheap API calls fail when the server's public IP changes and is not whitelisted. Show that error clearly; do not retry in a loop.
- **Time zones.** Cron runs in `TZ`. Store and send timestamps in UTC ISO 8601; convert only in the browser.
- **Read-only root filesystem.** Only `/data` and `/tmp` are writable in the container. Anything that writes elsewhere (npm cache, temp files) must use `/tmp`. The Dockerfile sets `NPM_CONFIG_CACHE=/tmp/.npm` for this reason.
- **uid 1000.** The bind-mounted `./crondns-data` (`HOST_DATA_DIR`) must be writable by uid 1000 on Linux hosts. Do not "fix" permission errors by running as root.
- **Event growth.** The events table is pruned hourly by `LOG_RETENTION` (age) and `LOG_MAX_EVENTS` (count), see `libs/retention.js`. Any new high-frequency event must respect that, and metrics are never stored as events.
- **API contract.** `docs/API.md` is the contract between backend and frontend. Change both sides and the doc in the same commit.
- **Thin server.** `server/index.js` stays a bootstrap. New logic goes in `functions/` or `libs/`.
- **Docs are part of done.** Update CHANGELOG.md, FEATURES.md and the relevant guide with each user-visible change.

## 11. CSV import: dry run first, same validation as the API

`functions/jobsCsv.js` never trusts a spreadsheet:

- **Dry run, then apply.** `planImport()` works out what each row would do without writing anything, and the UI shows it. `applyImport()` runs the same plan again on the server and only then writes, so a stale preview can't sneak changes in.
- **One set of rules.** Each row goes through `validateBody()`, the same function the create/edit API uses. An import can't create a job the form would refuse (bad cron, subdomain as domain, shell mode while it's disabled).
- **Secrets stay out by default.** `raw_command` counts as a secret because people paste the DDNS password into it. Exporting secrets and importing both need step-up 2FA.
- **Round-trip safe.** `libs/csv.js` quotes every cell and neutralises spreadsheet formulas with a leading `'`, and `csvValue()` removes it on import, so export → edit → import doesn't corrupt passwords that start with `-` or `=`.

## 12. Domains own the Dynamic DNS password; jobs only override it

Namecheap issues one Dynamic DNS password per **domain**, so `functions/ddnsPasswords.js` stores it per domain (settings key `ddnsPasswords`, encrypted). A job's own `password_enc` is an optional override and wins when set; the scheduler falls back to the domain's password. `passwordSource` in the Job DTO tells the UI which one is used, so the table can flag a job that has none.

The job form's domain field is a dropdown of saved domains on purpose: it stops typos (a typo'd domain would silently fail every run) and makes "add the password once" the normal path.

## 13. A Namecheap step that fails must stay visible

A toast disappears, so the outcome of "create at Namecheap" is written to `jobs.dns_json` by `setJobDnsStatus()` (preview → `pending`, apply → `ok`/`error`) and failures are logged as `dns.sethosts` events. The table shows it and the cloud button reruns the same preview → diff → apply flow. `apiErrorHint()` adds a plain next step to the common Namecheap errors (IP not whitelisted, bad key, wrong username).

## 14. Preferences live on the server, localStorage is only a cache

`public/js/prefs.js` keeps per-user UI settings in `users.prefs_json` (GET/PUT `/api/prefs`). Widgets read the localStorage copy synchronously so the first paint is right, then listen for the `prefsloaded` event and re-read when the server copy differs (another browser changed it). Writes are debounced. Rule of thumb: anything a user would be annoyed to set twice goes through `getPref`/`setPref`, never straight to localStorage.

## 15. Never let the dashboard look frozen

The WebSocket is the fast path, not the only path. If it isn't open within 5 s, `layout.js` polls `/api/ip`, `/api/metrics` and `/api/jobs` and feeds the results through `ws.emitLocal()`, so page code doesn't care where data came from. The status dot says which path is in use. The server logs *why* it refused a socket (Origin vs Host), because "nothing updates" is otherwise impossible to debug remotely.

## 16. Say out loud whether data survived

A redeploy that silently starts with an empty database looks like "it asks me to set up again". `libs/storage.js` checks whether `/data` is really a mount, and `server/index.js` logs whether the database already existed. Both are cheap and turn a mystery into a one-line answer.

## 17. The desktop app wraps the server, it doesn't fork it

`electron/main.js` runs the unchanged `server/index.js` as a child process under Electron's Node (`ELECTRON_RUN_AS_NODE`) and points a window at it. There is one codebase and one set of behaviours: a bug fixed in the server is fixed in the desktop app. The only server changes are two settings (`BIND_HOST`, `CRONDNS_DESKTOP`). Keep it that way: don't add desktop-only branches to routes or functions.

Decisions worth remembering:
- **Hide, don't quit, on window close.** The app exists to keep schedules running; the tray menu has the explicit Quit.
- **127.0.0.1 only, random setup token per launch.** The desktop copy has no firewall or reverse proxy in front of it, so it must not listen on the network.
- **Failover is "always run" by choice.** Two copies on different networks overwrite each other's IP; this is documented prominently rather than hidden behind clever detection.
- **The child's cwd is the user data folder**, so `dotenv` never loads a developer's `.env` into a user's install.
