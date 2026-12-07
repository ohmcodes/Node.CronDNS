// Shared header + footer for the logged-in screens (dashboard, activity).
// Also owns the live IP + meta stores and starts the WebSocket connection.
import { get, post, errorMessage } from './api.js';
import * as ws from './ws.js';
import { el, html, raw, icons, createStore, formatDuration } from './util.js';
import { PRESETS, getTheme, toggleMode, setAccent } from './theme.js';
import { toast } from './toast.js';
import { loadPrefs } from './prefs.js';

/** Live public IP: { ip, changedAt, checkedAt, history } */
export const ipStore = createStore(null);
/** /api/meta: { version, startedAt, uptimeSec, inDocker, allowShell, nodeVersion } */
export const metaStore = createStore(null);

let settingsHandler = null;
/** Pages register what the gear button does. */
export function onSettings(fn) { settingsHandler = fn; }

function setIp(data) {
  if (!data || !data.ip) return;
  const prev = ipStore.get();
  ipStore.set(data);
  if (prev && prev.ip && prev.ip !== data.ip) {
    toast(`Public IP changed: ${prev.ip} → ${data.ip}`, { type: 'warn' });
  }
}

function renderHeader(active) {
  const header = document.getElementById('app-header');
  if (!header) return;
  header.className = 'app-header';
  const t = getTheme();
  header.innerHTML = html`
    <div class="container">
      <a class="brand" href="/" aria-label="CronDNS home">
        <img src="/assets/logo.svg" alt="" width="32" height="32">
        <span>Cron<b>DNS</b></span>
      </a>
      <nav class="nav" aria-label="Main">
        <a href="/" ${raw(active === 'dashboard' ? 'aria-current="page"' : '')}>Dashboard</a>
        <a href="/activity" ${raw(active === 'activity' ? 'aria-current="page"' : '')}>Activity</a>
      </nav>
      <div class="header-spacer"></div>
      <div class="header-tools">
        <span class="ip-pill" id="ip-pill" title="Live public IP" aria-live="polite">
          <span class="pulse" aria-hidden="true"></span>
          <span class="ip-label">IP</span>
          <span id="ip-pill-value">…</span>
        </span>
        <span class="ws-dot" id="ws-dot" role="img" aria-label="Live connection: connecting" title="Live connection"></span>
        <div class="popover-anchor">
          <button class="icon-btn" id="theme-btn" type="button" aria-haspopup="true" aria-expanded="false" aria-controls="theme-pop" aria-label="Theme settings">${raw(icons.palette)}</button>
          <div class="popover hidden" id="theme-pop" role="group" aria-label="Theme">
            <div class="label">Mode</div>
            <button class="btn btn-sm" id="mode-toggle" type="button" aria-pressed="${t.mode === 'light'}">
              <span id="mode-icon">${raw(t.mode === 'light' ? icons.sun : icons.moon)}</span>
              <span id="mode-label">${t.mode === 'light' ? 'Light' : 'Dark'}</span>
            </button>
            <div class="label">Accent</div>
            <div class="swatches" id="swatches">
              ${raw(Object.entries(PRESETS).map(([name, hex]) => html`<button type="button" class="swatch ${name}" data-hex="${hex}" aria-label="${name} accent" aria-pressed="false" title="${name}"></button>`).join(''))}
              <label class="sr-only" for="accent-custom">Custom accent colour</label>
              <input type="color" id="accent-custom" value="${t.accent}" title="Custom colour">
            </div>
          </div>
        </div>
        <button class="icon-btn" id="settings-btn" type="button" aria-label="Settings" title="Settings">${raw(icons.gear)}</button>
        <button class="icon-btn" id="logout-btn" type="button" aria-label="Log out" title="Log out">${raw(icons.logout)}</button>
      </div>
    </div>`;

  // --- Theme popover ---
  const btn = header.querySelector('#theme-btn');
  const pop = header.querySelector('#theme-pop');
  const setOpen = (open) => {
    pop.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', String(open));
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(pop.classList.contains('hidden')); });
  document.addEventListener('click', (e) => { if (!pop.contains(e.target) && e.target !== btn) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.classList.contains('hidden')) { setOpen(false); btn.focus(); } });

  const syncThemeUi = () => {
    const cur = getTheme();
    header.querySelector('#mode-icon').innerHTML = cur.mode === 'light' ? icons.sun : icons.moon;
    header.querySelector('#mode-label').textContent = cur.mode === 'light' ? 'Light' : 'Dark';
    header.querySelector('#mode-toggle').setAttribute('aria-pressed', String(cur.mode === 'light'));
    header.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-pressed', String(s.dataset.hex === cur.accent)));
    header.querySelector('#accent-custom').value = cur.accent;
  };
  header.querySelector('#mode-toggle').addEventListener('click', toggleMode);
  header.querySelectorAll('.swatch').forEach((s) => s.addEventListener('click', () => setAccent(s.dataset.hex)));
  header.querySelector('#accent-custom').addEventListener('input', (e) => setAccent(e.target.value));
  window.addEventListener('themechange', syncThemeUi);
  syncThemeUi();

  // --- Settings + logout ---
  header.querySelector('#settings-btn').addEventListener('click', () => {
    if (settingsHandler) settingsHandler();
  });
  header.querySelector('#logout-btn').addEventListener('click', async () => {
    try { await post('/api/auth/logout', {}); } catch (err) { console.warn(errorMessage(err)); }
    location.assign('/login');
  });

  // --- Live IP pill ---
  const pill = header.querySelector('#ip-pill');
  const val = header.querySelector('#ip-pill-value');
  let lastIp = null;
  ipStore.subscribe((d) => {
    if (!d || !d.ip) return;
    val.textContent = d.ip;
    pill.title = `Live public IP — checked ${d.checkedAt ? new Date(d.checkedAt).toLocaleTimeString() : '—'}`;
    if (lastIp && lastIp !== d.ip) {
      pill.classList.remove('flash');
      void pill.offsetWidth; // restart animation
      pill.classList.add('flash');
    }
    lastIp = d.ip;
  });

  // --- Live-connection dot ---
  // green = WebSocket connected; amber = WebSocket unavailable, updating by polling
  // every few seconds instead; yellow = connecting; red = offline.
  const dot = header.querySelector('#ws-dot');
  const showDot = () => {
    const state = ws.getState();
    let key = state;
    let label;
    if (state === 'open') label = 'Live connection: connected';
    else if (polling.active && polling.ok) {
      key = 'polling';
      label = 'Live connection unavailable, updating every 5 s instead. Usually a reverse proxy without WebSocket support, or TRUST_PROXY / ALLOWED_ORIGINS not set (see the server log).';
    } else if (state === 'connecting') label = 'Live connection: connecting';
    else label = 'Live connection: disconnected, retrying';
    dot.dataset.state = key;
    dot.setAttribute('aria-label', label);
    dot.title = label;
  };
  polling.onChange = showDot;
  ws.onStatus((state) => {
    if (state === 'open') stopPolling();
    else schedulePolling();
    showDot();
  });
}

