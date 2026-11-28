// Per-user UI preferences, saved on the server (GET/PUT /api/prefs) so they
// survive a refresh, a redeploy and a different browser.
//
// localStorage keeps a copy for an instant first paint (and so the theme can be
// applied before the page renders); the server copy wins once it has loaded.
//
//   await loadPrefs();            // once per page, before building widgets
//   getPref('jobs.pageSize', 10)
//   setPref('jobs.pageSize', 20)  // saved to the server shortly after
import { get, put } from './api.js';

const CACHE_KEY = 'crondns.prefs';
let prefs = readCache();
let pending = {};
let timer = null;
let loaded = null;

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' ? v : {};
    }
    return legacy();
  } catch {
    return {};
  }
}

// Settings saved by older versions under their own localStorage keys.
function legacy() {
  const out = {};
  const theme = JSON.parse(localStorage.getItem('crondns.theme') || 'null');
  if (theme && typeof theme === 'object') out.theme = theme;
  for (const k of ['crondns.jobsPageSize', 'crondns.activityPageSize']) {
    const n = Number(localStorage.getItem(k));
    if (n > 0) out[k] = n;
  }
  const live = localStorage.getItem('crondns.liveTail');
  if (live !== null) out['activity.liveTail'] = live !== '0';
  return out;
}

function writeCache() {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(prefs)); } catch { /* storage blocked */ }
}

/** Fetch the server copy (once). Never rejects: on failure the cached copy is used. */
export function loadPrefs() {
  if (!loaded) {
    loaded = get('/api/prefs')
      .then((server) => {
        const local = readCache();
        // First time on the server: keep what this browser already had.
        if (server && Object.keys(server).length === 0 && Object.keys(local).length) {
          pending = { ...local };
          flushSoon();
        } else if (server && typeof server === 'object') {
          const before = JSON.stringify(prefs);
          prefs = { ...server, ...pending };
          writeCache();
          // Widgets built from the cached copy re-read their settings.
          if (JSON.stringify(prefs) !== before) window.dispatchEvent(new CustomEvent('prefsloaded'));
        }
        return prefs;
      })
      .catch(() => prefs);
  }
  return loaded;
}

export function getPref(key, fallback) {
  return Object.prototype.hasOwnProperty.call(prefs, key) ? prefs[key] : fallback;
}

export function setPref(key, value) {
  if (JSON.stringify(prefs[key]) === JSON.stringify(value)) return;
  if (value === undefined || value === null) delete prefs[key];
  else prefs[key] = value;
  pending[key] = value ?? null;
  writeCache();
  flushSoon();
}

function flushSoon() {
  clearTimeout(timer);
  timer = setTimeout(flush, 600);
}

async function flush() {
  const patch = pending;
  pending = {};
  if (!Object.keys(patch).length) return;
  try {
    await put('/api/prefs', patch);
  } catch {
    // Keep it for the next change; the local copy still works meanwhile.
    pending = { ...patch, ...pending };
  }
}

// Don't lose a change made just before leaving the page.
window.addEventListener('pagehide', () => { if (Object.keys(pending).length) flush(); });
