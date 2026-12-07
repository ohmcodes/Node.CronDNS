// CronDNS desktop app (Electron).
//
// A standalone copy of CronDNS for your PC: the same server code runs as a child
// process (Electron's own Node, so no separate Node install), listening on
// 127.0.0.1 only, with its own data folder. The window shows the normal dashboard.
// Closing the window hides it to the tray, because the point is to keep the
// Dynamic DNS schedules running; "Quit CronDNS" in the tray menu stops them.
//
// Use it as a failover for the hosted CronDNS: import your jobs once (Export CSV
// on the server, Import CSV here). Both copies run their schedules, so use it on
// the same network as the server, or pause one of them (see docs/DESKTOP.md).
//
//   npm run desktop          run it from the repo
//   npm run desktop:smoke    start, check the server answers, exit (no window)
//   npm run desktop:dist     build a Windows installer (electron-builder)
import { app, BrowserWindow, Tray, Menu, shell, dialog, clipboard, nativeImage } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPort, waitForHealth, tailFile, rotateIfLarge } from './lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SMOKE = process.argv.includes('--smoke');
const START_HIDDEN = process.argv.includes('--hidden');
const PREFERRED_PORT = Number(process.env.CRONDNS_DESKTOP_PORT) || 3016;

// Tests and smoke runs point at a throwaway data folder instead of the real one.
if (process.env.CRONDNS_DESKTOP_DATA) app.setPath('userData', path.resolve(process.env.CRONDNS_DESKTOP_DATA));
app.setName('CronDNS');

let win = null;
let tray = null;
let child = null;
let baseUrl = null;
let setupToken = null;
let quitting = false;
let restarts = [];
let balloonShown = false;

const dataDir = () => path.join(app.getPath('userData'), 'data');
const logFile = () => path.join(app.getPath('userData'), 'logs', 'server.log');
const asset = (name) => path.join(ROOT, 'assets', name);

if (!SMOKE && !app.requestSingleInstanceLock()) {
  // Already running: the first instance gets a 'second-instance' event and shows itself.
  app.quit();
}

// ------------------------------------------------------------------ server

function startServer(port) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.mkdirSync(path.dirname(logFile()), { recursive: true });
  rotateIfLarge(logFile());
  const log = fs.createWriteStream(logFile(), { flags: 'a' });
  log.write(`\n--- ${new Date().toISOString()} starting server on 127.0.0.1:${port} ---\n`);

  const proc = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    // cwd is the user data folder so a stray .env in the repo is never picked up.
    cwd: app.getPath('userData'),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1', // run Electron's bundled Node, not the GUI
      NODE_ENV: 'production',
      CRONDNS_DESKTOP: '1',
      DATA_DIR: dataDir(),
      PORT: String(port),
      BIND_HOST: '127.0.0.1',
      SETUP_TOKEN: setupToken,
      COOKIE_SECURE: 'false',
      TRUST_PROXY: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  proc.stdout.pipe(log, { end: false });
  proc.stderr.pipe(log, { end: false });
  proc.on('exit', (code, signal) => {
    log.write(`--- server exited (code ${code}, signal ${signal}) ---\n`);
    log.end();
    if (proc === child) child = null;
    if (!quitting) onServerCrash(code);
  });
  return proc;
}

// Restart a crashed server, but give up if it keeps dying (e.g. unreadable data).
async function onServerCrash(code) {
  const now = Date.now();
  restarts = restarts.filter((t) => now - t < 60000);
  restarts.push(now);
  if (restarts.length > 3) {
    dialog.showErrorBox('CronDNS stopped', `The CronDNS server keeps stopping (exit code ${code}).\n\n${tailFile(logFile(), 1500)}`);
    app.quit();
    return;
  }
  const port = Number(new URL(baseUrl).port);
  child = startServer(port);
  await waitForHealth(`${baseUrl}/healthz`, { isAlive: () => !!child });
}

function stopServer() {
  return new Promise((resolve) => {
    if (!child) return resolve();
    const proc = child;
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 4000);
    proc.once('exit', () => { clearTimeout(timer); resolve(); });
    try { proc.kill(); } catch { resolve(); }
  });
}

