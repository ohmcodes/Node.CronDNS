// Namecheap host-record management: preview -> apply, backups, restore.
import { Router } from 'express';
import { createPreview, applyPreview, listBackups, restoreBackup } from '../functions/namecheapApi.js';
import { badRequest } from '../libs/errors.js';
import { normalizeDomain, normalizeHost } from '../libs/validate.js';
import { getJobRow } from '../functions/jobs.js';
import { requireStepUp } from '../functions/stepUp.js';

const router = Router();

// Optional jobId: the "create this subdomain at Namecheap" flow of a job. The
// outcome is then stored on that job (shown in the table, with a retry button).
router.post('/preview', async (req, res) => {
  const { domain, host, action, ip, ttl } = req.body || {};
  if (typeof domain !== 'string' || typeof host !== 'string') throw badRequest('domain and host are required');
  let jobId;
  if (req.body?.jobId !== undefined && req.body.jobId !== null) {
    const row = getJobRow(req.body.jobId); // 404 if missing
    if (row.domain !== normalizeDomain(domain) || row.subdomain !== normalizeHost(host)) {
      throw badRequest('jobId does not match domain and host');
    }
    jobId = row.id;
  }
  res.json(await createPreview({ domain, host, action, ip, ttl, jobId }));
});

// Every write to Namecheap needs a fresh 2FA code (body.totp); see functions/stepUp.js.
router.post('/apply', requireStepUp('Namecheap DNS change'), async (req, res) => {
  const previewId = req.body?.previewId;
  if (typeof previewId !== 'string' || !previewId) throw badRequest('previewId is required');
  const { backupFile } = await applyPreview(previewId);
  res.json({ ok: true, backupFile });
});

router.get('/backups', (req, res) => {
  res.json(listBackups(typeof req.query.domain === 'string' && req.query.domain ? req.query.domain : undefined));
});

router.post('/restore', requireStepUp('Namecheap DNS restore'), async (req, res) => {
  const file = req.body?.file;
  if (typeof file !== 'string' || !file) throw badRequest('file is required');
  res.json(await restoreBackup(file));
});

export default router;
