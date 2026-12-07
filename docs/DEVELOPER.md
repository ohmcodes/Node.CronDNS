# CronDNS Developer Guide

How the code is laid out, how to run and test it locally, and how to extend it. For the reasoning behind the design, read [GUIDELINE.md](GUIDELINE.md). The HTTP and WebSocket contract between backend and frontend is in [API.md](API.md).

## Requirements

- Node.js **24 or later** (uses the built-in `node:sqlite` module).
- No compiler or native build tools. There are no native npm modules.
- Docker with Compose v2 for container testing.

## Folder layout

```
server/      index.js: thin bootstrap only. Loads config, opens the DB, mounts routes, starts loops and the HTTP/WS server.
libs/        Shared infrastructure with no business logic:
             config (env parsing + defaults), db (node:sqlite, schema, migrations),
             crypto (AES-256-GCM secrets, scrypt hashing), logger, session store
functions/   Business logic, one concern per file:
             ip poller, scheduler (croner), ddns (Namecheap DDNS client), namecheapApi
             (getHosts/setHosts, merge, diff, backup), shellRunner (opt-in), health
             (DNS + HTTP), metrics (cgroup v2 + host /proc), auth (scrypt + TOTP), events
routes/      Express routers, one per area: setup, auth, jobs, dns, settings, events, meta, ws
screens/     HTML pages: setup.html, login.html, dashboard.html, activity.html
public/      Browser code and styles: css/ (themes, app), js/ (ES modules, no build step)
assets/      Logo, favicon
scripts/     reset-admin.js (wipe the admin and issue a new deploy token)
test/        node:test unit tests
deploy/      Reverse proxy examples (nginx, Caddy). The Dockerfile and compose file are in the repo root.
docs/        API.md (contract), DEVELOPER.md, USER_GUIDE.md, GUIDELINE.md, screenshots/
```

Rules of thumb:

- `server/index.js` wires things together and nothing else. If you are writing logic there, it belongs in `functions/` or `libs/`.
- `routes/` validate input, call `functions/`, and shape the response. They do not talk to Namecheap or the shell directly.
- `functions/` do not import from `routes/`. They emit events; routes and the WebSocket layer listen.

## Local development

```bash
# bash
npm install
cp .env.example .env
npm run dev
```

```powershell
# PowerShell
npm install
Copy-Item .env.example .env
npm run dev
```

For local runs, edit `.env`:

- Remove or blank `DATA_DIR`. It then defaults to `./crondns-data` in the repo (git-ignored).

Schema v2 adds `jobs.dns_json` (last create-at-Namecheap outcome). Saved Dynamic DNS passwords live in the `settings` table under `ddnsPasswords` (see `functions/ddnsPasswords.js`).
- Set `NODE_ENV=development` to enable `POST /api/debug/ip`, which fakes an IP change.
- Keep `COOKIE_SECURE=false` for `http://localhost`.

`npm run dev` uses `node --watch`, so the server restarts when you save a server-side file. Browser files in `public/` and `screens/` are served as-is: just reload the page.

The deploy token is printed to the console on first start. Open `http://localhost:3015/setup`.

### Faking an IP change

With `NODE_ENV=development`, after logging in (the request needs the session cookie and CSRF header), the browser console is the easiest place:

```js
const { token } = await (await fetch('/api/csrf')).json();
await fetch('/api/debug/ip', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-csrf-token': token },
  body: JSON.stringify({ ip: '203.0.113.7' })
});
```

Every enabled job should run with the IP-change trigger, and the Activity screen should show an `ip.change` event.

### Desktop app

`electron/` holds the Electron wrapper (`main.js`, `lib.js`, `builder.json`). It runs `server/index.js` as a child process under Electron's Node with `BIND_HOST=127.0.0.1`. Scripts: `npm run desktop`, `desktop:smoke`, `desktop:dist`, `desktop:icons`. Electron is a devDependency, so the Docker image (`npm ci --omit=dev`, and `electron` is in `.dockerignore`) never includes it. Details: [DESKTOP.md](DESKTOP.md).

## Testing DDNS without touching real DNS

Point `NAMECHEAP_DDNS_URL` at a local mock that returns Namecheap-style XML, for example `<interface-response><ErrCount>0</ErrCount></interface-response>`. For the API (`getHosts`/`setHosts`), use `NAMECHEAP_SANDBOX=true` with a sandbox account from sandbox.namecheap.com.

## Testing

```bash
npm test               # node --test test/
node --test test/crypto.test.js     # a single file
```

Tests use the built-in `node:test` runner and `node:assert`. No test framework to install. What is covered:

- Cron validation and next-run times
- DDNS URL building and XML reply parsing
- setHosts merge: existing records (MX, TXT, CNAME, other A records) are kept, diff is correct
- Crypto round-trip (encrypt, decrypt, tamper detection)
- Password hashing and TOTP verification

Conventions: one `*.test.js` per module under test, no network calls (mock `fetch`), and use a temporary `DATA_DIR` (for example `fs.mkdtempSync`) for anything touching the database.

