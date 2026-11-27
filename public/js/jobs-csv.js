// Jobs CSV import/export dialogs (dashboard).
//
// Export: without secrets it's a plain GET download. Ticking "include DDNS
//   passwords and shell commands" asks for a 2FA code and POSTs instead.
// Import: pick a .csv file → server dry run (/api/jobs/import/preview) shows what
//   each row would do → 2FA code → apply (/api/jobs/import).
import { ApiError, getCsrfToken, errorMessage } from './api.js';
import { openModal, totpField, isStepUpError } from './modal.js';
import { el, html, raw, busy } from './util.js';
import { toast } from './toast.js';

const TEMPLATE = 'domain,subdomain,description,mode,schedule,enabled,ddns_password,raw_command\r\n'
  + 'example.com,home,Home router,structured,*/5 * * * *,true,YOUR-DDNS-PASSWORD,\r\n';

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function filenameFrom(res, fallback) {
  const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '');
  return m ? m[1] : fallback;
}

// fetch() wrapper for the non-JSON requests here (CSV bodies / CSV downloads).
async function send(path, { method = 'POST', body, contentType = 'application/json', headers = {} } = {}) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { 'content-type': contentType, 'x-csrf-token': await getCsrfToken(), ...headers },
    body,
  });
  if (res.status === 401) { location.assign('/login'); return new Promise(() => {}); }
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    throw new ApiError(res.status, data);
  }
  return res;
}

function showError(box, msg) {
  box.textContent = msg;
  box.classList.remove('hidden');
}

// ------------------------------------------------------------------ export

export function openExportModal() {
  const cb = el('input', { type: 'checkbox' });
  const code = totpField({ hint: 'Required to include secrets. Enter the current code from your authenticator app.' });
  code.node.classList.add('hidden');
  const warn = el('div', { class: 'callout warn hidden' });
  warn.innerHTML = html`The file will contain your DDNS passwords and shell commands <b>in plain text</b>. Store it somewhere safe and delete it when you are done.`;
  const errorBox = el('div', { class: 'callout err hidden', role: 'alert' });
  cb.addEventListener('change', () => {
    code.node.classList.toggle('hidden', !cb.checked);
    warn.classList.toggle('hidden', !cb.checked);
    if (cb.checked) code.focus();
  });

  openModal({
    title: 'Export jobs to CSV',
    body: [
      el('p', { class: 'dim', text: 'Downloads every job as a CSV file you can edit in a spreadsheet and import again, here or on another CronDNS.' }),
      el('label', { class: 'check' }, cb, el('span', { text: 'Include DDNS passwords and shell commands' })),
      warn,
      code.node,
      errorBox,
    ],
    actions: [
      { label: 'Cancel', value: null },
      {
        label: 'Download CSV',
        variant: 'primary',
        onClick: async ({ close, button }) => {
          errorBox.classList.add('hidden');
          if (!cb.checked) {
            // Plain GET: the browser downloads it directly.
            const a = el('a', { href: '/api/jobs/export.csv', download: '' });
            document.body.append(a);
            a.click();
            a.remove();
            close(true);
            return;
          }
          if (!code.value()) { showError(errorBox, 'Enter your 2FA code to include secrets.'); code.focus(); return; }
          const restore = busy(button, 'Exporting…');
          try {
            const res = await send('/api/jobs/export.csv', { body: JSON.stringify({ totp: code.value() }) });
            downloadBlob(await res.blob(), filenameFrom(res, 'crondns-jobs.csv'));
            toast('Exported jobs including secrets', { type: 'ok' });
            close(true);
          } catch (err) {
            restore();
            if (isStepUpError(err)) { code.clear(); code.focus(); }
            showError(errorBox, `Export failed: ${errorMessage(err)}`);
          }
        },
      },
    ],
  });
}

// ------------------------------------------------------------------ import

const ACTION_BADGE = { create: 'ok', update: 'warn', unchanged: 'muted', error: 'error' };

function previewTable(rows) {
  const body = rows.map((r) => html`<tr class="import-${r.action}">
      <td class="mono">${r.line}</td>
      <td><span class="badge ${ACTION_BADGE[r.action] || 'muted'}">${r.action}</span></td>
      <td class="mono">${r.subdomain || '—'}.${r.domain || '—'}</td>
      <td>${r.error || (r.changes ? `changes: ${r.changes.join(', ')}` : '')}</td>
    </tr>`).join('');
  const wrap = el('div', { class: 'table-wrap import-preview' });
  wrap.innerHTML = html`<table class="hosts">
    <thead><tr><th scope="col">Line</th><th scope="col">Action</th><th scope="col">Host</th><th scope="col">Details</th></tr></thead>
    <tbody>${raw(body)}</tbody></table>`;
  return wrap;
}