// ---- REST polling fallback ------------------------------------------------
// The dashboard normally gets the IP, jobs and metrics pushed over the WebSocket.
// If that can't connect (proxy without WebSocket support, Origin/Host mismatch,
// corporate firewall), poll the same data over plain HTTP so nothing looks stuck.
const POLL_MS = 5000;
const polling = { active: false, ok: false, timer: null, wait: null, ticks: 0, onChange: null };

function schedulePolling() {
  if (polling.active || polling.wait) return;
  polling.wait = setTimeout(() => {
    polling.wait = null;
    if (ws.getState() !== 'open') startPolling();
  }, POLL_MS);
}

function startPolling() {
  polling.active = true;
  const tick = async () => {
    const calls = [get('/api/ip').then(setIp)];
    if (ws.hasHandlers('metrics')) calls.push(get('/api/metrics').then((m) => ws.emitLocal('metrics', m)));
    // Jobs change less often; every third tick is plenty.
    if (ws.hasHandlers('jobs') && polling.ticks % 3 === 0) calls.push(get('/api/jobs').then((j) => ws.emitLocal('jobs', j)));
    polling.ticks += 1;
    const results = await Promise.allSettled(calls);
    polling.ok = results.some((r) => r.status === 'fulfilled');
    polling.onChange?.();
  };
  tick();
  polling.timer = setInterval(tick, POLL_MS);
}