### Docker check

```bash
docker compose up -d --build
docker compose ps                 # should become "healthy"
docker compose logs crondns       # deploy token banner
curl -s http://localhost:3015/healthz      # {"ok":true}
```

```powershell
docker compose up -d --build
docker compose ps
docker compose logs crondns
Invoke-RestMethod http://localhost:3015/healthz
```

## Architecture

```mermaid
flowchart LR
    subgraph Loops
        IP[IP poller<br/>functions/ip] -->|ip changed| SCH
        CRON[croner timers] --> SCH[Scheduler<br/>functions/scheduler]
        HC[Health checker<br/>functions/health]
        MET[Metrics sampler<br/>functions/metrics]
    end
    SCH -->|structured| DDNS[DDNS client<br/>functions/ddns]
    SCH -->|shell, opt-in| SH[Shell runner<br/>functions/shellRunner]
    DDNS --> NC[(Namecheap DDNS)]
    SH --> NC
    SCH --> EV[Event log<br/>events table]
    IP --> EV
    DDNS --> EV
    EV --> WS[WebSocket /ws]
    HC --> WS
    MET --> WS
    SCH --> WS
    WS --> UI[Browser<br/>public/js]
    UI -->|REST + CSRF| R[routes/]
    R --> SCH
    R --> API[namecheapApi<br/>getHosts/merge/diff/backup/setHosts]
    API --> NCA[(Namecheap API)]
    R --> DB[(SQLite<br/>/data/crondns.db)]
    EV --> DB
```

The same in plain text:

```
IP poller --(change)--+
                      v
croner timers ---> Scheduler --(structured)--> DDNS client ----> Namecheap DDNS
                      |     \--(shell)-------> Shell runner ---> (any command)
                      v
                  Event log (SQLite events) ---> WebSocket /ws ---> Browser
Health checker ---------------------------------> WebSocket
Metrics sampler --------------------------------> WebSocket
Browser --REST+CSRF--> routes/ --> functions/ (scheduler, namecheapApi, auth) --> SQLite
```

Flow of one run:

1. A trigger fires: a cron tick, **Run now**, or an IP change.
2. The scheduler checks the job is not already running (overlap guard) and takes the current live IP.
3. Structured mode calls the DDNS client; shell mode calls the shell runner with `{{IP}}` filled in.
4. The result is saved as the job's last run and written as a `job.run` event.
5. The event and the updated job list are pushed to every connected WebSocket client.

## Data

SQLite file `DATA_DIR/crondns.db`. Main tables: `users`, `sessions`, `setup_tokens`, `jobs`, `events`, `settings`, `ip_history`. Schema changes go through numbered migrations in `libs/` and must be forward-only. Never edit an old migration.

Other files in `DATA_DIR`:

- `secrets.json`: auto-generated `SESSION_SECRET` and `ENCRYPTION_KEY` when they are not set in the environment.
- `backups/`: one JSON file per Namecheap `setHosts` call, holding the records from before the change.

## Adding a new DNS provider

Today there is one provider (Namecheap). To add another (Cloudflare, DuckDNS, and so on):

1. **Client:** create `functions/<provider>Ddns.js` exporting the same shape as the Namecheap DDNS client: an async `update({ domain, subdomain, password, ip })` that returns `{ status: 'ok'|'error', message }` and never throws for provider-side failures. Build URLs with `URL` / `URLSearchParams`, never by string concatenation of user input.
2. **Masked preview:** export a `preview(job)` that returns the command string with the secret replaced by `********`. This is what the jobs table shows.
3. **Job field:** add a `provider` column through a new migration, defaulting to `namecheap` so existing jobs keep working. Update `docs/API.md` and the job form together.
4. **Dispatch:** in the scheduler, pick the client by `job.provider`. Keep the overlap guard, event logging and WebSocket push in the scheduler, not in the client.
5. **Record management (optional):** if the provider has an API for creating records, mirror `namecheapApi`: read, merge, diff, back up, write. If the provider supports per-record writes, you can skip the full replace, but still log and back up.
6. **Secrets:** store any token with the crypto helpers in `libs/`. Never return it from the API; return a `hasX: true` flag instead.
7. **Tests:** URL building, reply parsing, and error mapping, with `fetch` mocked.
8. **Docs:** add the provider's prerequisites to USER_GUIDE.md, a line to CHANGELOG.md and FEATURES.md.

## Coding conventions

- ESM (`import`/`export`), Node 24 built-ins first (`node:sqlite`, `node:crypto`, `fetch`, `node:test`).
- No new native dependencies. If a package needs node-gyp, find another way.
- No CDN assets. Anything the browser loads is served from this app (CSP is `'self'`).
- Validate every request body in the route. Return `{ error, code? }` with a proper status.
- Every state change writes an event.
- Secrets never go to the browser, logs or events.
- Keep docs in step: API.md for contract changes, CHANGELOG.md for every user-visible change, FEATURES.md for feature status.
