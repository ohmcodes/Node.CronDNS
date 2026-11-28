// Jobs table: health dots, live countdowns, enable toggles, run/edit/delete actions.
import { get, post, patch, errorMessage } from './api.js';
import { html, raw, icons, formatCountdown, formatDateTime, timeAgo, fqdn } from './util.js';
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

export function createJobsTable(root, { onEdit, onDelete, onNamecheap, getLiveIp, pagerRoot }) {
  let jobs = [];
  let page = 1;
  // Client-side paging: the server returns every job (a personal install has few).
  const pager = pagerRoot
    ? createPager(pagerRoot, {
      pageSizes: [10, 25, 50, 100],
      pageSize: 10,
      storageKey: 'crondns.jobsPageSize',
      label: 'jobs',
      onChange: (s) => { page = s.page; render(); },
    })
    : null;
  const running = new Set();
  const expanded = new Set();
  const busyToggle = new Set();

  root.innerHTML = html`
    <div class="table-wrap">
      <table class="data cards jobs-table">
        <caption class="sr-only">Dynamic DNS jobs</caption>
        <thead><tr>
          <th scope="col" class="col-health"><span class="sr-only">Health</span></th>
          <th scope="col">Domain</th>
          <th scope="col">Subdomain</th>
          <th scope="col">Description</th>
          <th scope="col">Command</th>
          <th scope="col">Schedule</th>
          <th scope="col">Enabled</th>
          <th scope="col">Next run</th>
          <th scope="col">Last result</th>
          <th scope="col"><span class="sr-only">Actions</span></th>
        </tr></thead>
        <tbody></tbody>
      </table>
    </div>`;
  const tbody = root.querySelector('tbody');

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
    return html`
      <tr data-id="${job.id}" class="${job.enabled ? '' : 'disabled-row'}">
        <td class="col-health" data-label="Health">
          <button type="button" class="health-dot ${status}" data-tip="${healthTip(job)}" aria-label="${healthTip(job).replace(/\n/g, ', ')}"></button>
        </td>
        <td data-label="Domain" class="mono">${job.domain}</td>
        <td data-label="Subdomain" class="mono">${job.subdomain}</td>
        <td data-label="Description">${job.description || '—'}</td>
        <td data-label="Command">
          <div class="cmd ${isExpanded ? 'expanded' : ''}">
            <code title="${cmd}">${cmd}</code>
            <button type="button" class="icon-btn sm expand-btn" data-act="expand" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'Collapse' : 'Expand'} command">${raw(icons.expand)}</button>
          </div>
          ${raw(job.mode === 'shell' ? '<span class="badge warn">shell</span>' : '')}
        </td>
        <td data-label="Schedule" class="sched">
          <div><code>${job.schedule}</code><span class="desc" data-sched-desc="${job.schedule}">${describe(job.schedule)}</span></div>
        </td>
        <td data-label="Enabled" class="col-enabled">
          <label class="switch">
            <input type="checkbox" data-act="toggle" ${raw(job.enabled ? 'checked' : '')} ${raw(busyToggle.has(job.id) ? 'disabled' : '')} aria-label="Enable ${fqdn(job.subdomain, job.domain)}">
            <span class="track" aria-hidden="true"></span>
          </label>
        </td>
        <td data-label="Next run">
          <span class="countdown" data-next="${job.enabled && job.nextRun ? job.nextRun : ''}" title="${job.nextRun ? formatDateTime(job.nextRun) : ''}">${job.enabled && job.nextRun ? '' : '—'}</span>
        </td>
        <td data-label="Last result">${raw(lastResultCell(job, liveIp))}</td>
        <td data-label="Actions" class="col-actions">
          <div class="row-actions">
            <button type="button" class="icon-btn sm" data-act="run" ${raw(isRunning ? 'disabled' : '')} aria-label="Run ${fqdn(job.subdomain, job.domain)} now" title="Run now">${raw(isRunning ? '<span class="spinner" aria-hidden="true"></span>' : icons.play)}</button>
            <button type="button" class="icon-btn sm ${job.dns && job.dns.status === 'error' ? 'attention' : ''}" data-act="namecheap" aria-label="Create ${fqdn(job.subdomain, job.domain)} at Namecheap" title="${job.dns && job.dns.status !== 'ok' ? 'Retry: create' : 'Create'} at Namecheap (A record → live IP)">${raw(icons.cloud)}</button>
            <button type="button" class="icon-btn sm" data-act="edit" aria-label="Edit ${fqdn(job.subdomain, job.domain)}" title="Edit">${raw(icons.edit)}</button>
            <button type="button" class="icon-btn sm danger" data-act="delete" aria-label="Delete ${fqdn(job.subdomain, job.domain)}" title="Delete">${raw(icons.trash)}</button>
            <a class="icon-btn sm" href="/activity?jobId=${encodeURIComponent(job.id)}" aria-label="Logs for ${fqdn(job.subdomain, job.domain)}" title="Logs">${raw(icons.logs)}</a>
          </div>
        </td>
      </tr>`;
  }

  function render() {
    let visible = jobs;
    if (pager) {
      const size = pager.state.pageSize;
      const pages = Math.max(1, Math.ceil(jobs.length / size));
      page = Math.min(Math.max(1, page), pages); // e.g. after deleting the last row of a page
      pager.update({ page, total: jobs.length });
      // Hide the control while everything fits on one page of the smallest size.
      pagerRoot.classList.toggle('hidden', jobs.length <= 10);
      visible = jobs.slice((page - 1) * size, page * size);
    }
    if (!jobs.length) {
      tbody.innerHTML = html`<tr><td colspan="10" class="empty-state">No entries yet. Use <b>Add entry</b> to schedule your first Dynamic DNS update.</td></tr>`;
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

  tbody.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.dataset.act === 'toggle') return;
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

  function upsert(job) {
    if (!job || job.id === undefined) return;
    const i = jobs.findIndex((j) => j.id === job.id);
    if (i >= 0) jobs[i] = job; else jobs.push(job);
    render();
  }

  return {
    setJobs(list) {
      jobs = Array.isArray(list) ? list.slice().sort((a, b) => (a.domain + a.subdomain).localeCompare(b.domain + b.subdomain)) : [];
      render();
    },
    upsert,
    remove(id) { jobs = jobs.filter((j) => j.id !== id); render(); },
    getJobs: () => jobs.slice(),
    refresh: render,
  };
}
