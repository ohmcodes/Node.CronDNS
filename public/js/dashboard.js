// Dashboard screen entry point.
import { get, post, del, errorMessage } from './api.js';
import * as ws from './ws.js';
import { initLayout, ipStore, metaStore, onSettings } from './layout.js';
import { createJobsTable } from './jobs-table.js';
import { createMetricsPanel } from './metrics.js';
import { openJobForm, createAtNamecheap } from './job-form.js';
import { openSettings } from './settings.js';
import { openModal, confirmModal, totpField, isStepUpError } from './modal.js';
import { loadPrefs } from './prefs.js';
import { requestPreview, renderDiff } from './dns-diff.js';
import { openExportModal, openImportModal } from './jobs-csv.js';
import { el, html, busy, fqdn, timeAgo } from './util.js';
import { toast } from './toast.js';

const liveIp = () => (ipStore.get() && ipStore.get().ip) || null;

const table = createJobsTable(document.getElementById('jobs'), {
  pagerRoot: document.getElementById('jobs-pager'),
  getLiveIp: liveIp,
  onEdit: (job) => openJobForm({ job, meta: metaStore.get(), liveIp: liveIp() }).then((saved) => saved && table.upsert(saved)),
  onDelete: deleteFlow,
  onNamecheap: (job) => createAtNamecheap(job, liveIp()),
});
const metrics = createMetricsPanel(document.getElementById('metrics'));
table.attachColumnsMenu(document.getElementById('table-columns'));

// Run every enabled job now.
document.getElementById('run-all').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  const enabled = table.getJobs().filter((j) => j.enabled);
  if (!enabled.length) { toast('No enabled jobs to run.', { type: 'info' }); return; }
  const ok = await confirmModal({
    title: 'Run all jobs',
    message: `Run all ${enabled.length} enabled job${enabled.length === 1 ? '' : 's'} now? Each one sends a Dynamic DNS update with the live IP.`,
    confirmLabel: 'Run all',
  });
  if (!ok) return;
  const ids = enabled.map((j) => j.id);
  const restore = busy(button, 'Running…');
  table.setRunning(ids, true);
  try {
    const r = await post('/api/jobs/run-all', {});
    const failed = r.results.filter((x) => x.status !== 'ok');
    if (!failed.length) toast(`Run all: ${r.ok} of ${r.total} ok`, { type: 'ok' });
    else toast(`Run all: ${r.ok} of ${r.total} ok. Failed: ${failed.map((x) => `${x.fqdn} (${x.message})`).join('; ')}`, { type: 'error', timeout: 12000 });
  } catch (err) {
    toast(`Run all failed: ${errorMessage(err)}`, { type: 'error' });
  } finally {
    table.setRunning(ids, false);
    restore();
  }
});

// Live IP in the jobs table header
const ipValue = document.getElementById('table-ip');
const ipMeta = document.getElementById('table-ip-meta');
ipStore.subscribe((d) => {
  if (!d || !d.ip) return;
  if (ipValue.textContent !== d.ip && ipValue.textContent !== '…') {
    ipValue.parentElement.classList.remove('flash');
    void ipValue.offsetWidth;
    ipValue.parentElement.classList.add('flash');
  }
  ipValue.textContent = d.ip;
  ipMeta.textContent = d.changedAt ? `changed ${timeAgo(d.changedAt)}` : '';
  table.refresh(); // re-evaluate "DNS matches live IP"
});

document.getElementById('add-entry').addEventListener('click', async () => {
  const saved = await openJobForm({ job: null, meta: metaStore.get(), liveIp: liveIp() });
  if (saved) table.upsert(saved);
});

document.getElementById('export-jobs').addEventListener('click', () => openExportModal());
document.getElementById('import-jobs').addEventListener('click', () => openImportModal({
  onDone: async () => { try { table.setJobs(await get('/api/jobs')); } catch { /* WS 'jobs' will catch up */ } },
}));

onSettings(() => openSettings());

ws.on('jobs', (list) => table.setJobs(list));
ws.on('metrics', (m) => metrics.update(m));

