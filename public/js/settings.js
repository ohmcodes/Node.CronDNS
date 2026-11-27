// Settings modal: Namecheap API credentials + DNS backups (restore).
import { get, put, post, errorMessage } from './api.js';
import { openModal, confirmModal, totpField } from './modal.js';
import { el, html, raw, busy, formatDateTime } from './util.js';
import { toast } from './toast.js';
import { ipStore } from './layout.js';

async function loadDomains() {
  try {
    const jobs = await get('/api/jobs');
    return [...new Set((jobs || []).map((j) => j.domain))].sort();
  } catch {
    return [];
  }
}

function renderBackups(container, backups) {
  if (!backups.length) {
    container.innerHTML = html`<p class="dim">No backups yet. A backup is saved automatically before every Namecheap change.</p>`;
    return;
  }
  const groups = new Map();
  for (const b of backups) {
    if (!groups.has(b.domain)) groups.set(b.domain, []);
    groups.get(b.domain).push(b);
  }
  container.innerHTML = [...groups.entries()].map(([domain, items]) => html`
    <section class="form-grid">
      <h3 class="label">${domain}</h3>
      <div class="backup-list">
        ${raw(items.sort((a, b) => String(b.at).localeCompare(String(a.at))).map((b) => html`
          <div class="backup-item">
            <div>
              <div class="mono">${b.file}</div>
              <div class="hint">${formatDateTime(b.at)} · ${b.count ?? '?'} records</div>
            </div>
            <button type="button" class="btn btn-sm" data-restore="${b.file}" data-domain="${b.domain}">Restore</button>
          </div>`).join(''))}
      </div>
    </section>`).join('');
}

