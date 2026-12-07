# CronDNS User Guide

This guide covers installing CronDNS, preparing your Namecheap account, and using the dashboard day to day.

## Contents

1. [Install and first run](#1-install-and-first-run)
2. [Logging in](#2-logging-in)
3. [Namecheap prerequisites](#3-namecheap-prerequisites)
4. [The dashboard](#4-the-dashboard)
5. [Adding and editing jobs](#5-adding-and-editing-jobs)
6. [Creating and deleting subdomains](#6-creating-and-deleting-subdomains)
7. [Backups and restore](#7-backups-and-restore)
8. [Activity screen](#8-activity-screen)
9. [Metrics](#9-metrics)
10. [Themes](#10-themes)
11. [Maintenance](#11-maintenance)
12. [Troubleshooting](#12-troubleshooting)
13. [Desktop app (failover)](#13-desktop-app-failover)

---

## 1. Install and first run

You need Docker with Compose v2.

**Step 1: Get the code and create `.env`.**

```bash
# bash
git clone https://github.com/ohmcodes/Node.CronDNS.git
cd Node.CronDNS
cp .env.example .env
```

```powershell
# PowerShell
git clone https://github.com/ohmcodes/Node.CronDNS.git
cd Node.CronDNS
Copy-Item .env.example .env
```

Open `.env` in an editor. The defaults work. The settings you are most likely to change are `HOST_PORT` (the port you open in the browser), `TZ`, and (behind HTTPS) `COOKIE_SECURE` and `TRUST_PROXY`.

**Step 2: Create the data folder.**

The container runs as user id 1000 and must be able to write to `./crondns-data` (or the folder you set as `HOST_DATA_DIR` in `.env`; the unusual name avoids clashing with other projects' `data` folders). Do this **before** the first `docker compose up`: if Docker creates the folder itself it is owned by root on Linux, and the container crash-loops with `EACCES`.

```bash
# Linux
mkdir -p crondns-data && sudo chown -R 1000:1000 crondns-data
```

```powershell
# Windows (Docker Desktop handles permissions)
New-Item -ItemType Directory -Force data | Out-Null
```

**Step 3: Start it.**

```bash
docker compose up -d --build
```

**Step 4: Get the deploy token.**

```bash
docker compose logs crondns
```

Look for the **DEPLOY TOKEN** banner. The token is only needed once. If you set `SETUP_TOKEN` in `.env`, that value is used instead.

**Step 5: Run the setup wizard.**

Open `http://<host>:3015/setup` (replace `<host>` with the server's IP or name, and `3015` with your `HOST_PORT`).

1. Enter the deploy token.
2. Choose a username and a password of at least 12 characters.
3. Scan the QR code with an authenticator app (Google Authenticator, Authy, 1Password, Bitwarden, Aegis and so on). If you cannot scan, type the secret shown under the QR code.
4. Enter the 6-digit code from the app to confirm.
5. You now see **10 recovery codes**. Save them somewhere safe (a password manager). They are shown only once. Each one works once in place of a TOTP code.

You are then logged in. `/setup` is closed for good, and the token no longer works.

## 2. Logging in

Every login has two steps:

1. Username and password.
2. The 6-digit code from your authenticator app, or a recovery code in the form `xxxx-xxxx`.

Five wrong attempts lock the account for 15 minutes. You are logged out after `SESSION_IDLE_MINUTES` (default 30) without activity.

**Lost your password or authenticator?** Reset the admin from the server:

```bash
docker compose exec crondns node scripts/reset-admin.js
docker compose restart crondns
docker compose logs crondns      # read the new DEPLOY TOKEN
```

(`docker compose exec crondns npm run reset-admin` does the same.) This removes the admin account only. Your jobs, settings and history are kept. Then run `/setup` again.

## 3. Namecheap prerequisites

### 3.1 Dynamic DNS (needed for every job)

DDNS updates use a per-domain Dynamic DNS password, not your account password.

1. Log in to Namecheap and go to **Domain List**, then **Manage** next to your domain.
2. Open the **Advanced DNS** tab.
3. Scroll to **Dynamic DNS** and switch it **on**.
4. Copy the **Dynamic DNS Password**. In CronDNS add the domain with this password once, either in **Settings → Domains** or with **Add entry → Domain → + Add domain…**. Every job for that domain then uses it.
5. The host you update must exist as an **A + Dynamic DNS record** (or a plain A record) for the update to take effect. CronDNS can create it for you (see section 6).

### 3.2 API access (needed only to create or delete subdomains)

1. In Namecheap go to **Profile**, then **Tools**, then **Namecheap API Access** (under Business & Dev Tools) and turn it **on**. Namecheap has account requirements for API access (for example a minimum balance or number of domains). Check their page if the switch is not available.
2. Copy the **API Key**.
3. Under **Whitelisted IPs**, add the **public IP of the server running CronDNS**. It is shown in the CronDNS header. If your IP changes, you must update this whitelist too, or API calls fail with an IP error.
4. In CronDNS open **Settings** and enter:
   - **Namecheap username**: the name you log in to Namecheap with (not your email). Namecheap's API asks for an "ApiUser" and a "UserName"; for a normal account both are this same name, so CronDNS asks once. Your Namecheap **password is not needed**: the API signs in with the username, the API key and the whitelisted IP.
   - **API key**: the key from step 2 (stored encrypted, never shown again)
   - **Client IP**: the whitelisted IP (defaults to the live IP)
   - **Sandbox**: tick this to test against `api.sandbox.namecheap.com`. The sandbox needs its own account at sandbox.namecheap.com.

### 3.3 Why the API flow is careful

Namecheap's `setHosts` call **replaces every DNS record on the domain** with the list you send. If a tool sent only the new record, your other records (MX, TXT, CNAME and so on) would be deleted. So CronDNS always:

1. Calls `getHosts` to read every current record.
2. Merges your change into that list.
3. Shows you a **diff preview** (added, removed, unchanged) to confirm.
4. Saves the old record set as a backup in `crondns-data/backups/`.
5. Only then calls `setHosts`.

A one-click restore is available for every backup.

## 4. The dashboard

The header shows the logo, your **live public IP**, the theme switcher, the Activity tab and logout. The IP is checked every `IP_POLL_SECONDS` (default 60) against several providers. **When it changes, every enabled job runs straight away**, without waiting for its schedule, and the change is logged.

The jobs table has one row per subdomain. Above it:

- **Run all** runs every enabled job now (after a confirmation) and reports how many succeeded and which failed.
- **Columns** lets you hide or show columns and choose a sort order (on a phone, where the table becomes cards, this is where you sort).
- **Import / Export / Add entry**, see below.

**Sorting:** click a column header to sort by it, click again for descending, and a third time to go back to your own order. **Your own order:** while no sort is active each row has a ⋮⋮ handle. Drag it to move the row, or focus it and press ↑ / ↓. The order is saved on the server.

**Pages:** the pager under the table shows 10, 20, 30, 50 or 100 jobs per page. The Activity screen has the same pager.

**Your settings are saved to your account**, not just this browser: theme, page sizes, hidden columns, sorting, the chosen metrics graph and the Activity live-tail switch. They survive a refresh, a redeploy, and logging in from another browser.

The small dot next to the IP shows the live connection: **green** = connected; **amber** = the live connection is blocked, so the page updates itself every 5 seconds instead (see Troubleshooting); **yellow** = connecting; **red** = offline.

| Column | Meaning |
|---|---|
| Health dot | **Green**: the name resolves and HTTP(S) responds. **Amber**: it resolves but nothing answers on HTTP(S) (normal for a host that does not run a web server). **Red**: it does not resolve. Grey: not checked yet. Checked every `HEALTH_CHECK_SECONDS`. |
| Domain / Subdomain / Description | What the job updates |
| Command | A masked preview of the request (the password shows as `********`), or your raw command |
| Schedule | The cron expression and a plain-English hint |
| Enabled | Toggle the job on or off |
| Next run | Live countdown |
| Last result | Status, message, whether DNS matches the live IP, the outcome of the last **Create at Namecheap** (✓, *not applied* or **failed** with the reason), and **no DDNS password** when the job has nothing to sign in with |
| Actions | Run now, **Create at Namecheap** (cloud icon, red after a failure: click it to retry), Edit, Delete, and a link to this job's activity |

## 5. Adding and editing jobs

Click **Add entry** and fill in:

- **Domain**: pick it from the list. The list holds the domains saved under **Settings → Domains**. For a new one choose **+ Add domain…**, type the domain and its Dynamic DNS password (section 3.1) and click **Save domain**; it is then selected.
- **Subdomain (host)**: for example `home`, or `@` for the bare domain. Each host can have only one job: if the subdomain already has one on that domain, the form says so right away and won't save; edit the existing job instead.
- **Description**: optional note
- **Dynamic DNS password**: comes from the domain, so there is nothing to type. Tick **Use a different Dynamic DNS password for this job only** only if this job really needs another one; it is stored encrypted on the job and wins over the domain's. Untick it later to go back to the domain's password.
- **Schedule**: a 5-field cron expression. Presets are offered, and the form shows the next three run times. Examples:
  - `*/30 * * * *` every 30 minutes (the default for new jobs)
  - `*/5 * * * *` every 5 minutes
  - `0 * * * *` every hour
  - `0 */6 * * *` every 6 hours
- **Enabled**
- **Also create this subdomain at Namecheap**: runs the API flow in section 6 (needs API access). If that step fails (API not set up, IP not whitelisted, wrong key, …) the job is still saved and a **Namecheap step failed** box shows the reason with **Retry** and **Open settings**. The failure also stays on the job's row and in Activity, and the cloud button on the row retries it any time.

### Domains and their Dynamic DNS passwords

**Settings → Domains** lists every saved domain, when its password was last changed and how many jobs use it. Add one with **Domain** + **Dynamic DNS password** → **Add domain**. **Replace** stores a new password (for example after you regenerate it at Namecheap); all jobs of that domain pick it up on their next run. **Remove** deletes the saved password; jobs that relied on it fail until you add it again. Passwords are stored encrypted and are never shown again.

### Modes

**Structured (default, recommended).** CronDNS builds the request itself:

```
https://dynamicdns.park-your-domain.com/update?host=<subdomain>&domain=<domain>&password=<ddns password>&ip=<live ip>
```

It reads Namecheap's XML reply and marks the run as failed if `ErrCount` is not 0. No shell is involved, so nothing you type can be run as a command.

**Raw shell (opt-in).** You type a command and CronDNS runs it with `/bin/sh` inside the container, with a timeout (`SHELL_TIMEOUT_MS`) and capped output. It only appears when the server has `ALLOW_SHELL_COMMANDS=true`. `{{IP}}` in your command is replaced with the current live IP.

For example, a classic crontab line like this:

```bash
curl "https://dynamicdns.park-your-domain.com/update?host=subdomain&domain=domain&password=********&ip=`curl -s ifconfig.me/ip`"
```

works as a raw shell command (the container includes `curl`). The cleaner raw version uses the IP CronDNS already knows:

```bash
curl -s "https://dynamicdns.park-your-domain.com/update?host=subdomain&domain=domain&password=YOURPASS&ip={{IP}}"
```

The **structured equivalent** is just: Domain `domain`, Subdomain `subdomain`, DDNS password `YOURPASS`, Mode Structured. It does the same thing, keeps the password encrypted, and checks the reply properly.

> **Risk:** with `ALLOW_SHELL_COMMANDS=true`, anyone who gets admin access can run any command in the container. Raw commands are also stored as typed, so a password inside one is not masked the way the structured password field is. Use structured mode unless you really need something custom.

### Import and export (CSV)

Use **Export** and **Import** next to **Add entry** to move jobs in and out as a CSV file. This is handy for backups, for editing many jobs in a spreadsheet, or for moving to another CronDNS.

- **Export** lists every job with a checkbox (all ticked; **Select all** / **Select none**) and downloads the ticked ones. By default the DDNS passwords and shell commands are left out. Tick **Include DDNS passwords and shell commands** to include them; that needs your 2FA code, and the file then holds your passwords in plain text, so keep it safe.
- **Import:** pick a `.csv` file. CronDNS first shows what each row would do: **new**, **updated** (with the fields that change), **unchanged**, or an **error** with its line number. Rows with errors are skipped. If some jobs already exist, choose **Skip it (keep mine)** (the default) or **Replace it with the CSV row**. Each row also has a checkbox, so you can leave out any row. Enter your 2FA code and click **Import** to apply the ticked rows. **Download a template** gives you a file with the right columns.

Columns: `domain`, `subdomain` and `schedule` are required. `description`, `mode` (`structured` or `shell`), `enabled` (`true`/`false`), `ddns_password` and `raw_command` are optional. Rows are matched to existing jobs by domain + subdomain. A blank password or command keeps the one already stored, so you can re-import an export without secrets to change schedules or descriptions. New structured jobs need a `ddns_password`.

### Run now

The run button runs the job immediately (trigger `manual`) and shows the result. Every run is logged on the Activity screen with its trigger: schedule, manual or IP change.

## 6. Creating and deleting subdomains

These need API access (section 3.2).

**Create:** tick **Also create this subdomain at Namecheap** when adding a job. CronDNS reads the domain's records, adds an A record for the host pointing at the live IP, and shows the diff. Check that the only change is the added record, then confirm. A backup is saved and `setHosts` is called.

**Delete:** click Delete on a job. The confirmation box removes the job, its schedule and its stored password. **Every delete asks for a fresh 2FA code** from your authenticator app (a recovery code also works), even though you are logged in. A code you just used to log in is refused; wait for the next one. Tick **Also delete `sub.domain` from Namecheap** to remove the host's records too. You see a diff of what will be removed, and the 2FA code is asked on that screen instead. If the Namecheap step fails, **the job is kept** and the error is shown, so the app and Namecheap never get out of step.

## 7. Backups and restore

Every `setHosts` (create, delete or restore) first saves the domain's previous records as JSON in `crondns-data/backups/`. In Settings, under **Backups**, pick a domain to list its backups and click **Restore** to put that record set back. Like every change written to Namecheap, a restore asks for your 2FA code. The restore itself saves a backup first, so it can be undone too.

## 8. Activity screen

Open **Activity** in the header. It lists:

- Job runs, with status, duration, output and trigger
- IP changes
- Logins, failed logins and logouts
- Setup events
- Job create, edit and delete
- Namecheap DNS changes and restores, with the backup file
- Errors

Filter by type, level, job, text and date range. Results are paged, newest first. Turn on **Live tail** to see new events as they happen. **Export** downloads the current filtered view as CSV or JSON. Old events are deleted automatically, checked every hour. Two settings in `.env` control this:

- `LOG_RETENTION`: how long events are kept, as a number plus a unit: `d` days, `w` weeks, `m` months, `y` years (e.g. `30d`, `6m`, `1y`). The default is `30d`; `0` keeps events forever.
- `LOG_MAX_EVENTS`: the most events to keep; the oldest are deleted first. The default `0` means no limit.

When both are set, both apply. The older name `LOG_RETENTION_DAYS` still works if `LOG_RETENTION` is not set.

## 9. Metrics

The metrics panel updates every 2 seconds:

- **Container**: CPU, memory against its limit, network, process count, read from the container's cgroup.
- **Host**: CPU, cores, load, memory, swap, disks, network, uptime, hostname and OS, read from the host's `/proc` and `/sys`, which `docker-compose.yaml` mounts read-only at `/host/proc` and `/host/sys`.

Each column has one live graph. It shows **CPU** by default; click any tile or meter (Memory, Swap, Load, Net RX/TX, a disk, or PIDs for the container) to graph that one instead. Every metric keeps the last ~2 minutes of history, so switching shows its recent trend straight away. Cores and Uptime are not graphed.

When CronDNS runs outside Docker, a single **System** view is shown. On Docker Desktop (Windows/macOS) the "host" is Docker's Linux VM, not your PC.

## 10. Themes

Use the theme switcher in the header to choose dark or light mode, an accent (cyan, magenta, lime, amber, violet) or a custom colour. Your choice is saved to your account, so every browser you log in from uses it.

## 11. Maintenance

```bash
docker compose ps                      # status and health
docker compose logs -f crondns         # follow logs
docker compose pull && docker compose up -d --build   # update after git pull
docker compose restart crondns
docker compose down                    # stop (data stays in ./crondns-data)
```

**Back up** the `crondns-data/` folder (stop the container first for a clean copy):

```bash
# bash
docker compose stop crondns
tar czf crondns-backup-$(date +%F).tgz data
docker compose start crondns
```

```powershell
# PowerShell
docker compose stop crondns
Compress-Archive -Path data -DestinationPath "crondns-backup-$(Get-Date -Format yyyy-MM-dd).zip"
docker compose start crondns
```

If you let CronDNS generate its keys, `crondns-data/secrets.json` is part of that backup. Without it, stored API keys and DDNS passwords cannot be decrypted.

### Security notes

- **Keys:** unless `ENCRYPTION_KEY` and `SESSION_SECRET` are set in the environment, CronDNS generates them into `/data/secrets.json`, in the same folder as the encrypted data. Anyone with a copy of `crondns-data/` can then decrypt the stored API key and DDNS passwords. Set both in `.env` (or use Docker secrets) and keep them out of your `crondns-data/` backups.
- **Shell mode:** a raw shell command runs inside the container and can read `/data` and the host's `/proc` (mounted read-only at `/host/proc`). Keep `ALLOW_SHELL_COMMANDS=false` unless you really need it.
- **Data folder:** create `./crondns-data` before the first `docker compose up` and, on Linux, `sudo chown -R 1000:1000 crondns-data`, or the container crash-loops.
- **nginx on a non-443 port:** use `proxy_set_header Host $http_host;` (not `$host`, which drops the port) so WebSockets pass the same-origin check. The bundled `deploy/nginx.conf.example` does this.

## 12. Troubleshooting

| Symptom | Fix |
|---|---|
| After a redeploy you are asked for the deploy token, a new account and 2FA again | The container started with an empty data folder: your old one was not mounted or was deleted (deploy tools often wipe the checkout folder, including git-ignored folders such as `./crondns-data`). Keep the data outside the checkout: `HOST_DATA_DIR=/opt/crondns-data` (create it and `sudo chown -R 1000:1000` it). The log says at start whether it is using an existing database or created a new one, and the dashboard shows a red **Your data is not persistent** box when `/data` is not a mount. Setup is only ever asked while the database has no admin. |
| "Waiting for metrics…" never changes, or the dot next to the IP stays red/amber | The live WebSocket is being refused. The page now falls back to updating every 5 s (amber dot). To get live updates back: behind a reverse proxy, forward WebSockets (`Upgrade`/`Connection` headers, see deploy/) and set `TRUST_PROXY=true`; if the proxy changes the Host header, add your URL to `ALLOWED_ORIGINS` (e.g. `https://dns.example.com`). The server log says "WebSocket refused" with the Origin and Host it saw. |
| Container restarts, logs say "cannot write to its data folder" or mention `EACCES` on `/data` | Docker created `./crondns-data` as root. Run `docker compose down`, then `mkdir -p crondns-data && sudo chown -R 1000:1000 crondns-data`, then `docker compose up -d`. |
| Login seems to work but you land back on the login page | You are on plain `http://` with `COOKIE_SECURE=true`. Set it to `false`, or use HTTPS. |
| Everyone gets rate-limited at once behind a proxy | Set `TRUST_PROXY=true` |
| DDNS run fails with an auth error | Check the Dynamic DNS password (not your account password) and that Dynamic DNS is on for the domain |
| API calls fail with an IP / whitelist error | Add the current public IP to Namecheap's API whitelist and update Client IP in Settings |
| Raw shell option is missing | Set `ALLOW_SHELL_COMMANDS=true` and restart |
| Health dot is amber | The name resolves but no web server answers. That is fine for non-web hosts. |
| Host metrics are empty | Check the `/proc` and `/sys` mounts in `docker-compose.yaml` |
| Container exits with "ENCRYPTION_KEY does not match" | `ENCRYPTION_KEY` changed since setup (a new `.env`, or `secrets.json` lost). Put the original key back. If it is gone, run `docker compose run --rm crondns npm run reset-admin`, start again, then re-enter each job's DDNS password and the Namecheap API key. |
| Delete or Apply says "Invalid or already-used 2FA code" | Each code works once. Wait for the next code from your authenticator app. |
| `Bind for 0.0.0.0:NNNN failed: port is already allocated` | Another program or container already uses that host port. Pick a free one with `HOST_PORT` in `.env`. If the port in the error is not the one in your `.env`, your shell or deploy tool exports that variable and it wins over `.env`: check with `echo $HOST_PORT` (PowerShell: `$env:HOST_PORT`). |
| Deploy token not in logs | An admin already exists. Use the reset steps in section 2. |

## 13. Desktop app (failover)

If the hosted CronDNS goes down, your DNS records stop being updated and your subdomains stop following your IP. The desktop app is a second copy of CronDNS on your PC that keeps the schedules running.

1. Install the CronDNS desktop app (or run `npm run desktop` from the repo).
2. First start: copy the **setup token** from the dialog, create your admin account and set up 2FA, the same as section 1. It has its own account and its own data.
3. Bring your jobs over: on the hosted CronDNS use **Export** with **Include DDNS passwords and shell commands**, then **Import** that file in the desktop app. Delete the file afterwards, it holds your passwords.
4. Closing the window **hides** it to the tray icon; the schedules keep running. Right-click the tray icon to open it, open the data folder or log, turn on **Start with Windows**, or **Quit** (this stops the schedules).

**Both copies run their schedules.** If the PC and the server are on the same network, nothing goes wrong. If they are on different networks, they overwrite each other's IP, so quit the desktop app (or switch its jobs off) while the hosted copy is healthy. Full details, building the installer and where the data lives: [DESKTOP.md](DESKTOP.md).
