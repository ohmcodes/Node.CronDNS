// Create / edit job form (modal), with live cron validation and the optional
// "also create this subdomain at Namecheap" preview → diff → apply flow.
import { get, post, put, errorMessage } from './api.js';
import { openModal } from './modal.js';
import { el, html, raw, debounce, busy, formatDateTime, fqdn } from './util.js';
import { toast } from './toast.js';
import { requestPreview, showDiffModal } from './dns-diff.js';
import { openSettings } from './settings.js';

const PRESETS = [
  { label: 'Every 5m', expr: '*/5 * * * *' },
  { label: 'Every 15m', expr: '*/15 * * * *' },
  { label: 'Every 30m', expr: '*/30 * * * *' },
  { label: 'Hourly', expr: '0 * * * *' },
  { label: 'Daily', expr: '0 3 * * *' },
];

const EXAMPLE = 'curl "https://dynamicdns.park-your-domain.com/update?host=sub&domain=example.com&password=XXXX&ip={{IP}}"';
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
// Same rule as HOST_RE in libs/validate.js: "@", "*", "*.label", dotted labels; "_" allowed (e.g. _dmarc).
const SUB_RE = /^(?=.{1,190}$)(?:@|\*|(?:\*\.)?[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*)$/i;
// Rough hint only; the server's splitDomain is authoritative (it knows multi-part TLDs like co.uk).
const looksLikeSubdomain = (d) => {
  const labels = d.split('.');
  return labels.length > 3 || (labels.length === 3 && labels[1].length > 3);
};

/**
 * @param {object} opts
 * @param {object|null} opts.job   existing job for edit, null for create
 * @param {object|null} opts.meta  /api/meta (allowShell)
 * @param {string|null} opts.liveIp
 * @returns {Promise<object|null>} saved job or null
 */
export function openJobForm({ job = null, meta = null, liveIp = null } = {}) {
  const editing = !!job;
  const allowShell = !!(meta && meta.allowShell);
  const uid = Math.random().toString(36).slice(2, 7);
  const id = (n) => `jf-${n}-${uid}`;

  const form = el('form', { class: 'form-grid', novalidate: true });
  form.innerHTML = html`
    <div class="field-row">
      <div class="field">
        <label class="label" for="${id('domain')}">Domain</label>
        <select id="${id('domain')}" name="domain" required><option value="">Loading…</option></select>
      </div>
      <div class="field">
        <label class="label" for="${id('sub')}">Subdomain</label>
        <input id="${id('sub')}" name="subdomain" required autocomplete="off" spellcheck="false" placeholder="home" aria-describedby="${id('dup')}">
        <p class="error-text hidden" id="${id('dup')}" role="alert" data-role="dup"></p>
      </div>
    </div>
    <div class="add-domain hidden" data-role="add-domain">
      <p class="hint">Add a domain and its Dynamic DNS password. Find the password in Namecheap → Domain List → Manage → Advanced DNS → Dynamic DNS (it is not your login password). It is stored encrypted and used by every subdomain of the domain.</p>
      <div class="field-row">
        <div class="field">
          <label class="label" for="${id('newDomain')}">New domain</label>
          <input id="${id('newDomain')}" name="newDomain" autocomplete="off" spellcheck="false" placeholder="example.com">
        </div>
        <div class="field">
          <label class="label" for="${id('newPw')}">Dynamic DNS password</label>
          <input id="${id('newPw')}" name="newPassword" type="password" autocomplete="new-password" spellcheck="false">
        </div>
      </div>
      <div class="actions-row">
        <span class="error-text" data-role="add-domain-error"></span>
        <span>
          <button type="button" class="btn btn-sm" data-role="add-domain-cancel">Cancel</button>
          <button type="button" class="btn btn-sm btn-primary" data-role="add-domain-save">Save domain</button>
        </span>
      </div>
    </div>
    <div class="field">
      <label class="label" for="${id('desc')}">Description</label>
      <input id="${id('desc')}" name="description" autocomplete="off" maxlength="200" placeholder="Home router, NAS, …">
    </div>
    <fieldset class="field plain-fieldset">
      <legend class="label">Mode</legend>
      <div class="segmented" role="radiogroup">
        <label><input type="radio" name="mode" value="structured"><span>Structured</span></label>
        <label><input type="radio" name="mode" value="shell" ${raw(allowShell ? '' : 'disabled')}><span>Raw shell</span></label>
      </div>
      ${raw(allowShell ? '' : html`<p class="hint">Raw shell commands are disabled on this server. Set <code>ALLOW_SHELL_COMMANDS=true</code> in the environment to enable them.</p>`)}
    </fieldset>
    <div class="field" data-mode="structured">
      <p class="hint" data-role="pw-status"></p>
      <label class="check">
        <input type="checkbox" name="ownPassword">
        <span>Use a different Dynamic DNS password for this job only <span class="dim">(rarely needed)</span></span>
      </label>
      <div class="field hidden" data-role="own-pw">
        <label class="label" for="${id('pw')}">Password for this job</label>
        <input id="${id('pw')}" name="password" type="password" autocomplete="new-password" spellcheck="false">
      </div>
    </div>
    <div class="field hidden" data-mode="shell">
      <label class="label" for="${id('raw')}">Raw command</label>
      <textarea id="${id('raw')}" name="rawCommand" spellcheck="false" rows="4"></textarea>
      <p class="hint"><code>{{IP}}</code> is replaced with the live public IP. Example:<br><code>${EXAMPLE}</code></p>
    </div>
    <div class="field">
      <label class="label" for="${id('sched')}">Schedule (crontab)</label>
      <input id="${id('sched')}" name="schedule" required autocomplete="off" spellcheck="false" class="mono" aria-describedby="${id('sched-out')}">
      <div class="chips" aria-label="Schedule presets">
        ${raw(PRESETS.map((p) => html`<button type="button" class="chip" data-expr="${p.expr}">${p.label}</button>`).join(''))}
      </div>
      <div id="${id('sched-out')}" class="hint" aria-live="polite"></div>
    </div>
    <label class="switch">
      <input type="checkbox" name="enabled">
      <span class="track" aria-hidden="true"></span>
      <span>Enabled</span>
    </label>
    <label class="check">
      <input type="checkbox" name="createAtNamecheap">
      <span>Also create this subdomain at Namecheap <span class="dim">(A record → live IP, via setHosts)</span></span>
    </label>
    <div class="callout err hidden" role="alert" data-role="error"></div>`;

  const f = (name) => form.elements.namedItem(name);
  const errorBox = form.querySelector('[data-role="error"]');
  const schedOut = form.querySelector(`#${id('sched-out')}`);

  // Initial values (the domain <select> is filled once the saved domains load)
  f('subdomain').value = job?.subdomain || '';
  f('description').value = job?.description || '';
  f('schedule').value = job?.schedule || '*/30 * * * *'; // default: every 30 minutes
  f('enabled').checked = job ? !!job.enabled : true;
  const mode = job?.mode === 'shell' && allowShell ? 'shell' : 'structured';
  form.querySelector(`input[name="mode"][value="${mode}"]`).checked = true;
  f('rawCommand').value = job?.rawCommand || '';
  f('rawCommand').placeholder = EXAMPLE;
  // ---- Domain dropdown: the domains with a saved Dynamic DNS password
  // (Settings → Domains), plus "+ Add domain…" which opens an inline form.
  const ADD = '__add__';
  let savedDomains = new Set();
  const addPanel = form.querySelector('[data-role="add-domain"]');
  const addError = form.querySelector('[data-role="add-domain-error"]');
  const pwStatus = form.querySelector('[data-role="pw-status"]');
  const ownPwBox = form.querySelector('[data-role="own-pw"]');
  let lastDomain = job?.domain || '';

  const fillDomains = (selected) => {
    const list = [...savedDomains].sort();
    // An existing job's domain stays selectable even without a saved password.
    if (selected && !savedDomains.has(selected)) list.unshift(selected);
    const opts = list.map((d) => html`<option value="${d}">${d}${savedDomains.has(d) ? '' : ' (no saved password)'}</option>`);
    if (!list.length) opts.push(html`<option value="" disabled>No domains yet: add one</option>`);
    opts.push(html`<option value="${ADD}">+ Add domain…</option>`);
    f('domain').innerHTML = opts.join('');
    f('domain').value = selected && list.includes(selected) ? selected : (list[0] || ADD);
    lastDomain = f('domain').value === ADD ? '' : f('domain').value;
    syncDomain();
  };

  const openAddPanel = (open) => {
    addPanel.classList.toggle('hidden', !open);
    addError.textContent = '';
    if (open) setTimeout(() => f('newDomain').focus(), 0);
  };

  function syncDomain() {
    const d = f('domain').value;
    if (d === ADD) { openAddPanel(true); pwStatus.textContent = ''; return; }
    openAddPanel(false);
    lastDomain = d;
    const own = editing && job.hasPassword && job.domain === d;
    if (!d) pwStatus.textContent = '';
    else if (savedDomains.has(d)) pwStatus.textContent = `Uses the Dynamic DNS password saved for ${d}.`;
    else pwStatus.innerHTML = own ? '' : html`<span class="error-text">No Dynamic DNS password saved for ${d}. Add it under Settings → Domains, or tick the box below.</span>`;
    if (own) {
      f('ownPassword').checked = true;
      f('password').placeholder = 'unchanged';
    }
    syncOwnPw();
  }
  function syncOwnPw() { ownPwBox.classList.toggle('hidden', !f('ownPassword').checked); }

  f('domain').addEventListener('change', syncDomain);
  f('ownPassword').addEventListener('change', syncOwnPw);

  // ---- Duplicate check: one job per domain + subdomain (the server enforces it too).
  let existingJobs = [];
  const dupBox = form.querySelector('[data-role="dup"]');
  const duplicateOf = () => {
    const d = f('domain').value;
    const sub = f('subdomain').value.trim().toLowerCase();
    if (!d || d === ADD || !sub) return null;
    return existingJobs.find((j) => j.domain === d && j.subdomain === sub && (!editing || j.id !== job.id)) || null;
  };
  const syncDuplicate = () => {
    const dup = duplicateOf();
    dupBox.textContent = dup ? `${fqdn(dup.subdomain, dup.domain)} already has a job${dup.description ? ` ("${dup.description}")` : ''}. Edit that one instead, or choose another subdomain.` : '';
    dupBox.classList.toggle('hidden', !dup);
    f('subdomain').setAttribute('aria-invalid', String(!!dup));
  };
  f('subdomain').addEventListener('input', syncDuplicate);
  f('domain').addEventListener('change', syncDuplicate);
  get('/api/jobs').then((list) => { existingJobs = Array.isArray(list) ? list : []; syncDuplicate(); }).catch(() => {});
  form.querySelector('[data-role="add-domain-cancel"]').addEventListener('click', () => {
    openAddPanel(false);
    f('domain').value = lastDomain && [...f('domain').options].some((o) => o.value === lastDomain) ? lastDomain : '';
    syncDomain();
  });
  form.querySelector('[data-role="add-domain-save"]').addEventListener('click', async (e) => {
    const domain = f('newDomain').value.trim().toLowerCase().replace(/\.$/, '');
    const password = f('newPassword').value;
    addError.textContent = '';
    if (!DOMAIN_RE.test(domain)) { addError.textContent = 'Enter a valid domain (e.g. example.com).'; return; }
    if (looksLikeSubdomain(domain)) { addError.textContent = 'Use the registered domain only (e.g. example.com).'; return; }
    if (!password) { addError.textContent = 'Enter its Dynamic DNS password.'; return; }
    const restore = busy(e.currentTarget, 'Saving…');
    try {
      const st = await put(`/api/settings/ddns-passwords/${encodeURIComponent(domain)}`, { password });
      savedDomains = new Set((st.ddnsPasswords || []).map((p) => p.domain));
      f('newDomain').value = '';
      f('newPassword').value = '';
      fillDomains(domain);
      toast(`Saved ${domain} and its Dynamic DNS password`, { type: 'ok' });
    } catch (err) {
      addError.textContent = errorMessage(err);
    } finally {
      restore();
    }
  });

  // Enter inside the add-domain panel saves the domain, not the whole job.
  addPanel.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    form.querySelector('[data-role="add-domain-save"]').click();
  });

  get('/api/settings')
    .then((st) => { savedDomains = new Set((st.ddnsPasswords || []).map((p) => p.domain)); })
    .catch(() => {})
    .finally(() => fillDomains(job?.domain || ''));
  if (editing) f('createAtNamecheap').closest('label').querySelector('.dim').textContent = '(adds an A record → live IP if missing, via setHosts)';

  const syncMode = () => {
    const m = form.querySelector('input[name="mode"]:checked')?.value || 'structured';
    form.querySelectorAll('[data-mode]').forEach((n) => n.classList.toggle('hidden', n.dataset.mode !== m));
  };
  form.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', syncMode));
  syncMode();

  // Live cron validation
  let cronValid = true;
  let cronSeq = 0;
  const validateCron = async () => {
    const expr = f('schedule').value.trim();
    form.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c.dataset.expr === expr));
    if (!expr) { cronValid = false; schedOut.innerHTML = html`<span class="error-text">Schedule is required.</span>`; return; }
    const seq = ++cronSeq;
    schedOut.textContent = 'Checking…';
    try {
      const r = await get('/api/cron/describe', { expr });
      if (seq !== cronSeq) return;
      cronValid = !!r.valid;
      f('schedule').setAttribute('aria-invalid', String(!r.valid));
      if (!r.valid) {
        schedOut.innerHTML = html`<span class="error-text">Invalid cron expression${r.description ? `: ${r.description}` : ''}</span>`;
      } else {
        const next = (r.next || []).slice(0, 3).map((d) => html`<li class="mono">${formatDateTime(d)}</li>`).join('');
        schedOut.innerHTML = html`<span class="ok-text">${r.description || 'Valid'}</span>
          <span class="dim"> — next runs:</span><ul class="next-runs">${raw(next)}</ul>`;
      }
    } catch (err) {
      if (seq !== cronSeq) return;
      cronValid = false;
      schedOut.innerHTML = html`<span class="error-text">${errorMessage(err)}</span>`;
    }
  };
  const validateDebounced = debounce(validateCron, 300);
  f('schedule').addEventListener('input', validateDebounced);
  form.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
    f('schedule').value = c.dataset.expr;
    validateCron();
  }));
  validateCron();

  const showError = (msg) => {
    errorBox.textContent = msg;
    errorBox.classList.toggle('hidden', !msg);
  };

  const collect = () => {
    const m = form.querySelector('input[name="mode"]:checked')?.value || 'structured';
    const body = {
      domain: f('domain').value === ADD ? '' : f('domain').value,
      subdomain: f('subdomain').value.trim().toLowerCase(),
      description: f('description').value.trim(),
      mode: m,
      schedule: f('schedule').value.trim().replace(/\s+/g, ' '),
      enabled: f('enabled').checked,
    };
    if (m === 'structured') {
      if (f('ownPassword').checked) {
        const pw = f('password').value;
        if (pw) body.password = pw;
      } else if (editing && job.hasPassword) {
        body.useDomainPassword = true; // drop the job's own password, use the domain's
      }
    } else {
      body.rawCommand = f('rawCommand').value.trim();
    }
    return body;
  };

  const validate = (body) => {
    const errs = [];
    const mark = (name, bad) => f(name).setAttribute('aria-invalid', String(!!bad));
    mark('domain', !body.domain);
    if (!body.domain) errs.push('Choose a domain, or add one with "+ Add domain…".');
    mark('subdomain', !SUB_RE.test(body.subdomain));
    if (!SUB_RE.test(body.subdomain)) errs.push('Enter a valid subdomain label (e.g. home, @ for the root).');
    const dup = duplicateOf();
    if (dup) { errs.push(`A job for ${fqdn(dup.subdomain, dup.domain)} already exists.`); mark('subdomain', true); }
    const keepsOwn = editing && job.hasPassword && job.domain === body.domain && f('ownPassword').checked;
    const ok = body.mode !== 'structured' || !body.domain || body.password || keepsOwn
      || (!f('ownPassword').checked && savedDomains.has(body.domain));
    if (!ok) {
      errs.push(f('ownPassword').checked
        ? 'Enter the password for this job.'
        : `No Dynamic DNS password is saved for ${body.domain}. Add it in Settings → Domains, or tick "Use a different password".`);
    }
    mark('password', !ok && f('ownPassword').checked);
    if (body.mode === 'shell' && !body.rawCommand) { errs.push('Enter the raw command.'); mark('rawCommand', true); } else mark('rawCommand', false);
    if (!cronValid) errs.push('Fix the cron schedule.');
    return errs;
  };

  return new Promise((resolve) => {
    const modal = openModal({
      title: editing ? `Edit ${fqdn(job.subdomain, job.domain)}` : 'Add entry',
      body: form,
      actions: [
        { label: 'Cancel', value: null },
        {
          label: editing ? 'Save changes' : 'Create entry',
          variant: 'primary',
          onClick: async ({ close, button }) => {
            showError('');
            const body = collect();
            const errs = validate(body);
            if (errs.length) { showError(errs.join(' ')); return; }
            const restore = busy(button, 'Saving…');
            let saved;
            try {
              saved = editing ? await put(`/api/jobs/${job.id}`, body) : await post('/api/jobs', body);
            } catch (err) {
              restore();
              showError(errorMessage(err));
              return;
            }
            toast(`${editing ? 'Saved' : 'Created'} ${fqdn(saved.subdomain, saved.domain)}`, { type: 'ok' });
            const wantNamecheap = f('createAtNamecheap').checked;
            close(saved);
            if (wantNamecheap) await createAtNamecheap(saved, liveIp);
          },
        },
      ],
    });
    // Enter in a text input submits.
    form.addEventListener('submit', (e) => { e.preventDefault(); modal.foot.querySelector('.btn-primary')?.click(); });
    modal.result.then(resolve);
    setTimeout(() => f(editing ? 'description' : 'subdomain').focus(), 30);
  });
}

