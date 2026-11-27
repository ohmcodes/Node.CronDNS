// Job CRUD, manual run, delete (optionally with Namecheap record removal), cron describe.
import { Router } from 'express';
import cronstrue from 'cronstrue';
import { Cron } from 'croner';
import { HttpError, badRequest } from '../libs/errors.js';
import { validateCron, normalizeHost } from '../libs/validate.js';
import { listJobs, getJob, getJobRow, createJob, updateJob, setJobEnabled, deleteJob } from '../functions/jobs.js';
import { runJob } from '../functions/scheduler.js';
import { checkJob } from '../functions/health.js';
import { getPreview, applyPreview } from '../functions/namecheapApi.js';
import { requireStepUp } from '../functions/stepUp.js';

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
