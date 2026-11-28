// Namecheap setHosts preview → diff modal → apply.
import { post, errorMessage } from './api.js';
import { openModal, totpField, isStepUpError } from './modal.js';
import { el, html, raw, busy } from './util.js';
import { toast } from './toast.js';

const keyOf = (h) => `${h.name}|${h.type}|${h.address}|${h.mxPref ?? ''}`;

function hostTable(hosts, marks) {
  if (!hosts || !hosts.length) return el('p', { class: 'dim', text: 'No host records.' });
  const rows = hosts.map((h) => {
    const cls = marks.get(keyOf(h)) || '';
    return html`<tr class="${cls}"><td>${h.name}</td><td>${h.type}</td><td>${h.address}</td><td>${h.ttl ?? ''}</td><td>${h.mxPref ?? ''}</td></tr>`;
  }).join('');
  const wrap = el('div', { class: 'table-wrap' });
  wrap.innerHTML = html`<table class="hosts">
    <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Address</th><th scope="col">TTL</th><th scope="col">MX</th></tr></thead>
    <tbody>${raw(rows)}</tbody></table>`;
  return wrap;
}

/** Build the before/after diff view for a preview response. */
export function renderDiff(preview) {
  const removedKeys = new Set((preview.removed || []).map(keyOf));
  const addedKeys = new Set((preview.added || []).map(keyOf));
  const beforeMarks = new Map([...removedKeys].map((k) => [k, 'removed']));
  const afterMarks = new Map([...addedKeys].map((k) => [k, 'added']));

  const summary = el('div', { class: 'diff-summary' },
    el('span', { class: 'badge ok', text: `+${(preview.added || []).length} added` }),
    el('span', { class: 'badge error', text: `-${(preview.removed || []).length} removed` }),
    el('span', { class: 'badge muted', text: `${(preview.after || []).length} records after` }));

  const grid = el('div', { class: 'diff-grid' },
    el('section', {}, el('h3', { text: `Before (${(preview.before || []).length})` }), hostTable(preview.before, beforeMarks)),
    el('section', {}, el('h3', { text: `After (${(preview.after || []).length})` }), hostTable(preview.after, afterMarks)));

  return el('div', { class: 'form-grid' }, summary, grid);
}

/**
 * Show the diff and ask for confirmation.
 * Resolves true when confirmed (and, if `apply` is true, after POST /api/dns/apply succeeded).
 */
export async function showDiffModal(preview, { title, confirmLabel = 'Apply to Namecheap', apply = true, danger = false } = {}) {
  const note = el('div', { class: 'callout warn' });
  note.innerHTML = html`Namecheap <code>setHosts</code> replaces <b>all</b> host records for <b>${preview.domain}</b>. A backup of the current records is saved before applying. This preview expires in 5 minutes.`;
  const errorBox = el('div', { class: 'callout err hidden', role: 'alert' });
  // Writing to Namecheap needs a fresh 2FA code (step-up), sent as body.totp.
  const code = apply ? totpField() : null;

  return new Promise((resolve) => {
    const m = openModal({
      title: title || `DNS changes — ${preview.domain}`,
      wide: true,
      body: [note, renderDiff(preview), ...(code ? [code.node] : []), errorBox],
      actions: [
        { label: 'Cancel', value: false },
        {
          label: confirmLabel,
          variant: danger ? 'danger' : 'primary',
          onClick: async ({ close, button }) => {
            if (!apply) { close(true); return; }
            if (!code.value()) {
              errorBox.textContent = 'Enter your 2FA code to confirm.';
              errorBox.classList.remove('hidden');
              code.focus();
              return;
            }
            const restore = busy(button, 'Applying…');
            errorBox.classList.add('hidden');
            try {
              const res = await post('/api/dns/apply', { previewId: preview.previewId, totp: code.value() });
              toast(`Namecheap updated for ${preview.domain}${res && res.backupFile ? ` (backup: ${res.backupFile})` : ''}`, { type: 'ok' });
              close(true);
            } catch (err) {
              restore();
              if (isStepUpError(err)) { code.clear(); code.focus(); }
              errorBox.textContent = `Namecheap update failed: ${errorMessage(err)}`;
              errorBox.classList.remove('hidden');
            }
          },
        },
      ],
    });
    if (code) code.focus();
    m.result.then((v) => resolve(!!v));
  });
}

/** POST /api/dns/preview and return the preview, or throw. */
export function requestPreview({ domain, host, action, ip, ttl, jobId }) {
  const body = { domain, host, action };
  if (jobId) body.jobId = jobId; // the job records the outcome (table badge + retry)
  if (ip) body.ip = ip;
  if (ttl) body.ttl = ttl;
  return post('/api/dns/preview', body);
}
