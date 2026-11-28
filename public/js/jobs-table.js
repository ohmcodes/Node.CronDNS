// Jobs table: health dots, live countdowns, enable toggles, run/edit/delete actions,
// sortable headers, drag-and-drop row order, column visibility and paging.
// Sorting, hidden columns and page size are user preferences (prefs.js).
import { get, post, put, patch, errorMessage } from './api.js';
import { getPref, setPref } from './prefs.js';
import { el, html, raw, icons, formatCountdown, formatDateTime, timeAgo, fqdn } from './util.js';
import { toast } from './toast.js';
import { createPager } from './pager.js';

const describeCache = new Map(); // expr -> description | Promise

function healthTip(job) {
  const h = job.health || {};
  const lines = [
    `Health: ${h.status || 'unknown'}`,
    `Resolved IP: ${h.resolvedIp || '—'}`,
    `HTTP status: ${h.httpStatus ?? '—'}`,
    `Checked: ${h.checkedAt ? formatDateTime(h.checkedAt) : 'never'}`,
  ];
  return lines.join('\n');
}

// Outcome of the last "create at Namecheap" for this job (job.dns), if any.
function namecheapBadge(job) {
  const d = job.dns;
  if (!d || !d.status) return '';
  const when = d.at ? ` (${formatDateTime(d.at)})` : '';
  if (d.status === 'ok') return html`<span class="badge muted" title="${d.message || ''}${when}">Namecheap ✓</span>`;
  if (d.status === 'pending') return html`<span class="badge warn" title="${d.message || ''}${when}">Namecheap: not applied</span>`;
  return html`<span class="badge error" title="${d.message || ''}${when}">Namecheap failed</span>
    <span class="sub error-text nc-error" title="${d.message || ''}">${d.message || ''}</span>`;
}

// Why a structured job can't run: no password on the job and none saved for its domain.
function passwordWarning(job) {
  if (job.mode !== 'structured' || job.passwordSource) return '';
  return html`<span class="badge error" title="Edit the job, or save a password for ${job.domain} in Settings → Domains">no DDNS password</span>`;
}

function lastResultCell(job, liveIp) {
  const lr = job.lastRun;
  const resolved = job.health && job.health.resolvedIp;
  let match = '';
  if (resolved && liveIp) {
    match = resolved === liveIp
      ? html`<span class="match yes" title="DNS resolves to the live IP">DNS ✓ ${resolved}</span>`
      : html`<span class="match no" title="DNS does not match the live IP ${liveIp}">DNS ≠ live (${resolved})</span>`;
  } else if (resolved) {
    match = html`<span class="match">DNS ${resolved}</span>`;
  }
  const extra = raw(namecheapBadge(job) + passwordWarning(job));
  if (!lr) return html`<div class="last-result"><span class="badge muted">never run</span>${raw(match)}${extra}</div>`;
  const ok = lr.status === 'ok';
  return html`<div class="last-result">
      <span class="badge ${ok ? 'ok' : 'error'}" title="${lr.message || ''}">${ok ? 'ok' : 'error'}</span>
      <span class="sub" title="${formatDateTime(lr.at)}">${timeAgo(lr.at)} · ${lr.trigger || ''}</span>
      ${raw(match)}${extra}
    </div>`;
}

// ---------------------------------------------------------------- columns

const HEALTH_RANK = { green: 0, amber: 1, red: 2, unknown: 3 };
const time = (v) => (v ? new Date(v).getTime() : Infinity);

// key: used for data-col, prefs and CSS (.hide-<key>). sort: value to sort by, or null.
export const COLUMNS = [
  { key: 'health', label: 'Health', sort: (j) => HEALTH_RANK[j.health?.status] ?? 3 },
  { key: 'domain', label: 'Domain', sort: (j) => j.domain },
  { key: 'subdomain', label: 'Subdomain', sort: (j) => j.subdomain },
  { key: 'description', label: 'Description', sort: (j) => (j.description || '').toLowerCase() },
  { key: 'command', label: 'Command', sort: null },
  { key: 'schedule', label: 'Schedule', sort: (j) => j.schedule },
  { key: 'enabled', label: 'Enabled', sort: (j) => (j.enabled ? 0 : 1) },
  { key: 'next', label: 'Next run', sort: (j) => (j.enabled ? time(j.nextRun) : Infinity) },
  { key: 'last', label: 'Last result', sort: (j) => (j.lastRun ? `${j.lastRun.status === 'ok' ? 1 : 0}${j.lastRun.at}` : '') },
];
const colByKey = new Map(COLUMNS.map((c) => [c.key, c]));

