// Settings modal: Namecheap API credentials + DNS backups (restore).
import { get, put, post, del, errorMessage } from './api.js';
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
    <div class="callout">
      Only needed to create or remove subdomains at Namecheap. Scheduled Dynamic DNS updates work without it.
      <ol class="help-steps">
        <li>In Namecheap go to <b>Profile → Tools → API Access</b> and turn it on (Namecheap requires some account history or balance for this).</li>
        <li>Copy the <b>API key</b> shown there.</li>
        <li>Under <b>Whitelisted IPs</b>, add this server's public IP (the <b>Client IP</b> below).</li>
      </ol>
      Your Namecheap <b>password is not needed</b>: the API signs in with your username + API key from a whitelisted IP.
    </div>
    <div class="field">
      <label class="label" for="${id('username')}">Namecheap username</label>
      <input id="${id('username')}" name="username" autocomplete="off" spellcheck="false" placeholder="the name you log in with">
      <p class="hint">Your Namecheap login name (not your email). Namecheap calls it both "ApiUser" and "UserName"; CronDNS uses it for both.</p>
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
    <h3 class="section-title label">Domains</h3>
    <p class="hint">Namecheap gives each domain one Dynamic DNS password (Domain List → Manage → Advanced DNS → Dynamic DNS). Add each domain with its password here (or from <b>Add entry → + Add domain…</b>); the domain then appears in the job form's Domain list and every job for it uses that password. A password typed on a job itself takes priority. Stored encrypted and never shown again.</p>
    <div data-role="ddns-list" class="ddns-pw-list"></div>
    <div class="field-row">
      <div class="field">
        <label class="label" for="${id('ddnsDomain')}">Domain</label>
        <input id="${id('ddnsDomain')}" name="ddnsDomain" autocomplete="off" spellcheck="false" placeholder="example.com">
      </div>
      <div class="field">
        <label class="label" for="${id('ddnsPw')}">Dynamic DNS password</label>
        <div class="input-with-btn">
          <input id="${id('ddnsPw')}" name="ddnsPw" type="password" autocomplete="new-password" spellcheck="false">
          <button type="button" class="btn btn-sm btn-primary" data-role="ddns-save">Add domain</button>
        </div>
      </div>
    </div>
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
    f('username').value = nc.username || nc.apiUser || '';
    f('clientIp').value = nc.clientIp || '';
    f('sandbox').checked = !!nc.sandbox;
    f('apiKey').value = '';
    f('apiKey').placeholder = nc.hasApiKey ? 'stored — leave empty to keep' : 'not set';
    stored.innerHTML = nc.hasApiKey ? '<span class="badge ok">stored</span>' : '<span class="badge warn">not set</span>';
    renderDdns(s && s.ddnsPasswords);
  };

  const ddnsList = form.querySelector('[data-role="ddns-list"]');
  function renderDdns(list) {
    if (!list) return;
    if (!list.length) {
      ddnsList.innerHTML = html`<p class="dim">No saved passwords yet.</p>`;
      return;
    }
    ddnsList.innerHTML = list.map((p) => html`
      <div class="ddns-pw-item">
        <div>
          <div class="mono">${p.domain} <span class="badge ok">saved</span></div>
          <div class="hint">${p.updatedAt ? `updated ${formatDateTime(p.updatedAt)} · ` : ''}used by ${p.jobs} job${p.jobs === 1 ? '' : 's'}</div>
        </div>
        <div class="actions">
          <button type="button" class="btn btn-sm" data-ddns-replace="${p.domain}">Replace</button>
          <button type="button" class="btn btn-sm btn-danger" data-ddns-remove="${p.domain}" data-jobs="${p.jobs}">Remove</button>
        </div>
      </div>`).join('');
  }

  const ddnsSaveBtn = form.querySelector('[data-role="ddns-save"]');
  const saveDdns = async () => {
    const domain = f('ddnsDomain').value.trim().toLowerCase();
    const password = f('ddnsPw').value;
    if (!domain || !password) { toast('Enter the domain and its Dynamic DNS password.', { type: 'warn' }); return; }
    const restore = busy(ddnsSaveBtn, 'Saving…');
    try {
      fill(await put(`/api/settings/ddns-passwords/${encodeURIComponent(domain)}`, { password }));
      f('ddnsDomain').value = '';
      f('ddnsPw').value = '';
      toast(`Saved the Dynamic DNS password for ${domain}`, { type: 'ok' });
    } catch (err) {
      toast(`Could not save: ${errorMessage(err)}`, { type: 'error' });
    } finally {
      restore();
    }
  };
  ddnsSaveBtn.addEventListener('click', saveDdns);
  f('ddnsPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveDdns(); } });

  ddnsList.addEventListener('click', async (e) => {
    const replaceBtn = e.target.closest('[data-ddns-replace]');
    if (replaceBtn) {
      f('ddnsDomain').value = replaceBtn.dataset.ddnsReplace;
      f('ddnsPw').value = '';
      f('ddnsPw').focus();
      return;
    }
    const rm = e.target.closest('[data-ddns-remove]');
    if (!rm) return;
    const domain = rm.dataset.ddnsRemove;
    const n = Number(rm.dataset.jobs) || 0;
    const ok = await confirmModal({
      title: 'Remove saved password',
      message: `Remove the saved Dynamic DNS password for ${domain}?${n ? ` ${n} job${n === 1 ? ' relies' : 's rely'} on it and will fail until you save it again or give each job its own password.` : ''}`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      fill(await del(`/api/settings/ddns-passwords/${encodeURIComponent(domain)}`));
      toast(`Removed the saved password for ${domain}`, { type: 'ok' });
    } catch (err) {
      toast(`Could not remove: ${errorMessage(err)}`, { type: 'error' });
    }
  });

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
          const username = f('username').value.trim();
          if (username.includes('@')) {
            errorBox.textContent = 'Use your Namecheap username, not your email address.';
            errorBox.classList.remove('hidden');
            return;
          }
          const namecheap = {
            apiUser: username,
            username,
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
