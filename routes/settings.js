// Namecheap API credentials. The API key is write-only (never returned).
import { Router } from 'express';
import { config } from '../libs/config.js';
import { logEvent } from '../libs/events.js';
import { badRequest } from '../libs/errors.js';
import { getNamecheapSettings, saveNamecheapSettings } from '../functions/namecheapApi.js';

const router = Router();

router.get('/', (req, res) => {
  res.json({ namecheap: getNamecheapSettings(), allowShell: config.allowShell });
});

router.put('/', (req, res) => {
  const nc = req.body?.namecheap;
  if (!nc || typeof nc !== 'object') throw badRequest('namecheap settings object is required');
  const saved = saveNamecheapSettings(nc);
  logEvent({
    type: 'system',
    message: 'Namecheap API settings updated',
    data: {
      apiUser: saved.apiUser,
      sandbox: saved.sandbox,
      clientIp: saved.clientIp || null,
      apiKeyChanged: typeof nc.apiKey === 'string' && nc.apiKey.trim() !== '',
    },
  });
  res.json({ namecheap: saved, allowShell: config.allowShell });
});

export default router;
