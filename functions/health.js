// Subdomain health check.
//   red   : the name does not resolve (no A record).
//   amber : resolves but to a different IP than our live IP, or no HTTP(S) answer.
//   green : resolves to the live IP (when known) and answers HTTP(S) with any status.
import dns from 'node:dns';
import { db } from '../libs/db.js';
import { bus } from '../libs/events.js';
import { config } from '../libs/config.js';
import { logger } from '../libs/logger.js';
import { fqdn } from '../libs/validate.js';
import { currentIp } from './ip.js';

const resolver = new dns.promises.Resolver({ timeout: 4000, tries: 2 });

async function probe(url, timeoutMs) {
  for (const method of ['HEAD', 'GET']) {
    try {
      const res = await fetch(url, { method, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      // Drain the body so the socket is released.
      res.body?.cancel?.().catch(() => {});
      // Some servers reject HEAD with 405/501; fall back to GET in that case.
      if (method === 'HEAD' && (res.status === 405 || res.status === 501)) continue;
      return res.status;
    } catch {
      // Network/TLS/timeout failure: no point retrying with GET.
      return null;
    }
  }
  return null;
}

export async function checkHealth(name, expectedIp = currentIp(), { timeoutMs = 5000 } = {}) {
  const checkedAt = new Date().toISOString();
  let addresses = [];
  try {
    addresses = await resolver.resolve4(name);
  } catch {
    return { status: 'red', resolvedIp: null, httpStatus: null, checkedAt };
  }
  const resolvedIp = addresses[0] ?? null;
  if (!resolvedIp) return { status: 'red', resolvedIp: null, httpStatus: null, checkedAt };

  let httpStatus = await probe(`https://${name}/`, timeoutMs);
  if (httpStatus === null) httpStatus = await probe(`http://${name}/`, timeoutMs);

  const ipMatches = !expectedIp || addresses.includes(expectedIp);
  const status = ipMatches && httpStatus !== null ? 'green' : 'amber';
  return { status, resolvedIp, httpStatus, checkedAt };
}

let timer = null;
let inFlight = false;

export async function checkAllJobs() {
  if (inFlight) return;
  inFlight = true;
  try {
    const rows = db.prepare('SELECT id, domain, subdomain FROM jobs').all();
    // Small concurrency limit keeps DNS/HTTP bursts polite.
    const queue = [...rows];
    const worker = async () => {
      while (queue.length) {
        const r = queue.shift();
        try {
          const h = await checkHealth(fqdn(r.subdomain, r.domain));
          db.prepare('UPDATE jobs SET health_json = ? WHERE id = ?').run(JSON.stringify(h), r.id);
        } catch (err) {
          logger.debug(`Health check failed for job ${r.id}`, err.message);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, worker));
    if (rows.length) bus.emit('jobs.changed');
  } finally {
    inFlight = false;
  }
}

/** Check one job immediately (e.g. after create/update). */
export async function checkJob(id) {
  const r = db.prepare('SELECT id, domain, subdomain FROM jobs WHERE id = ?').get(Number(id));
  if (!r) return;
  const h = await checkHealth(fqdn(r.subdomain, r.domain));
  db.prepare('UPDATE jobs SET health_json = ? WHERE id = ?').run(JSON.stringify(h), r.id);
  bus.emit('jobs.changed');
}

export function startHealthMonitor() {
  // Delay the first sweep a little so the IP monitor has a value to compare to.
  setTimeout(() => checkAllJobs().catch(() => {}), 5000).unref();
  timer = setInterval(() => checkAllJobs().catch(() => {}), config.healthCheckSeconds * 1000);
  timer.unref();
}

export function stopHealthMonitor() {
  if (timer) clearInterval(timer);
}
