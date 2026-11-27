// Create / edit job form (modal), with live cron validation and the optional
// "also create this subdomain at Namecheap" preview → diff → apply flow.
import { get, post, put, errorMessage } from './api.js';
import { openModal } from './modal.js';
import { el, html, raw, debounce, busy, formatDateTime, fqdn } from './util.js';
import { toast } from './toast.js';
import { requestPreview, showDiffModal } from './dns-diff.js';

const PRESETS = [
  { label: 'Every 5m', expr: '*/5 * * * *' },
  { label: 'Every 15m', expr: '*/15 * * * *' },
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
        <input id="${id('domain')}" name="domain" required autocomplete="off" spellcheck="false" placeholder="example.com">
      </div>
      <div class="field">
        <label class="label" for="${id('sub')}">Subdomain</label>
        <input id="${id('sub')}" name="subdomain" required autocomplete="off" spellcheck="false" placeholder="home">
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
      <label class="label" for="${id('pw')}">Dynamic DNS password</label>
      <input id="${id('pw')}" name="password" type="password" autocomplete="new-password" spellcheck="false">
      <p class="hint">From Namecheap → Domain List → Manage → Advanced DNS → Dynamic DNS. ${raw(editing ? 'Leave empty to keep the stored password.' : '')}</p>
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

  // Initial values
  f('domain').value = job?.domain || '';
  f('subdomain').value = job?.subdomain || '';
  f('description').value = job?.description || '';
  f('schedule').value = job?.schedule || '*/5 * * * *';
  f('enabled').checked = job ? !!job.enabled : true;
  const mode = job?.mode === 'shell' && allowShell ? 'shell' : 'structured';
  form.querySelector(`input[name="mode"][value="${mode}"]`).checked = true;
  f('rawCommand').value = job?.rawCommand || '';
  f('rawCommand').placeholder = EXAMPLE;
  f('password').placeholder = editing && job.hasPassword ? 'unchanged' : 'Dynamic DNS password';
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
      domain: f('domain').value.trim().toLowerCase(),
      subdomain: f('subdomain').value.trim().toLowerCase(),
      description: f('description').value.trim(),
      mode: m,
      schedule: f('schedule').value.trim().replace(/\s+/g, ' '),
      enabled: f('enabled').checked,
    };
    if (m === 'structured') {
      const pw = f('password').value;
      if (pw) body.password = pw;
    } else {
      body.rawCommand = f('rawCommand').value.trim();
    }
    return body;
  };

  const validate = (body) => {
    const errs = [];
    const mark = (name, bad) => f(name).setAttribute('aria-invalid', String(!!bad));
    mark('domain', !DOMAIN_RE.test(body.domain));
    if (!DOMAIN_RE.test(body.domain)) errs.push('Enter a valid domain (e.g. example.com).');
    else if (looksLikeSubdomain(body.domain)) { f('domain').setAttribute('aria-invalid', 'true'); errs.push('Use the registered domain only (e.g. example.com); put the rest in Subdomain.'); }
    mark('subdomain', !SUB_RE.test(body.subdomain));
    if (!SUB_RE.test(body.subdomain)) errs.push('Enter a valid subdomain label (e.g. home, @ for the root).');
    if (body.mode === 'structured' && !editing && !body.password) { errs.push('The Dynamic DNS password is required.'); mark('password', true); } else mark('password', false);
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
    setTimeout(() => f(editing ? 'description' : 'domain').focus(), 30);
  });
}

async function createAtNamecheap(job, liveIp) {
  let preview;
  try {
    preview = await requestPreview({ domain: job.domain, host: job.subdomain, action: 'add', ip: liveIp || undefined });
  } catch (err) {
    toast(`Could not preview Namecheap change: ${errorMessage(err)}`, { type: 'error' });
    return;
  }
  if (!(preview.added || []).length) {
    toast(`${fqdn(job.subdomain, job.domain)} already exists at Namecheap — nothing to add.`, { type: 'info' });
    return;
  }
  await showDiffModal(preview, { title: `Create ${fqdn(job.subdomain, job.domain)} at Namecheap` });
}