// Delete always needs a fresh 2FA code (step-up). Without the Namecheap option the
// code is asked right here; with it, the code is asked on the DNS diff screen, which
// is the final confirmation.
async function deleteFlow(job) {
  const name = fqdn(job.subdomain, job.domain);
  const cb = el('input', { type: 'checkbox' });
  const code = totpField();
  const errorBox = el('div', { class: 'callout err hidden', role: 'alert' });
  const body = [
    el('p', { class: 'dim', text: `Delete the scheduled job for ${name}? This stops future Dynamic DNS updates.` }),
    el('label', { class: 'check' }, cb, el('span', { text: `Also delete ${name} from Namecheap` })),
    code.node,
    errorBox,
  ];

  const next = await new Promise((resolve) => {
    const m = openModal({
      title: 'Delete entry',
      body,
      actions: [
        { label: 'Cancel', value: false },
        {
          label: 'Delete',
          variant: 'danger',
          onClick: async ({ close, button }) => {
            if (cb.checked) { close('namecheap'); return; }
            if (!code.value()) { showError(errorBox, 'Enter your 2FA code to confirm.'); code.focus(); return; }
            const restore = busy(button, 'Deleting…');
            errorBox.classList.add('hidden');
            try {
              await del(`/api/jobs/${job.id}`, { totp: code.value() });
              table.remove(job.id);
              toast(`Deleted ${name}`, { type: 'ok' });
              close('done');
            } catch (err) {
              restore();
              if (isStepUpError(err)) { code.clear(); code.focus(); }
              showError(errorBox, `Delete failed: ${errorMessage(err)}`);
            }
          },
        },
      ],
    });
    // The code field moves to the next screen when Namecheap removal is ticked.
    const delBtn = m.foot.querySelector('.btn-danger');
    cb.addEventListener('change', () => {
      code.node.classList.toggle('hidden', cb.checked);
      errorBox.classList.add('hidden');
      delBtn.textContent = cb.checked ? 'Continue' : 'Delete';
    });
    code.focus();
    m.result.then(resolve);
  });
  if (next !== 'namecheap') return;

  let preview;
  try {
    preview = await requestPreview({ domain: job.domain, host: job.subdomain, action: 'remove' });
  } catch (err) {
    toast(`Could not preview Namecheap change: ${errorMessage(err)} — nothing was deleted.`, { type: 'error' });
    return;
  }

  const note = el('div', { class: 'callout warn' });
  note.innerHTML = html`Confirming deletes the job <b>and</b> replaces the host records for <b>${preview.domain}</b> at Namecheap (backup saved first). If Namecheap fails, the job is kept.`;
  if (!(preview.removed || []).length) {
    note.append(el('p', { text: `No records named "${job.subdomain}" were found at Namecheap; only the job will be removed.` }));
  }
  const dnsCode = totpField();
  const dnsError = el('div', { class: 'callout err hidden', role: 'alert' });

  openModal({
    title: `Delete ${name} + DNS records`,
    wide: true,
    body: [note, renderDiff(preview), dnsCode.node, dnsError],
    actions: [
      { label: 'Cancel', value: false },
      {
        label: 'Delete job & apply DNS',
        variant: 'danger',
        onClick: async ({ close, button }) => {
          if (!dnsCode.value()) { showError(dnsError, 'Enter your 2FA code to confirm.'); dnsCode.focus(); return; }
          const restore = busy(button, 'Deleting…');
          dnsError.classList.add('hidden');
          try {
            const r = await del(`/api/jobs/${job.id}`, { previewId: preview.previewId, totp: dnsCode.value() });
            table.remove(job.id);
            toast(`Deleted ${name} and updated Namecheap${r && r.backupFile ? ` (backup: ${r.backupFile})` : ''}`, { type: 'ok' });
            close(true);
          } catch (err) {
            restore();
            if (isStepUpError(err)) { dnsCode.clear(); dnsCode.focus(); }
            const msg = err.status === 502
              ? `Namecheap rejected the change — the job was KEPT. ${errorMessage(err)}`
              : `Delete failed: ${errorMessage(err)}`;
            showError(dnsError, msg);
            if (err.status === 502) toast(msg, { type: 'error' });
          }
        },
      },
    ],
  });
  dnsCode.focus();
}

function showError(box, msg) {
  box.textContent = msg;
  box.classList.remove('hidden');
}

(async function main() {
  await loadPrefs();
  await initLayout('dashboard');
  try {
    table.setJobs(await get('/api/jobs'));
  } catch (err) {
    toast(`Could not load jobs: ${errorMessage(err)}`, { type: 'error' });
  }
  // Deep link: /?settings=1 opens the settings modal (used from the Activity page).
  const params = new URLSearchParams(location.search);
  if (params.get('settings') === '1') {
    history.replaceState(null, '', location.pathname);
    openSettings();
  }
})();