/**
 * "Create this subdomain at Namecheap" for a saved job: preview → diff → apply.
 * Any failure opens a dialog with the reason and a Retry button (instead of a toast
 * that disappears). The outcome is also stored on the job, so the table shows it
 * and offers a retry later.
 */
export async function createAtNamecheap(job, liveIp) {
  const name = fqdn(job.subdomain, job.domain);
  for (;;) {
    let preview;
    try {
      preview = await requestPreview({ domain: job.domain, host: job.subdomain, action: 'add', ip: liveIp || undefined, jobId: job.id });
    } catch (err) {
      const next = await namecheapErrorModal(name, err);
      if (next === 'retry') continue;
      if (next === 'settings') await openSettings();
      return false;
    }
    if (!(preview.added || []).length) {
      toast(`${name} already exists at Namecheap — nothing to add.`, { type: 'info' });
      return true;
    }
    return showDiffModal(preview, { title: `Create ${name} at Namecheap` });
  }
}

function namecheapErrorModal(name, err) {
  const notConfigured = err && err.code === 'NAMECHEAP_NOT_CONFIGURED';
  const box = el('div', { class: 'callout err', role: 'alert' });
  box.textContent = errorMessage(err);
  const body = [
    el('p', { text: `The job was saved, but ${name} was not created at Namecheap.` }),
    box,
    el('p', { class: 'dim', text: 'You can retry now, or later with the cloud button on the job’s row. Details are in Activity.' }),
  ];
  const actions = [{ label: 'Close', value: 'close' }];
  if (notConfigured || err?.code === 'NAMECHEAP') actions.push({ label: 'Open settings', value: 'settings' });
  actions.push({ label: 'Retry', value: 'retry', variant: 'primary' });
  return openModal({ title: 'Namecheap step failed', body, actions }).result;
}
