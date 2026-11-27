// Dashboard screen entry point.
import { get, del, errorMessage } from './api.js';
import * as ws from './ws.js';
import { initLayout, ipStore, metaStore, onSettings } from './layout.js';
import { createJobsTable } from './jobs-table.js';
import { createMetricsPanel } from './metrics.js';
import { openJobForm } from './job-form.js';
import { openSettings } from './settings.js';
import { confirmModal, openModal } from './modal.js';
import { requestPreview, renderDiff } from './dns-diff.js';
import { el, html, busy, fqdn, timeAgo } from './util.js';
import { toast } from './toast.js';

const liveIp = () => (ipStore.get() && ipStore.get().ip) || null;

const table = createJobsTable(document.getElementById('jobs'), {
  getLiveIp: liveIp,
  onEdit: (job) => openJobForm({ job, meta: metaStore.get(), liveIp: liveIp() }).then((saved) => saved && table.upsert(saved)),
  onDelete: deleteFlow,
});
const metrics = createMetricsPanel(document.getElementById('metrics'));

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

onSettings(() => openSettings());

ws.on('jobs', (list) => table.setJobs(list));
ws.on('metrics', (m) => metrics.update(m));

async function deleteFlow(job) {
  const name = fqdn(job.subdomain, job.domain);
  const answer = await confirmModal({
    title: 'Delete entry',
    message: `Delete the scheduled job for ${name}? This stops future Dynamic DNS updates.`,
    confirmLabel: 'Continue',
    danger: true,
    checkbox: { label: `Also delete ${name} from Namecheap`, checked: false },
  });
  if (!answer) return;

  if (!answer.checked) {
    try {
      await del(`/api/jobs/${job.id}`);
      table.remove(job.id);
      toast(`Deleted ${name}`, { type: 'ok' });
    } catch (err) {
      toast(`Delete failed: ${errorMessage(err)}`, { type: 'error' });
    }
    return;
  }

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
  const errorBox = el('div', { class: 'callout err hidden', role: 'alert' });

  openModal({
    title: `Delete ${name} + DNS records`,
    wide: true,
    body: [note, renderDiff(preview), errorBox],
    actions: [
      { label: 'Cancel', value: false },
      {
        label: 'Delete job & apply DNS',
        variant: 'danger',
        onClick: async ({ close, button }) => {
          const restore = busy(button, 'Deleting…');
          errorBox.classList.add('hidden');
          try {
            const r = await del(`/api/jobs/${job.id}`, { previewId: preview.previewId });
            table.remove(job.id);
            toast(`Deleted ${name} and updated Namecheap${r && r.backupFile ? ` (backup: ${r.backupFile})` : ''}`, { type: 'ok' });
            close(true);
          } catch (err) {
            restore();
            const msg = err.status === 502
              ? `Namecheap rejected the change — the job was KEPT. ${errorMessage(err)}`
              : `Delete failed: ${errorMessage(err)}`;
            errorBox.textContent = msg;
            errorBox.classList.remove('hidden');
            toast(msg, { type: 'error' });
          }
        },
      },
    ],
  });
}

(async function main() {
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
