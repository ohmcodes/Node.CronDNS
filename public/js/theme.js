// Theme state: dark/light mode + accent colour. Saved as the user preference
// "theme" on the server (prefs.js) and mirrored in localStorage for first paint.
// public/js/theme-early.js applies the saved theme before first paint; this module
// owns changes afterwards and fires a 'themechange' event on window.

import { getPref, setPref } from './prefs.js';

const KEY = 'crondns.theme';

export const PRESETS = {
  cyan: '#00e5ff',
  magenta: '#ff2bd6',
  lime: '#a3ff12',
  amber: '#ffb020',
  violet: '#8b5cf6',
};

const DEFAULT = { mode: 'dark', accent: PRESETS.cyan };

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (v && typeof v === 'object') return { ...DEFAULT, ...v };
  } catch { /* storage blocked or corrupt */ }
  return { ...DEFAULT };
}

function save(t, { remote = true } = {}) {
  try { localStorage.setItem(KEY, JSON.stringify(t)); } catch { /* ignore */ }
  if (remote) setPref('theme', { mode: t.mode, accent: t.accent });
}

// The server copy wins once preferences have loaded (another browser may have changed it).
window.addEventListener('prefsloaded', () => {
  const t = getPref('theme', null);
  if (!t || typeof t !== 'object') return;
  const next = { ...DEFAULT, ...t };
  if (next.mode === current.mode && next.accent === current.accent) return;
  current = next;
  save(current, { remote: false });
  apply();
});

let current = load();

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  const hue = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue(p, q, h + 1 / 3), hue(p, q, h), hue(p, q, h - 1 / 3)].map((x) => Math.round(x * 255));
}

/** Secondary series colour: accent hue rotated 140deg. */
export function secondaryOf(hex) {
  const rgb = hexToRgb(hex) || hexToRgb(DEFAULT.accent);
  const [h, s, l] = rgbToHsl(...rgb);
  return hslToRgb((h + 140 / 360) % 1, s, l);
}

export function apply(t = current) {
  const root = document.documentElement;
  root.setAttribute('data-theme', t.mode === 'light' ? 'light' : 'dark');
  const rgb = hexToRgb(t.accent) || hexToRgb(DEFAULT.accent);
  const hex = hexToRgb(t.accent) ? t.accent : DEFAULT.accent;
  const rgb2 = secondaryOf(hex);
  root.style.setProperty('--accent', hex);
  root.style.setProperty('--accent-rgb', rgb.join(', '));
  root.style.setProperty('--accent-2', `rgb(${rgb2.join(', ')})`);
  root.style.setProperty('--accent-2-rgb', rgb2.join(', '));
  window.dispatchEvent(new CustomEvent('themechange', { detail: { ...t } }));
}

export function getTheme() { return { ...current }; }

export function setMode(mode) {
  current = { ...current, mode: mode === 'light' ? 'light' : 'dark' };
  save(current);
  apply();
}

export function toggleMode() { setMode(current.mode === 'light' ? 'dark' : 'light'); }

export function setAccent(hex) {
  if (!hexToRgb(hex)) return;
  current = { ...current, accent: hex.toLowerCase() };
  save(current);
  apply();
}

/** Resolved colours for canvas-based widgets (Chart.js). */
export function chartColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name) => cs.getPropertyValue(name).trim();
  return {
    accent: v('--accent'),
    accentRgb: v('--accent-rgb'),
    accent2: v('--accent-2'),
    accent2Rgb: v('--accent-2-rgb'),
    text: v('--text'),
    textDim: v('--text-dim'),
    line: v('--line'),
    font: v('--font-mono'),
    panel: v('--panel-strong'),
  };
}
