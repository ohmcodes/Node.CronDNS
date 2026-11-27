// Activity screen: filtered, paged event log with live tail and export.
import { get, errorMessage } from './api.js';
import * as ws from './ws.js';
import { initLayout, onSettings } from './layout.js';
import { openSettings } from './settings.js';
import { html, raw, formatDateTime, fqdn } from './util.js';
import { toast } from './toast.js';

const TYPES = ['job.run', 'ip.change', 'auth.login', 'auth.fail', 'auth.logout', 'setup', 'job.create', 'job.update', 'job.delete', 'dns.sethosts', 'dns.restore', 'system', 'error'];
const LEVELS = ['info', 'warn', 'error'];
const FILTER_KEYS = ['type', 'level', 'jobId', 'q', 'from', 'to'];
const PAGE_SIZE = 50;

const form = document.getElementById('filters');
const tbody = document.querySelector('#events tbody');
const totalEl = document.getElementById('total');
const pageInfo = document.getElementById('page-info');
const prevBtn = document.getElementById('prev');
const nextBtn = document.getElementById('next');
const liveToggle = document.getElementById('live');
const exportCsv = document.getElementById('export-csv');
const exportJson = document.getElementById('export-json');

let page = 1;
let total = 0;
let jobNames = new Map();
const expanded = new Set();

const f = (n) => form.elements.namedItem(n);

// ---- populate selects ----
f('type').insertAdjacentHTML('beforeend', TYPES.map((t) => html`<option value="${t}">${t}</option>`).join(''));
f('level').insertAdjacentHTML('beforeend', LEVELS.map((l) => html`<option value="${l}">${l}</option>`).join(''));

// datetime-local <-> ISO (UTC) helpers
function localToIso(v) {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}
function isoToLocal(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function readFilters() {
  return {
    type: f('type').value,
    level: f('level').value,
    jobId: f('jobId').value,
    q: f('q').value.trim(),
    from: localToIso(f('from').value),
    to: localToIso(f('to').value),
  };
}

function writeFilters(filters) {
  f('type').value = filters.type || '';
  f('level').value = filters.level || '';
  f('jobId').value = filters.jobId || '';
  f('q').value = filters.q || '';
  f('from').value = isoToLocal(filters.from);
  f('to').value = isoToLocal(filters.to);
}

function filtersFromUrl() {
  const p = new URLSearchParams(location.search);
  const out = {};
  FILTER_KEYS.forEach((k) => { out[k] = p.get(k) || ''; });
  page = Math.max(1, parseInt(p.get('page') || '1', 10) || 1);
  return out;
}

function syncUrl(filters) {
  const p = new URLSearchParams();
  FILTER_KEYS.forEach((k) => { if (filters[k]) p.set(k, filters[k]); });
  if (page > 1) p.set('page', String(page));
  const qs = p.toString();
  history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`);
}

function updateExportLinks(filters) {
  const mk = (format) => {
    const p = new URLSearchParams({ format });
    FILTER_KEYS.forEach((k) => { if (filters[k]) p.set(k, filters[k]); });
    return `/api/events/export?${p.toString()}`;
  };
  exportCsv.href = mk('csv');
  exportJson.href = mk('json');
}

function jobLabel(jobId) {
  if (jobId === null || jobId === undefined || jobId === '') return '—';
  return jobNames.get(String(jobId)) || `#${jobId}`;
}

function rowHtml(ev, isNew = false) {
  const hasData = ev.data && typeof ev.data === 'object' && Object.keys(ev.data).length > 0;
  const open = expanded.has(String(ev.id));
  return html`
    <tr data-id="${ev.id}" class="${isNew ? 'live-new' : ''}">
      <td class="time-cell" data-label="Time" title="${ev.at}">${formatDateTime(ev.at)}</td>
      <td data-label="Level"><span class="badge ${ev.level}">${ev.level}</span></td>
      <td data-label="Type" class="mono">${ev.type}</td>
      <td data-label="Job">${raw(ev.jobId !== null && ev.jobId !== undefined
        ? html`<a href="/activity?jobId=${encodeURIComponent(ev.jobId)}">${jobLabel(ev.jobId)}</a>` : '—')}</td>
      <td data-label="Message" class="msg-cell">${ev.message || ''}</td>
      <td data-label="Data" class="json-cell">${raw(hasData
        ? html`<button type="button" class="btn btn-sm" data-act="json" aria-expanded="${open}">${open ? 'Hide' : 'JSON'}</button>
               <pre class="json-data ${open ? '' : 'hidden'}">${JSON.stringify(ev.data, null, 2)}</pre>`
        : '<span class="faint">—</span>')}</td>
    </tr>`;
}

function renderEmpty() {
  tbody.innerHTML = '<tr><td colspan="6" class="empty-state">No events match these filters.</td></tr>';
}

async function load() {
  const filters = readFilters();
  syncUrl(filters);
  updateExportLinks(filters);
  tbody.setAttribute('aria-busy', 'true');
  try {
    const r = await get('/api/events', { ...filters, page, pageSize: PAGE_SIZE });
    total = r.total || 0;
    const items = r.items || [];
    if (!items.length) renderEmpty();
    else tbody.innerHTML = items.map((e) => rowHtml(e)).join('');
    const pages = Math.max(1, Math.ceil(total / (r.pageSize || PAGE_SIZE)));
    totalEl.textContent = `${total} event${total === 1 ? '' : 's'}`;
    pageInfo.textContent = `Page ${r.page || page} of ${pages}`;
    prevBtn.disabled = page <= 1;
    nextBtn.disabled = page >= pages;
  } catch (err) {
    tbody.innerHTML = html`<tr><td colspan="6" class="empty-state error-text">${errorMessage(err)}</td></tr>`;
  } finally {
    tbody.removeAttribute('aria-busy');
  }
}

/** Does a live event match the active filters? */
function matches(ev, filters) {
  if (filters.type && ev.type !== filters.type) return false;
  if (filters.level && ev.level !== filters.level) return false;
  if (filters.jobId && String(ev.jobId) !== String(filters.jobId)) return false;
  if (filters.from && new Date(ev.at) < new Date(filters.from)) return false;
  if (filters.to && new Date(ev.at) > new Date(filters.to)) return false;
  if (filters.q) {
    const hay = `${ev.message || ''} ${ev.type} ${JSON.stringify(ev.data || {})}`.toLowerCase();
    if (!hay.includes(filters.q.toLowerCase())) return false;
  }
  return true;
}

ws.on('event', (ev) => {
  if (!ev || !liveToggle.checked || page !== 1) return;
  if (!matches(ev, readFilters())) return;
  if (tbody.querySelector(`tr[data-id="${CSS.escape(String(ev.id))}"]`)) return;
  const empty = tbody.querySelector('.empty-state');
  if (empty) empty.closest('tr').remove();
  tbody.insertAdjacentHTML('afterbegin', rowHtml(ev, true));
  total += 1;
  totalEl.textContent = `${total} event${total === 1 ? '' : 's'}`;
  // Keep the page bounded.
  const rows = tbody.querySelectorAll('tr[data-id]');
  for (let i = PAGE_SIZE; i < rows.length; i++) rows[i].remove();
});

// Keep job names fresh (job created/renamed while watching).
ws.on('jobs', (list) => {
  if (!Array.isArray(list)) return;
  jobNames = new Map(list.map((j) => [String(j.id), fqdn(j.subdomain, j.domain)]));
});

tbody.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act="json"]');
  if (!btn) return;
  const tr = btn.closest('tr');
  const pre = tr.querySelector('.json-data');
  const open = pre.classList.toggle('hidden') === false;
  btn.textContent = open ? 'Hide' : 'JSON';
  btn.setAttribute('aria-expanded', String(open));
  if (open) expanded.add(tr.dataset.id); else expanded.delete(tr.dataset.id);
});