function stopPolling() {
  clearTimeout(polling.wait);
  polling.wait = null;
  clearInterval(polling.timer);
  polling.timer = null;
  polling.active = false;
  polling.ok = false;
}

// A visible warning when the data folder is not persistent (see libs/storage.js).
function renderStorageWarning(meta) {
  const warning = meta?.storage?.warning;
  const main = document.getElementById('main');
  if (!warning || !main || document.getElementById('storage-warning')) return;
  const box = el('div', { class: 'callout err storage-warning', id: 'storage-warning', role: 'alert' });
  box.innerHTML = html`<b>Your data is not persistent.</b> ${warning}`;
  main.prepend(box);
}

function renderFooter() {
  const footer = document.getElementById('app-footer');
  if (!footer) return;
  footer.className = 'app-footer';
  footer.innerHTML = html`
    <div class="container">
      <span>CronDNS <span class="mono" id="f-version">—</span></span>
      <span>Uptime <span class="mono" id="f-uptime">—</span></span>
      <span>Node <span class="mono" id="f-node">—</span></span>
      <span class="badge muted" id="f-env">—</span>
      <span class="sep"></span>
      <a href="https://github.com/ohmcodes/Node.CronDNS" target="_blank" rel="noopener noreferrer" id="f-github">GitHub</a>
    </div>`;

  let base = null; // { uptimeSec, at }
  metaStore.subscribe((m) => {
    if (!m) return;
    footer.querySelector('#f-version').textContent = m.version ? `v${String(m.version).replace(/^v/, '')}` : '—';
    footer.querySelector('#f-node').textContent = m.nodeVersion || '—';
    const env = footer.querySelector('#f-env');
    env.textContent = m.inDocker ? 'Docker' : m.desktop ? 'Desktop' : 'Bare metal';
    env.className = `badge ${m.inDocker || m.desktop ? 'info' : 'muted'}`;
    base = { uptimeSec: Number(m.uptimeSec) || 0, at: Date.now() };
  });
  const tick = () => {
    if (!base) return;
    const up = base.uptimeSec + (Date.now() - base.at) / 1000;
    footer.querySelector('#f-uptime').textContent = formatDuration(up);
  };
  setInterval(tick, 1000);
}

/**
 * Initialise shared chrome. Call once per logged-in page.
 * @param {'dashboard'|'activity'} active
 */
export async function initLayout(active) {
  loadPrefs(); // theme etc. follow the server copy once it arrives
  renderHeader(active);
  renderFooter();

  ws.on('hello', (d) => {
    // hello.ip is the GET /api/ip shape; tolerate a bare string too.
    if (d && d.ip) setIp(typeof d.ip === 'string' ? { ip: d.ip } : d.ip);
    if (d && d.meta) metaStore.set(d.meta);
  });
  ws.on('ip', setIp);
  ws.connect();

  const [meta, ip] = await Promise.allSettled([get('/api/meta'), get('/api/ip')]);
  if (meta.status === 'fulfilled') {
    metaStore.set(meta.value);
    renderStorageWarning(meta.value);
  }
  if (ip.status === 'fulfilled' && !ipStore.get()) setIp(ip.value);
  return { meta: meta.status === 'fulfilled' ? meta.value : null };
}