const PREF_SORT = 'jobs.sort';
const PREF_HIDDEN = 'jobs.hiddenColumns';
const PREF_PAGE = 'crondns.jobsPageSize';

function compare(a, b) {
  if (a === b) return 0;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

export function createJobsTable(root, { onEdit, onDelete, onNamecheap, getLiveIp, pagerRoot }) {
  let jobs = []; // manual order (sortOrder)
  let page = 1;
  let sort = readSort();
  let hidden = readHidden();
  // Client-side paging: the server returns every job (a personal install has few).
  const pager = pagerRoot
    ? createPager(pagerRoot, {
      pageSizes: [10, 20, 30, 50, 100],
      pageSize: 10,
      storageKey: PREF_PAGE,
      label: 'jobs',
      onChange: (s) => { page = s.page; render(); },
    })
    : null;
  const running = new Set();
  const expanded = new Set();
  const busyToggle = new Set();

  function readSort() {
    const s = getPref(PREF_SORT, null);
    return s && colByKey.get(s.key)?.sort && (s.dir === 'asc' || s.dir === 'desc') ? s : null;
  }
  function readHidden() {
    const h = getPref(PREF_HIDDEN, []);
    return new Set(Array.isArray(h) ? h.filter((k) => colByKey.has(k)) : []);
  }

  root.innerHTML = html`
    <div class="table-wrap">
      <table class="data cards jobs-table">
        <caption class="sr-only">Dynamic DNS jobs</caption>
        <thead><tr></tr></thead>
        <tbody></tbody>
      </table>
    </div>`;
  const table = root.querySelector('table');
  const theadRow = root.querySelector('thead tr');
  const tbody = root.querySelector('tbody');

  function renderHead() {
    const manual = !sort;
    const ths = [
      html`<th scope="col" class="col-order ${manual ? '' : 'hidden'}"><span class="sr-only">Order</span></th>`,
      ...COLUMNS.map((c) => {
        const cls = c.key === 'health' ? 'col-health' : '';
        if (!c.sort) return html`<th scope="col" data-col="${c.key}" class="${cls}">${c.label}</th>`;
        const active = sort && sort.key === c.key;
        const ariaSort = active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none';
        const arrow = active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕';
        const label = c.key === 'health' ? html`<span class="sr-only">Health</span>` : c.label;
        return html`<th scope="col" data-col="${c.key}" class="${cls}" aria-sort="${ariaSort}">
          <button type="button" class="th-sort ${active ? 'active' : ''}" data-sort="${c.key}" title="Sort by ${c.label.toLowerCase()}">${raw(label)}<span class="sort-ind" aria-hidden="true">${arrow}</span></button></th>`;
      }),
      html`<th scope="col"><span class="sr-only">Actions</span></th>`,
    ];
    theadRow.innerHTML = ths.join('');
    table.className = `data cards jobs-table ${[...hidden].map((k) => `hide-${k}`).join(' ')} ${manual ? 'manual-order' : ''}`;
  }

  function describe(expr) {
    if (!expr) return '';
    const cached = describeCache.get(expr);
    if (typeof cached === 'string') return cached;
    if (!cached) {
      const p = get('/api/cron/describe', { expr })
        .then((r) => {
          const d = r && r.valid ? r.description || '' : 'invalid';
          describeCache.set(expr, d);
          tbody.querySelectorAll('[data-sched-desc]').forEach((n) => {
            if (n.dataset.schedDesc === expr) n.textContent = d;
          });
        })
        .catch(() => describeCache.delete(expr));
      describeCache.set(expr, p);
    }
    return '';
  }

  function row(job) {
    const liveIp = getLiveIp();
    const status = (job.health && job.health.status) || 'unknown';
    const cmd = job.mode === 'shell' ? (job.rawCommand || job.command || '') : (job.command || '');
    const isExpanded = expanded.has(job.id);
    const isRunning = running.has(job.id);
    const name = fqdn(job.subdomain, job.domain);
    return html`
      <tr data-id="${job.id}" class="${job.enabled ? '' : 'disabled-row'}">
        <td class="col-order ${sort ? 'hidden' : ''}" data-label="Order">
          <button type="button" class="drag-handle" data-act="drag" aria-label="Move ${name}: drag, or use the arrow keys" title="Drag to reorder (or focus and press ↑ / ↓)">⋮⋮</button>
        </td>
        <td class="col-health" data-col="health" data-label="Health">
          <button type="button" class="health-dot ${status}" data-tip="${healthTip(job)}" aria-label="${healthTip(job).replace(/\n/g, ', ')}"></button>
        </td>
        <td data-col="domain" data-label="Domain" class="mono">${job.domain}</td>
        <td data-col="subdomain" data-label="Subdomain" class="mono">${job.subdomain}</td>
        <td data-col="description" data-label="Description">${job.description || '—'}</td>
        <td data-col="command" data-label="Command">
          <div class="cmd ${isExpanded ? 'expanded' : ''}">
            <code title="${cmd}">${cmd}</code>
            <button type="button" class="icon-btn sm expand-btn" data-act="expand" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'Collapse' : 'Expand'} command">${raw(icons.expand)}</button>
          </div>
          ${raw(job.mode === 'shell' ? '<span class="badge warn">shell</span>' : '')}
        </td>
        <td data-col="schedule" data-label="Schedule" class="sched">
          <div><code>${job.schedule}</code><span class="desc" data-sched-desc="${job.schedule}">${describe(job.schedule)}</span></div>
        </td>
        <td data-col="enabled" data-label="Enabled" class="col-enabled">
          <label class="switch">
            <input type="checkbox" data-act="toggle" ${raw(job.enabled ? 'checked' : '')} ${raw(busyToggle.has(job.id) ? 'disabled' : '')} aria-label="Enable ${name}">
            <span class="track" aria-hidden="true"></span>
          </label>
        </td>
        <td data-col="next" data-label="Next run">
          <span class="countdown" data-next="${job.enabled && job.nextRun ? job.nextRun : ''}" title="${job.nextRun ? formatDateTime(job.nextRun) : ''}">${job.enabled && job.nextRun ? '' : '—'}</span>
        </td>
        <td data-col="last" data-label="Last result">${raw(lastResultCell(job, liveIp))}</td>
        <td data-label="Actions" class="col-actions">
          <div class="row-actions">
            <button type="button" class="icon-btn sm" data-act="run" ${raw(isRunning ? 'disabled' : '')} aria-label="Run ${name} now" title="Run now">${raw(isRunning ? '<span class="spinner" aria-hidden="true"></span>' : icons.play)}</button>
            <button type="button" class="icon-btn sm ${job.dns && job.dns.status === 'error' ? 'attention' : ''}" data-act="namecheap" aria-label="Create ${name} at Namecheap" title="${job.dns && job.dns.status !== 'ok' ? 'Retry: create' : 'Create'} at Namecheap (A record → live IP)">${raw(icons.cloud)}</button>
            <button type="button" class="icon-btn sm" data-act="edit" aria-label="Edit ${name}" title="Edit">${raw(icons.edit)}</button>
            <button type="button" class="icon-btn sm danger" data-act="delete" aria-label="Delete ${name}" title="Delete">${raw(icons.trash)}</button>
            <a class="icon-btn sm" href="/activity?jobId=${encodeURIComponent(job.id)}" aria-label="Logs for ${name}" title="Logs">${raw(icons.logs)}</a>
          </div>
        </td>
      </tr>`;
  }

  /** Jobs in display order: the chosen sort, or the manual (drag) order. */
  function ordered() {
    if (!sort) return jobs;
    const col = colByKey.get(sort.key);
    const dir = sort.dir === 'desc' ? -1 : 1;
    return jobs.slice().sort((a, b) => dir * compare(col.sort(a), col.sort(b)) || a.sortOrder - b.sortOrder);
  }

  function render() {
    renderHead();
    const list = ordered();
    let visible = list;
    if (pager) {
      const size = pager.state.pageSize;
      const pages = Math.max(1, Math.ceil(list.length / size));
      page = Math.min(Math.max(1, page), pages); // e.g. after deleting the last row of a page
      pager.update({ page, total: list.length });
      pagerRoot.classList.toggle('hidden', list.length === 0);
      visible = list.slice((page - 1) * size, page * size);
    }
    if (!list.length) {
      tbody.innerHTML = html`<tr><td colspan="11" class="empty-state">No entries yet. Use <b>Add entry</b> to schedule your first Dynamic DNS update.</td></tr>`;
      return;
    }
    tbody.innerHTML = visible.map(row).join('');
    tick();
  }

  function tick() {
    const now = Date.now();
    tbody.querySelectorAll('.countdown[data-next]').forEach((n) => {
      const next = n.dataset.next;
      if (!next) return;
      const secs = (new Date(next).getTime() - now) / 1000;
      n.textContent = secs > 0 ? formatCountdown(secs) : 'running…';
      n.classList.toggle('soon', secs > 0 && secs < 60);
    });
  }
  setInterval(tick, 1000);

  const findJob = (id) => jobs.find((j) => String(j.id) === String(id));

  // ---- sorting
  function setSort(next) {
    sort = next;
    setPref(PREF_SORT, sort);
    page = 1;
    render();
  }
  theadRow.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sort]');
    if (!b) return;
    const key = b.dataset.sort;
    // asc → desc → back to your own (drag) order
    if (!sort || sort.key !== key) setSort({ key, dir: 'asc' });
    else if (sort.dir === 'asc') setSort({ key, dir: 'desc' });
    else setSort(null);
  });

  // ---- manual order (drag & drop, or arrow keys on the handle)
  async function saveOrder(ids, focusId) {
    const before = jobs.slice();
    const byId = new Map(jobs.map((j) => [j.id, j]));
    jobs = ids.map((id, i) => ({ ...byId.get(id), sortOrder: i + 1 }));
    render();
    if (focusId) tbody.querySelector(`tr[data-id="${focusId}"] .drag-handle`)?.focus();
    try {
      await put('/api/jobs/order', { ids });
    } catch (err) {
      jobs = before;
      render();
      toast(`Could not save the new order: ${errorMessage(err)}`, { type: 'error' });
    }
  }

  function move(id, targetId, after) {
    const ids = jobs.map((j) => j.id).filter((x) => x !== id);
    let i = ids.indexOf(targetId);
    if (i < 0) return;
    if (after) i += 1;
    ids.splice(i, 0, id);
    if (ids.join() !== jobs.map((j) => j.id).join()) saveOrder(ids, id);
  }

  let dragId = null;
  tbody.addEventListener('mousedown', (e) => {
    const h = e.target.closest('.drag-handle');
    if (h && !sort) h.closest('tr').draggable = true;
  });
  tbody.addEventListener('dragstart', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr || sort) return;
    dragId = Number(tr.dataset.id);
    tr.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(dragId));
  });
  const clearDrop = () => tbody.querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  tbody.addEventListener('dragover', (e) => {
    if (dragId === null) return;
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    e.preventDefault();
    const r = tr.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    clearDrop();
    if (Number(tr.dataset.id) !== dragId) tr.classList.add(after ? 'drop-after' : 'drop-before');
  });
  tbody.addEventListener('drop', (e) => {
    if (dragId === null) return;
    e.preventDefault();
    const tr = e.target.closest('tr[data-id]');
    const id = dragId;
    if (tr && Number(tr.dataset.id) !== id) {
      const r = tr.getBoundingClientRect();
      move(id, Number(tr.dataset.id), e.clientY > r.top + r.height / 2);
    }
  });
  tbody.addEventListener('dragend', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) { tr.draggable = false; tr.classList.remove('dragging'); }
    clearDrop();
    dragId = null;
  });
  tbody.addEventListener('keydown', (e) => {
    const h = e.target.closest('.drag-handle');
    if (!h || sort || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const id = Number(h.closest('tr').dataset.id);
    const ids = jobs.map((j) => j.id);
    const i = ids.indexOf(id);
    const j = e.key === 'ArrowUp' ? i - 1 : i + 1;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    // Moving past the edge of the page follows the row to its new page.
    if (pager) page = Math.floor(j / pager.state.pageSize) + 1;
    saveOrder(ids, id);
  });

  // ---- row actions
  tbody.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.dataset.act === 'toggle' || btn.dataset.act === 'drag') return;
    const tr = btn.closest('tr[data-id]');
    const job = tr && findJob(tr.dataset.id);
    if (!job) return;
    const act = btn.dataset.act;

    if (act === 'expand') {
      if (expanded.has(job.id)) expanded.delete(job.id); else expanded.add(job.id);
      const box = tr.querySelector('.cmd');
      const open = expanded.has(job.id);
      box.classList.toggle('expanded', open);
      btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-label', `${open ? 'Collapse' : 'Expand'} command`);
    } else if (act === 'run') {
      running.add(job.id);
      render();
      try {
        const r = await post(`/api/jobs/${job.id}/run`, {});
        const name = fqdn(job.subdomain, job.domain);
        if (r && r.status === 'ok') toast(`${name}: ok${r.ip ? ` → ${r.ip}` : ''}${r.message ? ` — ${r.message}` : ''}`, { type: 'ok' });
        else toast(`${name}: ${(r && r.message) || 'error'}`, { type: 'error' });
      } catch (err) {
        toast(`Run failed: ${errorMessage(err)}`, { type: 'error' });
      } finally {
        running.delete(job.id);
        render();
      }
    } else if (act === 'namecheap') {
      if (onNamecheap) onNamecheap(job);
    } else if (act === 'edit') {
      onEdit(job);
    } else if (act === 'delete') {
      onDelete(job);
    }
  });

  tbody.addEventListener('change', async (e) => {
    const input = e.target.closest('input[data-act="toggle"]');
    if (!input) return;
    const tr = input.closest('tr[data-id]');
    const job = tr && findJob(tr.dataset.id);
    if (!job) return;
    const enabled = input.checked;
    busyToggle.add(job.id);
    input.disabled = true;
    try {
      const updated = await patch(`/api/jobs/${job.id}/enabled`, { enabled });
      upsert(updated);
      toast(`${fqdn(job.subdomain, job.domain)} ${enabled ? 'enabled' : 'disabled'}`, { type: 'ok', timeout: 2500 });
    } catch (err) {
      input.checked = !enabled;
      toast(`Could not update: ${errorMessage(err)}`, { type: 'error' });
    } finally {
      busyToggle.delete(job.id);
      input.disabled = false;
    }
  });

  const byOrder = (a, b) => (a.sortOrder ?? a.id) - (b.sortOrder ?? b.id) || a.id - b.id;

  function upsert(job) {
    if (!job || job.id === undefined) return;
    const i = jobs.findIndex((j) => j.id === job.id);
    if (i >= 0) jobs[i] = job; else jobs.push(job);
    jobs.sort(byOrder);
    render();
  }

  // ---- column visibility + sort menu (also the only way to sort on phones,
  // where the table is shown as cards without a header row)
  function attachColumnsMenu(button) {
    const anchor = button.closest('.popover-anchor') || button.parentElement;
    const pop = el('div', { class: 'popover hidden columns-pop', role: 'group', 'aria-label': 'Table options' });
    anchor.append(pop);
    const draw = () => {
      pop.innerHTML = html`
        <div class="label">Columns</div>
        <div class="col-checks">
          ${raw(COLUMNS.map((c) => html`<label class="check"><input type="checkbox" data-colkey="${c.key}" ${raw(hidden.has(c.key) ? '' : 'checked')}><span>${c.label}</span></label>`).join(''))}
        </div>
        <div class="label">Sort by</div>
        <select data-role="sort" aria-label="Sort jobs by">
          <option value="">Your order (drag to arrange)</option>
          ${raw(COLUMNS.filter((c) => c.sort).flatMap((c) => [
            html`<option value="${c.key}:asc">${c.label} ↑</option>`,
            html`<option value="${c.key}:desc">${c.label} ↓</option>`,
          ]).join(''))}
        </select>
        <button type="button" class="btn btn-sm" data-role="reset">Show all columns</button>`;
      pop.querySelector('[data-role="sort"]').value = sort ? `${sort.key}:${sort.dir}` : '';
    };
    const setOpen = (open) => {
      if (open) draw();
      pop.classList.toggle('hidden', !open);
      button.setAttribute('aria-expanded', String(open));
    };
    button.setAttribute('aria-haspopup', 'true');
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', (e) => { e.stopPropagation(); setOpen(pop.classList.contains('hidden')); });
    document.addEventListener('click', (e) => { if (!pop.contains(e.target) && e.target !== button) setOpen(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.classList.contains('hidden')) { setOpen(false); button.focus(); } });
    pop.addEventListener('change', (e) => {
      const key = e.target.dataset.colkey;
      if (key) {
        if (e.target.checked) hidden.delete(key); else hidden.add(key);
        // Never hide everything: keep at least one data column.
        if (hidden.size >= COLUMNS.length) { hidden.delete(key); e.target.checked = true; }
        setPref(PREF_HIDDEN, [...hidden]);
        render();
      } else if (e.target.dataset.role === 'sort') {
        const [k, dir] = e.target.value.split(':');
        setSort(k ? { key: k, dir } : null);
      }
    });
    pop.addEventListener('click', (e) => {
      if (e.target.closest('[data-role="reset"]')) {
        hidden.clear();
        setPref(PREF_HIDDEN, []);
        render();
        draw();
      }
    });
  }

  // Preferences from the server (another browser, or after a redeploy).
  window.addEventListener('prefsloaded', () => {
    sort = readSort();
    hidden = readHidden();
    render();
  });

  return {
    setJobs(list) {
      jobs = Array.isArray(list) ? list.slice().sort(byOrder) : [];
      render();
    },
    upsert,
    remove(id) { jobs = jobs.filter((j) => j.id !== id); render(); },
    getJobs: () => jobs.slice(),
    refresh: render,
    /** Show spinners on these job ids while a "Run all" is in progress. */
    setRunning(ids, on) {
      ids.forEach((id) => (on ? running.add(id) : running.delete(id)));
      render();
    },
    attachColumnsMenu,
  };
}