// ------------------------------------------------------------------ window + tray

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 380,
    minHeight: 500,
    show: !START_HIDDEN,
    backgroundColor: '#0a0e17',
    title: 'CronDNS',
    icon: asset('icon.png'),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadURL(baseUrl);

  // Only ever show the local dashboard; links elsewhere open in the real browser.
  const origin = new URL(baseUrl).origin;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin !== origin) {
      e.preventDefault();
      if (/^https:\/\//i.test(url)) shell.openExternal(url);
    }
  });

  // Closing hides to the tray: the schedules must keep running.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (tray && !balloonShown && process.platform === 'win32') {
      balloonShown = true;
      tray.displayBalloon({ title: 'CronDNS is still running', content: 'Your schedules keep running. Use the tray icon to open it or quit.' });
    }
  });
  win.on('closed', () => { win = null; });
}

function buildTray() {
  tray = new Tray(nativeImage.createFromPath(asset('tray.png')));
  tray.setToolTip('CronDNS: schedules running');
  tray.on('click', showWindow);
  const canAutostart = app.isPackaged;
  const refresh = () => {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open CronDNS', click: showWindow },
      { type: 'separator' },
      { label: 'Open data folder', click: () => shell.openPath(dataDir()) },
      { label: 'Open server log', click: () => shell.openPath(logFile()) },
      {
        label: 'Start with Windows',
        type: 'checkbox',
        enabled: canAutostart,
        checked: canAutostart && app.getLoginItemSettings().openAtLogin,
        click: (item) => {
          app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] });
          refresh();
        },
      },
      { type: 'separator' },
      { label: 'Quit CronDNS (stops schedules)', click: () => app.quit() },
    ]));
  };
  refresh();
}

// First run: there is no admin yet, so the setup screen asks for a token. This
// instance made one up (it is also valid only on 127.0.0.1); show it.
async function showSetupTokenIfNeeded() {
  try {
    const res = await fetch(`${baseUrl}/api/setup/status`);
    const { needsSetup } = await res.json();
    if (!needsSetup) return;
    const choice = await dialog.showMessageBox(win || undefined, {
      type: 'info',
      title: 'CronDNS first-run setup',
      message: 'Welcome to CronDNS',
      detail:
        `Create your admin account in the window. When asked for the deploy token, enter:\n\n${setupToken}\n\n` +
        'Then scan the 2FA QR code. The token changes every time the app starts.',
      buttons: ['Copy token', 'OK'],
      defaultId: 0,
    });
    if (choice.response === 0) clipboard.writeText(setupToken);
  } catch {
    /* the window will show the error */
  }
}

// ------------------------------------------------------------------ lifecycle

app.on('second-instance', showWindow);
app.on('window-all-closed', () => { /* stay in the tray */ });
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', (e) => {
  if (!child) return;
  e.preventDefault();
  stopServer().then(() => app.exit(0));
});

app.whenReady().then(async () => {
  if (!SMOKE && !app.hasSingleInstanceLock()) return;
  Menu.setApplicationMenu(null);
  setupToken = crypto.randomBytes(12).toString('hex');
  const port = await findPort(PREFERRED_PORT);
  baseUrl = `http://127.0.0.1:${port}`;
  child = startServer(port);

  const up = await waitForHealth(`${baseUrl}/healthz`, { isAlive: () => !!child });
  if (!up) {
    const msg = `The CronDNS server did not start.\n\n${tailFile(logFile(), 1500)}`;
    if (SMOKE) { console.error(`SMOKE_FAIL ${msg}`); quitting = true; await stopServer(); app.exit(1); return; }
    dialog.showErrorBox('CronDNS could not start', msg);
    quitting = true;
    await stopServer();
    app.exit(1);
    return;
  }

  if (SMOKE) {
    const status = await (await fetch(`${baseUrl}/api/setup/status`)).json();
    console.log(`SMOKE_OK ${JSON.stringify({ port, needsSetup: status.needsSetup, node: process.versions.node, electron: process.versions.electron })}`);
    quitting = true;
    await stopServer();
    app.exit(0);
    return;
  }

  buildTray();
  createWindow();
  if (!START_HIDDEN) showSetupTokenIfNeeded();
});
