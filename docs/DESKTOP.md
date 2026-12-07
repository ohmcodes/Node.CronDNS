# CronDNS desktop app (Electron)

A standalone copy of CronDNS that runs on your PC. Use it as a **failover**: if the hosted CronDNS (your server or VM) is down, the desktop app keeps your Dynamic DNS schedules running.

## What it is

- The same CronDNS (same dashboard, same jobs, same 2FA login) running inside Electron. It has **its own data**, separate from the hosted copy, in `%APPDATA%\CronDNS\data` on Windows.
- It listens on **127.0.0.1 only** (default port 3016, or the next free one), so nothing on your network can reach it.
- It lives in the **system tray**. Closing the window only hides it, because the schedules must keep running. Use the tray icon: **Open CronDNS**, **Open data folder**, **Open server log**, **Start with Windows**, **Quit CronDNS (stops schedules)**.
- Only one copy can run at a time; starting it again just brings the window to the front.

## Setting it up (once)

1. Install it (see *Building* below) or run it from the repo with `npm run desktop`.
2. On first start a dialog shows a **setup token** (the same first-run flow as the hosted copy: token, then admin account, then 2FA). Press **Copy token**, paste it in the window, choose a username and password, scan the QR code with your authenticator app, and save the recovery codes. The token changes on every start and only works until setup is done.
3. Bring your jobs over:
   - On the hosted CronDNS: **Export**, tick the jobs, tick **Include DDNS passwords and shell commands** (needs your 2FA code), download the CSV.
   - In the desktop app: **Import**, pick the file. If the file also holds shell commands, they only import when `ALLOW_SHELL_COMMANDS` is on.
4. Optional: in the tray menu turn on **Start with Windows**, so it is already running when you need it (installed app only).

Keep the CSV safe: it holds your DDNS passwords in plain text. Delete it after importing.

## Both copies run their schedules

You chose "always run": the desktop app runs its jobs whenever it is open, even while the hosted copy is also running. What that means in practice:

- **PC and server on the same network (same public IP):** harmless. Both send the same IP, so Namecheap just receives it twice.
- **Different networks (different public IPs):** they overwrite each other's IP on every run, and your records flip between the two. In that case only run one of them: use **Quit CronDNS** in the tray (or just close the app from the tray) while the hosted copy is healthy, or switch the jobs off with their **Enabled** switch.
- The **IP change trigger** also applies: when the PC's public IP changes, all enabled jobs run straight away.

## Where things are

| What | Where |
|---|---|
| Data (database, keys, backups) | `%APPDATA%\CronDNS\data` (tray: **Open data folder**) |
| Server log | `%APPDATA%\CronDNS\logs\server.log` (tray: **Open server log**) |
| Keys | `secrets.json` inside the data folder, created on first start. Anyone who can read your Windows profile can read it, so treat the PC like the server. |

Back up the data folder like the hosted one. If the server keeps crashing (for example an unreadable data folder), the app shows a dialog with the end of the log.

## Building

Needs Node 24+ and Windows.

```powershell
npm install
npm run desktop           # run from the repo (window + tray)
npm run desktop:smoke     # start the server inside Electron, check it answers, exit
npm run desktop:dist      # Windows installer + portable exe in dist-desktop/
npm run desktop:icons     # regenerate assets/icon.png and assets/tray.png
```

`desktop:dist` uses electron-builder (downloaded on demand by `npx`, it is not a project dependency). The installer is **not code-signed**, so Windows SmartScreen shows a warning the first time. Builds are about 370 MB unpacked because they include Electron.

Run it against a throwaway folder when testing, so it never touches your real data:

```powershell
$env:CRONDNS_DESKTOP_DATA = "$env:TEMP\crondns-test"; $env:CRONDNS_DESKTOP_PORT = "18096"; npm run desktop
```

## How it works (for developers)

- `electron/main.js` starts `server/index.js` as a **child process using Electron's own Node** (`ELECTRON_RUN_AS_NODE=1`; Electron 45 ships Node 24 with `node:sqlite`), with `DATA_DIR` in the user data folder, `BIND_HOST=127.0.0.1` and a random `SETUP_TOKEN`. The child's working directory is the user data folder so a stray `.env` in the repo is never read.
- The window loads `http://127.0.0.1:<port>` with `contextIsolation` and `sandbox` on and no Node integration; navigation to other origins is blocked (https links open in your browser).
- A crashed server is restarted; more than 3 crashes in a minute shows an error and quits.
- `electron/lib.js` holds the parts that don't need Electron (`findPort`, `waitForHealth`, `tailFile`, `rotateIfLarge`) and is covered by `test/desktop.test.js`.
- The server itself only gained two settings: `BIND_HOST` (listen on one interface) and `CRONDNS_DESKTOP` (shows a "Desktop" badge in the footer).