export async function openSettings() {
  const uid = Math.random().toString(36).slice(2, 7);
  const id = (n) => `st-${n}-${uid}`;
  const form = el('form', { class: 'form-grid', novalidate: true });
  form.innerHTML = html`
    <h3 class="section-title label">Namecheap API</h3>
    <div class="callout">Enable API access in Namecheap → Profile → Tools → API Access, and whitelist the client IP below. Used for creating/removing subdomains (getHosts/setHosts).</div>
    <div class="field-row">
      <div class="field">
        <label class="label" for="${id('apiUser')}">API user</label>
        <input id="${id('apiUser')}" name="apiUser" autocomplete="off" spellcheck="false">
      </div>
      <div class="field">
        <label class="label" for="${id('username')}">Username</label>
        <input id="${id('username')}" name="username" autocomplete="off" spellcheck="false">
      </div>
    </div>
    <div class="field">
      <label class="label" for="${id('apiKey')}">API key <span class="stored-indicator" data-role="stored"></span></label>
      <input id="${id('apiKey')}" name="apiKey" type="password" autocomplete="new-password" spellcheck="false">
      <p class="hint">Write-only. Leave empty to keep the stored key.</p>
    </div>
    <div class="field">
      <label class="label" for="${id('clientIp')}">Client IP (whitelisted)</label>
      <div class="input-with-btn">
        <input id="${id('clientIp')}" name="clientIp" autocomplete="off" spellcheck="false" class="mono">
        <button type="button" class="btn btn-sm" data-role="use-ip">Use live IP</button>
      </div>
    </div>
    <label class="switch">
      <input type="checkbox" name="sandbox">
      <span class="track" aria-hidden="true"></span>
      <span>Sandbox API <span class="dim">(api.sandbox.namecheap.com)</span></span>
    </label>
    <div class="callout err hidden" role="alert" data-role="error"></div>
    <hr class="plain-hr">
    <div class="actions-row">
      <h3 class="section-title label">DNS backups</h3>
      <button type="button" class="btn btn-sm" data-role="reload-backups">Refresh</button>
    </div>
    <div data-role="backups"><p class="dim">Loading…</p></div>`;

  const f = (n) => form.elements.namedItem(n);
  const errorBox = form.querySelector('[data-role="error"]');
  const stored = form.querySelector('[data-role="stored"]');
  const backupsEl = form.querySelector('[data-role="backups"]');

  form.querySelector('[data-role="use-ip"]').addEventListener('click', () => {
    const ip = ipStore.get() && ipStore.get().ip;
    if (ip) f('clientIp').value = ip;
    else toast('Live IP not known yet.', { type: 'warn' });
  });

  const fill = (s) => {
    const nc = (s && s.namecheap) || {};
    f('apiUser').value = nc.apiUser || '';
    f('username').value = nc.username || '';
    f('clientIp').value = nc.clientIp || '';
    f('sandbox').checked = !!nc.sandbox;
    f('apiKey').value = '';
    f('apiKey').placeholder = nc.hasApiKey ? 'stored — leave empty to keep' : 'not set';
    stored.innerHTML = nc.hasApiKey ? '<span class="badge ok">stored</span>' : '<span class="badge warn">not set</span>';
  };

  const loadBackups = async () => {
    backupsEl.innerHTML = '<p class="dim">Loading…</p>';
    try {
      const domains = await loadDomains();
      let lists;
      if (domains.length) {
        lists = await Promise.all(domains.map((d) => get('/api/dns/backups', { domain: d }).catch(() => [])));
      } else {
        lists = [await get('/api/dns/backups').catch(() => [])];
      }
      const seen = new Set();
      const all = lists.flat().filter((b) => b && !seen.has(b.file) && seen.add(b.file));
      renderBackups(backupsEl, all);
    } catch (err) {
      backupsEl.innerHTML = html`<p class="error-text">${errorMessage(err)}</p>`;
    }
  };

  backupsEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-restore]');
    if (!btn) return;
    const file = btn.dataset.restore;
    const code = totpField();
    const ok = await confirmModal({
      title: 'Restore DNS backup',
      extra: code.node,
      message: `Replace ALL current host records for ${btn.dataset.domain} at Namecheap with the contents of ${file}? The current records are backed up first.`,
      confirmLabel: 'Restore',
      danger: true,
    });
    if (!ok) return;
    const restore = busy(btn, 'Restoring…');
    try {
      const r = await post('/api/dns/restore', { file, totp: code.value() });
      toast(`Restored ${file}${r && r.backupFile ? ` (previous records saved to ${r.backupFile})` : ''}`, { type: 'ok' });
      await loadBackups();
    } catch (err) {
      restore();
      toast(`Restore failed: ${errorMessage(err)}`, { type: 'error' });
    }
  });
  form.querySelector('[data-role="reload-backups"]').addEventListener('click', loadBackups);

  const modal = openModal({
    title: 'Settings',
    wide: true,
    body: form,
    actions: [
      { label: 'Close', value: null },
      {
        label: 'Save Namecheap settings',
        variant: 'primary',
        onClick: async ({ button }) => {
          errorBox.classList.add('hidden');
          const namecheap = {
            apiUser: f('apiUser').value.trim(),
            username: f('username').value.trim(),
            clientIp: f('clientIp').value.trim(),
            sandbox: f('sandbox').checked,
          };
          const key = f('apiKey').value.trim();
          if (key) namecheap.apiKey = key;
          const restore = busy(button, 'Saving…');
          try {
            const s = await put('/api/settings', { namecheap });
            fill(s);
            toast('Settings saved', { type: 'ok' });
          } catch (err) {
            errorBox.textContent = errorMessage(err);
            errorBox.classList.remove('hidden');
          } finally {
            restore();
          }
        },
      },
    ],
  });
  form.addEventListener('submit', (e) => e.preventDefault());

  try {
    fill(await get('/api/settings'));
  } catch (err) {
    errorBox.textContent = `Could not load settings: ${errorMessage(err)}`;
    errorBox.classList.remove('hidden');
  }
  loadBackups();
  return modal.result;
}
