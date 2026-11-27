// Namecheap host-record management: preview -> apply, backups, restore.
import { Router } from 'express';
import { createPreview, applyPreview, listBackups, restoreBackup } from '../functions/namecheapApi.js';
import { badRequest } from '../libs/errors.js';

const router = Router();

router.post('/preview', async (req, res) => {
  const { domain, host, action, ip, ttl } = req.body || {};
  if (typeof domain !== 'string' || typeof host !== 'string') throw badRequest('domain and host are required');
  res.json(await createPreview({ domain, host, action, ip, ttl }));
});

router.post('/apply', async (req, res) => {
  const previewId = req.body?.previewId;
  if (typeof previewId !== 'string' || !previewId) throw badRequest('previewId is required');
  const { backupFile } = await applyPreview(previewId);
  res.json({ ok: true, backupFile });
});

router.get('/backups', (req, res) => {
  res.json(listBackups(typeof req.query.domain === 'string' && req.query.domain ? req.query.domain : undefined));
});

router.post('/restore', async (req, res) => {
  const file = req.body?.file;
  if (typeof file !== 'string' || !file) throw badRequest('file is required');
  res.json(await restoreBackup(file));
});

export default router;