form.addEventListener('submit', (e) => { e.preventDefault(); page = 1; load(); });
document.getElementById('reset').addEventListener('click', () => {
  writeFilters({});
  page = 1;
  load();
});
prevBtn.addEventListener('click', () => { if (page > 1) { page -= 1; load(); } });
nextBtn.addEventListener('click', () => { page += 1; load(); });
f('type').addEventListener('change', () => { page = 1; load(); });
f('level').addEventListener('change', () => { page = 1; load(); });
f('jobId').addEventListener('change', () => { page = 1; load(); });
liveToggle.addEventListener('change', () => {
  try { localStorage.setItem('crondns.liveTail', liveToggle.checked ? '1' : '0'); } catch { /* ignore */ }
  if (liveToggle.checked && page !== 1) { page = 1; load(); }
});
window.addEventListener('popstate', () => { writeFilters(filtersFromUrl()); load(); });

onSettings(() => openSettings());

(async function main() {
  try { liveToggle.checked = localStorage.getItem('crondns.liveTail') !== '0'; } catch { liveToggle.checked = true; }
  initLayout('activity');
  const initial = filtersFromUrl();
  try {
    const jobs = await get('/api/jobs');
    jobNames = new Map((jobs || []).map((j) => [String(j.id), fqdn(j.subdomain, j.domain)]));
    f('jobId').insertAdjacentHTML('beforeend', (jobs || []).map((j) => html`<option value="${j.id}">${fqdn(j.subdomain, j.domain)}</option>`).join(''));
  } catch (err) {
    toast(`Could not load jobs: ${errorMessage(err)}`, { type: 'error' });
  }
  // A jobId from the URL whose job no longer exists still filters correctly.
  if (initial.jobId && !f('jobId').querySelector(`option[value="${CSS.escape(initial.jobId)}"]`)) {
    f('jobId').insertAdjacentHTML('beforeend', html`<option value="${initial.jobId}">#${initial.jobId} (deleted)</option>`);
  }
  writeFilters(initial);
  load();
})();
