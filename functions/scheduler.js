// Cron scheduler. One croner instance per enabled job. Runs are serialized per
// job (an overlapping trigger is skipped) and every run is logged as job.run.
// An 'ip.change' on the bus runs every enabled job with trigger 'ip-change'.
import { Cron } from 'croner';
import { db } from '../libs/db.js';
import { bus, logEvent } from '../libs/events.js';
import { decrypt } from '../libs/crypto.js';
import { logger } from '../libs/logger.js';
import { config } from '../libs/config.js';
import { fqdn } from '../libs/validate.js';
import { runDdnsUpdate } from './ddns.js';
import { getDomainPassword } from './ddnsPasswords.js';
import { runShell } from './shellRunner.js';
import { currentIp, pollIp } from './ip.js';

const crons = new Map(); // jobId -> Cron
const running = new Set(); // jobIds currently executing
const rerunOnIp = new Set(); // jobIds that were busy when the IP changed

export function nextRunFor(jobId) {
  const c = crons.get(Number(jobId));
  const d = c?.nextRun();
  return d ? d.toISOString() : null;
}

export function isRunning(jobId) {
  return running.has(Number(jobId));
}

export function unscheduleJob(jobId) {
  const c = crons.get(Number(jobId));
  if (c) c.stop();
  crons.delete(Number(jobId));
}

/** (Re)create the cron for a job row; disabled jobs are just unscheduled. */
export function scheduleJob(row) {
  unscheduleJob(row.id);
  if (!row.enabled) return;
  try {
    const c = new Cron(row.schedule, { name: `job-${row.id}`, catch: true }, () => {
      runJob(row.id, 'schedule').catch((err) => logger.error(`Job ${row.id} failed`, err.message));
    });
    crons.set(row.id, c);
  } catch (err) {
    logger.error(`Invalid schedule for job ${row.id}: ${err.message}`);
  }
}

export function startScheduler() {
  const rows = db.prepare('SELECT id, schedule, enabled FROM jobs').all();
  for (const r of rows) scheduleJob(r);
  bus.on('ip.change', onIpChange);
  logger.info(`Scheduler started with ${crons.size} active job(s)`);
}

export function stopScheduler() {
  bus.off('ip.change', onIpChange);
  for (const c of crons.values()) c.stop();
  crons.clear();
}

async function onIpChange({ ip, previous, source }) {
  // The very first detection (no previous IP) does not trigger a mass update;
  // scheduled runs will pick it up. A real change updates everything now.
  if (!previous && source !== 'debug') return;
  const ids = db.prepare('SELECT id FROM jobs WHERE enabled = 1 ORDER BY id').all().map((r) => r.id);
  logger.info(`IP changed to ${ip}; running ${ids.length} enabled job(s)`);
  for (const id of ids) {
    try {
      await runJob(id, 'ip-change');
    } catch (err) {
      logger.error(`Job ${id} (ip-change) failed`, err.message);
    }
  }
}

/**
 * Execute a job now. Resolves { status, message, ip }.
 * trigger: 'schedule' | 'manual' | 'ip-change'.
 */
export async function runJob(jobId, trigger = 'manual') {
  const id = Number(jobId);
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  if (!row) return { status: 'error', message: 'Job not found', ip: null };
  if (running.has(id)) {
    // The in-flight run may have read the old IP; run again once it finishes.
    if (trigger === 'ip-change') rerunOnIp.add(id);
    return { status: 'error', message: 'Job is already running; skipped overlapping run', ip: currentIp() };
  }
  running.add(id);
  try {
    let ip = currentIp();
    if (!ip) ip = await pollIp();

    let result;
    if (row.mode === 'shell') {
      let raw = null;
      try {
        raw = decrypt(row.raw_command_enc);
      } catch {
        raw = null;
      }
      result = raw
        ? await runShell(raw, ip, { allow: config.allowShell })
        : { status: 'error', message: 'Shell command could not be decrypted', ip };
    } else {
      // The job's own password wins; otherwise the one saved for its domain.
      let password = null;
      try {
        password = row.password_enc ? decrypt(row.password_enc) : null;
      } catch {
        password = null;
      }
      if (!password) password = getDomainPassword(row.domain);
      result = await runDdnsUpdate({ host: row.subdomain, domain: row.domain, password, ip });
    }

    const at = new Date().toISOString();
    db.prepare(
      'UPDATE jobs SET last_run_at = ?, last_status = ?, last_message = ?, last_ip = ?, last_trigger = ? WHERE id = ?',
    ).run(at, result.status, String(result.message).slice(0, 1000), result.ip ?? null, trigger, id);

    const data = { trigger, ip: result.ip ?? null, status: result.status, fqdn: fqdn(row.subdomain, row.domain) };
    if (result.output !== undefined) {
      data.exitCode = result.exitCode;
      data.output = String(result.output).slice(0, 4000);
    }
    logEvent({
      type: 'job.run',
      level: result.status === 'ok' ? 'info' : 'error',
      jobId: id,
      message: `${fqdn(row.subdomain, row.domain)} [${trigger}]: ${result.message}`,
      data,
    });
    bus.emit('jobs.changed');
    return { status: result.status, message: result.message, ip: result.ip ?? null };
  } finally {
    running.delete(id);
    if (rerunOnIp.delete(id)) {
      setImmediate(() => runJob(id, 'ip-change').catch((err) => logger.error(`Job ${id} (ip-change) failed`, err.message)));
    }
  }
}

/**
 * Run every enabled job now, a few at a time. Resolves
 * { total, ok, error, results: [{ id, fqdn, status, message, ip }] }.
 */
export async function runAllJobs(trigger = 'manual', concurrency = 4) {
  const rows = db.prepare('SELECT id, domain, subdomain FROM jobs WHERE enabled = 1 ORDER BY sort_order, id').all();
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < rows.length) {
      const row = rows[next++];
      const r = await runJob(row.id, trigger).catch((err) => ({ status: 'error', message: err.message, ip: null }));
      results.push({ id: row.id, fqdn: fqdn(row.subdomain, row.domain), ...r });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, worker));
  const ok = results.filter((r) => r.status === 'ok').length;
  logEvent({
    type: 'job.run',
    level: ok === results.length ? 'info' : 'warn',
    message: `Run all: ${ok} of ${results.length} job(s) ok`,
    data: { trigger, total: results.length, ok, error: results.length - ok },
  });
  const order = new Map(rows.map((r, i) => [r.id, i]));
  results.sort((a, b) => order.get(a.id) - order.get(b.id));
  return { total: results.length, ok, error: results.length - ok, results };
}
