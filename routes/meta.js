// App metadata, current public IP, and the dev-only IP-change simulator.
import { Router } from 'express';
import { createRequire } from 'node:module';
import { config } from '../libs/config.js';
import { badRequest } from '../libs/errors.js';
import { isIPv4 } from '../libs/validate.js';
import { getIpState, applyIp } from '../functions/ip.js';
import { inDocker } from '../functions/metrics.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');
const startedAt = new Date();

export function getMeta() {
  return {
    version: pkg.version,
    startedAt: startedAt.toISOString(),
    uptimeSec: Math.round((Date.now() - startedAt.getTime()) / 1000),
    inDocker,
    allowShell: config.allowShell,
    nodeVersion: process.version,
  };
}

const router = Router();

router.get('/meta', (req, res) => {
  res.json(getMeta());
});

router.get('/ip', (req, res) => {
  res.json(getIpState());
});

if (config.isDev) {
  // Simulate a public IP change; triggers every enabled job (trigger 'ip-change').
  router.post('/debug/ip', (req, res) => {
    const ip = req.body?.ip;
    if (!isIPv4(ip)) throw badRequest('ip must be a valid IPv4 address');
    const changed = applyIp(ip, { source: 'debug' });
    res.json({ ...getIpState(), changed });
  });
}

export default router;