/** onDone() is called after a successful import (to refresh the table). */
export function openImportModal({ onDone } = {}) {
  let csvText = null;
  let counts = null;
  const file = el('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'CSV file' });
  const template = el('a', { href: '#', text: 'Download a template' });
  template.addEventListener('click', (e) => {
    e.preventDefault();
    downloadBlob(new Blob([TEMPLATE], { type: 'text/csv' }), 'crondns-jobs-template.csv');
  });
  const help = el('p', { class: 'dim' });
  help.innerHTML = html`Columns: <code>domain</code>, <code>subdomain</code>, <code>schedule</code> (required), and optionally <code>description</code>, <code>mode</code>, <code>enabled</code>, <code>ddns_password</code>, <code>raw_command</code>. Rows match existing jobs by domain + subdomain; a blank password keeps the stored one. `;
  help.append(template, '.');
  const summary = el('div', { class: 'diff-summary hidden' });
  const previewBox = el('div');
  const code = totpField();
  code.node.classList.add('hidden');
  const errorBox = el('div', { class: 'callout err hidden', role: 'alert' });

  let importBtn = null;
  const setReady = (ready) => {
    if (!importBtn) return;
    importBtn.disabled = !ready;
    code.node.classList.toggle('hidden', !ready);
  };

  file.addEventListener('change', async () => {
    errorBox.classList.add('hidden');
    previewBox.replaceChildren();
    summary.classList.add('hidden');
    csvText = null;
    setReady(false);
    const f = file.files && file.files[0];
    if (!f) return;
    if (f.size > 1024 * 1024) { showError(errorBox, 'File is larger than 1 MB.'); return; }
    try {
      const text = await f.text();
      const res = await send('/api/jobs/import/preview', { body: text, contentType: 'text/csv' });
      const data = await res.json();
      counts = data.counts;
      csvText = text;
      summary.replaceChildren(
        el('span', { class: 'badge ok', text: `${counts.create} new` }),
        el('span', { class: 'badge warn', text: `${counts.update} updated` }),
        el('span', { class: 'badge muted', text: `${counts.unchanged} unchanged` }),
        el('span', { class: 'badge error', text: `${counts.error} with errors (skipped)` }),
      );
      summary.classList.remove('hidden');
      previewBox.append(previewTable(data.rows));
      const ready = counts.create + counts.update > 0;
      setReady(ready);
      if (ready) code.focus();
      else showError(errorBox, 'Nothing to import: every row is unchanged or has an error.');
    } catch (err) {
      showError(errorBox, `Could not read the file: ${errorMessage(err)}`);
    }
  });

  const m = openModal({
    title: 'Import jobs from CSV',
    wide: true,
    body: [help, el('div', { class: 'field' }, el('label', { class: 'label', text: 'CSV file' }), file), summary, previewBox, code.node, errorBox],
    actions: [
      { label: 'Cancel', value: null },
      {
        label: 'Import',
        variant: 'primary',
        onClick: async ({ close, button }) => {
          if (!csvText) return;
          if (!code.value()) { showError(errorBox, 'Enter your 2FA code to confirm.'); code.focus(); return; }
          const restore = busy(button, 'Importing…');
          errorBox.classList.add('hidden');
          try {
            const res = await send('/api/jobs/import', {
              body: csvText,
              contentType: 'text/csv',
              headers: { 'x-2fa-code': code.value() },
            });
            const r = await res.json();
            const failed = (r.failed || []).length;
            toast(`Imported: ${r.created} created, ${r.updated} updated, ${r.unchanged} unchanged, ${r.skipped + failed} skipped`, {
              type: failed || r.skipped ? 'warn' : 'ok',
            });
            close(true);
            onDone?.();
          } catch (err) {
            restore();
            if (isStepUpError(err)) { code.clear(); code.focus(); }
            showError(errorBox, `Import failed: ${errorMessage(err)}`);
          }
        },
      },
    ],
  });
  importBtn = m.foot.querySelector('.btn-primary');
  importBtn.disabled = true;
}
