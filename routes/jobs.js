// Job CRUD, manual run, delete (optionally with Namecheap record removal), cron describe.
import express, { Router } from 'express';
import cronstrue from 'cronstrue';
import { Cron } from 'croner';
import { HttpError, badRequest } from '../libs/errors.js';
import { validateCron, normalizeHost } from '../libs/validate.js';
import { listJobs, getJob, getJobRow, createJob, updateJob, setJobEnabled, deleteJob, reorderJobs } from '../functions/jobs.js';
import { runJob, runAllJobs } from '../functions/scheduler.js';
import { checkJob } from '../functions/health.js';
import { getPreview, applyPreview } from '../functions/namecheapApi.js';
import { requireStepUp } from '../functions/stepUp.js';
import { exportJobsCsv, planImport, applyImport } from '../functions/jobsCsv.js';
import { logEvent } from '../libs/events.js';

const router = Router();

function parseId(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw badRequest('Invalid job id');
  return id;
}

router.get('/jobs', (req, res) => {
  res.json(listJobs());
});

router.post('/jobs', (req, res) => {
  const job = createJob(req.body);
  checkJob(job.id).catch(() => {});
  res.status(201).json(job);
});

// Run every enabled job now (trigger 'manual'). Returns a per-job summary.
router.post('/jobs/run-all', async (req, res) => {
  res.json(await runAllJobs('manual'));
});

// Manual order from drag & drop: { ids: [jobId, ...] } in the new order.
router.put('/jobs/order', (req, res) => {
  res.json(reorderJobs(req.body?.ids));
});

// ---- CSV export / import (functions/jobsCsv.js). Declared before /jobs/:id. ----

// Optional job selection: ?ids=1,2,3 (GET) or { ids: [...] } (POST).
function parseIds(v) {
  const list = Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(',') : [];
  const ids = list.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return ids.length ? ids : null;
}

function sendCsv(res, csv) {
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="crondns-jobs-${stamp}.csv"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(csv);
}

// Without secrets: a plain download link is enough.
router.get('/jobs/export.csv', (req, res) => {
  const { csv, count } = exportJobsCsv({ includeSecrets: false, ids: parseIds(req.query.ids) });
  logEvent({ type: 'job.update', message: `Exported ${count} job(s) to CSV (without passwords)`, data: { count, includeSecrets: false } });
  sendCsv(res, csv);
});

// With DDNS passwords and shell commands: needs a fresh 2FA code.
router.post('/jobs/export.csv', requireStepUp('jobs export with secrets'), (req, res) => {
  const { csv, count } = exportJobsCsv({ includeSecrets: true, ids: parseIds(req.body?.ids) });
  logEvent({
    type: 'job.update',
    level: 'warn',
    message: `Exported ${count} job(s) to CSV including DDNS passwords and shell commands`,
    data: { count, includeSecrets: true },
  });
  sendCsv(res, csv);
});

// CSV uploads arrive as text/csv (up to 1 MB), not JSON.
const csvBody = express.text({ type: ['text/csv', 'text/plain', 'application/vnd.ms-excel'], limit: '1mb' });
const csvText = (req) => {
  if (typeof req.body !== 'string' || !req.body.trim()) throw badRequest('Send the CSV file as the request body (Content-Type: text/csv)');
  return req.body;
};

// Dry run: what would be created, updated, left alone or rejected. Changes nothing.
router.post('/jobs/import/preview', csvBody, (req, res) => {
  const { rows, counts } = planImport(csvText(req));
  res.json({ rows, counts });
});

// Apply: creates/updates the valid rows; needs a fresh 2FA code (X-2FA-Code header).
// ?onExisting=skip|replace decides what happens to jobs that already exist;
// ?lines=2,5,7 limits the import to those CSV lines.
router.post('/jobs/import', csvBody, requireStepUp('jobs CSV import'), (req, res) => {
  const onExisting = req.query.onExisting === 'skip' ? 'skip' : 'replace';
  const lines = parseIds(req.query.lines);
  const result = applyImport(csvText(req), { onExisting, lines });
  for (const row of result.rows) if (row.action === 'create' || row.action === 'update') {
    const job = listJobs().find((j) => j.domain === row.domain && j.subdomain === row.subdomain);
    if (job) checkJob(job.id).catch(() => {});
  }
  res.json(result);
});

router.get('/jobs/:id', (req, res) => {
  res.json(getJob(parseId(req)));
});

router.put('/jobs/:id', (req, res) => {
  const job = updateJob(parseId(req), req.body);
  checkJob(job.id).catch(() => {});
  res.json(job);
});

router.patch('/jobs/:id/enabled', (req, res) => {
  res.json(setJobEnabled(parseId(req), req.body?.enabled));
});

router.post('/jobs/:id/run', async (req, res) => {
  const id = parseId(req);
  getJobRow(id); // 404 if missing
  res.json(await runJob(id, 'manual'));
});

// Deleting needs a fresh 2FA code (body.totp); see functions/stepUp.js. The job is
// looked up first so a bad id is a 404 and doesn't burn the user's code.
router.delete('/jobs/:id', (req, res, next) => { getJobRow(parseId(req)); next(); }, requireStepUp('job delete'), async (req, res) => {
  const id = parseId(req);
  const row = getJobRow(id);
  const previewId = req.body?.previewId;
  let backupFile;
  if (previewId) {
    const p = getPreview(previewId);
    if (p.action !== 'remove' || p.domain !== row.domain || p.host !== normalizeHost(row.subdomain)) {
      throw badRequest('previewId does not match this job (expected a "remove" preview for its subdomain)');
    }
    try {
      backupFile = (await applyPreview(previewId)).backupFile ?? undefined;
    } catch (err) {
      // Contract: if the Namecheap change fails, the job is kept and we return 502.
      throw new HttpError(502, `DNS removal failed; job kept. ${err.message}`, err.code || 'NAMECHEAP');
    }
  }
  deleteJob(id, backupFile ? { backupFile } : {});
  res.json(backupFile ? { ok: true, backupFile } : { ok: true });
});

router.get('/cron/describe', (req, res) => {
  const v = validateCron(String(req.query.expr ?? ''));
  if (!v.valid) return res.json({ valid: false, description: v.error, next: [] });
  let description = '';
  try {
    description = cronstrue.toString(v.expr, { use24HourTimeFormat: true, verbose: false });
  } catch {
    description = v.expr;
  }
  const c = new Cron(v.expr, { paused: true });
  const next = c.nextRuns(3).map((d) => d.toISOString());
  c.stop();
  res.json({ valid: true, description, next });
});

export default router;
