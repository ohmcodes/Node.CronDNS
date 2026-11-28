// Namecheap API credentials and saved Dynamic DNS passwords.
// Secrets (API key, DDNS passwords) are write-only: never returned.
import { Router } from 'express';
import { config } from '../libs/config.js';
import { db } from '../libs/db.js';
import { logEvent, bus } from '../libs/events.js';
import { badRequest } from '../libs/errors.js';
import { normalizeDomain } from '../libs/validate.js';
import { getNamecheapSettings, saveNamecheapSettings } from '../functions/namecheapApi.js';
import { listDomainPasswords, setDomainPassword, removeDomainPassword } from '../functions/ddnsPasswords.js';

const router = Router();

/** Saved DDNS passwords plus how many structured jobs rely on each one. */
function ddnsPasswordsView() {
  const usage = db
    .prepare("SELECT domain, COUNT(*) AS n FROM jobs WHERE mode = 'structured' AND password_enc IS NULL GROUP BY domain")
    .all();
  const uses = new Map(usage.map((r) => [r.domain, r.n]));
  return listDomainPasswords().map((p) => ({ ...p, jobs: uses.get(p.domain) || 0 }));
}

const view = () => ({ namecheap: getNamecheapSettings(), ddnsPasswords: ddnsPasswordsView(), allowShell: config.allowShell });

router.get('/', (req, res) => {
  res.json(view());
});

router.put('/', (req, res) => {
  const nc = req.body?.namecheap;
  if (!nc || typeof nc !== 'object') throw badRequest('namecheap settings object is required');
  const saved = saveNamecheapSettings(nc);
  logEvent({
    type: 'system',
    message: 'Namecheap API settings updated',
    data: {
      username: saved.username,
      sandbox: saved.sandbox,
      clientIp: saved.clientIp || null,
      apiKeyChanged: typeof nc.apiKey === 'string' && nc.apiKey.trim() !== '',
    },
  });
  res.json(view());
});

// Save or replace the Dynamic DNS password for a domain.
router.put('/ddns-passwords/:domain', (req, res) => {
  const domain = normalizeDomain(req.params.domain);
  const password = req.body?.password;
  const existed = listDomainPasswords().some((p) => p.domain === domain);
  setDomainPassword(domain, typeof password === 'string' ? password : '');
  logEvent({ type: 'system', message: `${existed ? 'Replaced' : 'Saved'} the Dynamic DNS password for ${domain}`, data: { domain } });
  bus.emit('jobs.changed'); // passwordSource may change
  res.json(view());
});

router.delete('/ddns-passwords/:domain', (req, res) => {
  const domain = normalizeDomain(req.params.domain);
  removeDomainPassword(domain);
  logEvent({ type: 'system', level: 'warn', message: `Removed the saved Dynamic DNS password for ${domain}`, data: { domain } });
  bus.emit('jobs.changed');
  res.json(view());
});

export default router;
