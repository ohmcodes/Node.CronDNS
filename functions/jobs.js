// Job persistence, validation and the public Job DTO (see docs/API.md).
// Secrets (DDNS password, shell command) are stored encrypted and only the
// masked/derived forms leave this module.
import { db, transaction } from '../libs/db.js';
import { encrypt, decrypt } from '../libs/crypto.js';
import { config } from '../libs/config.js';
import { HttpError, badRequest, notFound } from '../libs/errors.js';
import { isDomain, isHost, validateCron, normalizeDomain, normalizeHost, fqdn } from '../libs/validate.js';
import { bus, logEvent } from '../libs/events.js';
import { maskedCommand } from './ddns.js';
import { splitDomain } from './namecheapApi.js';
import { nextRunFor, scheduleJob, unscheduleJob } from './scheduler.js';
import { hasDomainPassword, setDomainPassword } from './ddnsPasswords.js';

function parseJson(s) {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

export function toJobDto(row) {
  let rawCommand = null;
  if (row.mode === 'shell' && row.raw_command_enc) {
    try {
      rawCommand = decrypt(row.raw_command_enc);
    } catch {
      rawCommand = null;
    }
  }
  const health = parseJson(row.health_json) || { status: 'unknown', resolvedIp: null, httpStatus: null, checkedAt: null };
  return {
    id: row.id,
    domain: row.domain,
    subdomain: row.subdomain,
    description: row.description,
    mode: row.mode,
    command: row.mode === 'shell' ? rawCommand ?? '' : maskedCommand({ host: row.subdomain, domain: row.domain }),
    rawCommand,
    hasPassword: !!row.password_enc,
    // 'job' = its own password, 'domain' = the saved password for the domain
    // (Settings → Dynamic DNS passwords), null = none (runs will fail).
    passwordSource: row.mode !== 'structured' ? null : row.password_enc ? 'job' : hasDomainPassword(row.domain) ? 'domain' : null,
    schedule: row.schedule,
    enabled: !!row.enabled,
    sortOrder: row.sort_order ?? row.id,
    nextRun: row.enabled ? nextRunFor(row.id) : null,
    lastRun: row.last_run_at
      ? { at: row.last_run_at, status: row.last_status, message: row.last_message, ip: row.last_ip, trigger: row.last_trigger }
      : null,
    health,
    // Last "create at Namecheap" outcome: { status: 'ok'|'pending'|'error', message, at } or null.
    dns: parseJson(row.dns_json),
  };
}

export function getJobRow(id) {
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(Number(id));
  if (!row) throw notFound('Job not found');
  return row;
}

export function listJobs() {
  return db.prepare('SELECT * FROM jobs ORDER BY sort_order, id').all().map(toJobDto);
}

export function getJob(id) {
  return toJobDto(getJobRow(id));
}

/**
 * Validate a create/update body. `existing` is the current row for updates,
 * which lets an empty password keep the stored one.
 */
export function validateBody(body, existing = null) {
  const b = body && typeof body === 'object' ? body : {};
  const domain = normalizeDomain(b.domain);
  const subdomain = normalizeHost(b.subdomain ?? '');
  if (!isDomain(domain)) throw badRequest('Invalid domain');
  splitDomain(domain); // 400 unless SLD + TLD only ("Use the registered domain only ..."), e.g. rejects sub.example.com
  if (!isHost(subdomain)) throw badRequest('Invalid subdomain');
  const description = typeof b.description === 'string' ? b.description.trim().slice(0, 500) : '';
  const mode = b.mode === 'shell' ? 'shell' : b.mode === 'structured' || b.mode === undefined ? 'structured' : null;
  if (!mode) throw badRequest('mode must be "structured" or "shell"');
  if (mode === 'shell' && !config.allowShell) {
    throw new HttpError(403, 'Shell commands are disabled (ALLOW_SHELL_COMMANDS=false)', 'SHELL_DISABLED');
  }
  const cron = validateCron(b.schedule);
  if (!cron.valid) throw badRequest(`Invalid schedule: ${cron.error}`);
  const enabled = b.enabled === undefined ? true : !!b.enabled;

  let passwordEnc = existing?.password_enc ?? null;
  let rawEnc = existing?.raw_command_enc ?? null;
  // rememberPassword: save the typed password for the whole domain instead of on
  // this job, so every subdomain of the domain shares it (see ddnsPasswords.js).
  let domainPassword = null;
  if (mode === 'structured') {
    if (typeof b.password === 'string' && b.password.length > 0) {
      if (b.password.length > 256) throw badRequest('Password too long');
      if (b.rememberPassword === true) {
        domainPassword = b.password;
        passwordEnc = null;
      } else {
        passwordEnc = encrypt(b.password);
      }
    }
    // useDomainPassword: drop the job's own password and use the domain's saved one.
    if (b.useDomainPassword === true && !b.password && hasDomainPassword(domain)) passwordEnc = null;
    if (!passwordEnc && !domainPassword && !hasDomainPassword(domain)) {
      throw badRequest(`No Dynamic DNS password for ${domain}: add the domain under Settings → Domains, or give this job its own password`);
    }
    rawEnc = null;
  } else {
    const raw = typeof b.rawCommand === 'string' ? b.rawCommand.trim() : '';
    if (raw) {
      if (raw.length > 4000) throw badRequest('Command too long');
      if (/[\r\n]/.test(raw)) throw badRequest('Command must be a single line');
      rawEnc = encrypt(raw);
    }
    if (!rawEnc) throw badRequest('rawCommand is required for shell mode');
    passwordEnc = null;
  }
  return { domain, subdomain, description, mode, passwordEnc, rawEnc, domainPassword, schedule: cron.expr, enabled: enabled ? 1 : 0 };
}

/** One job per host: refuse a second job for the same domain + subdomain. */
function assertUnique(domain, subdomain, exceptId = 0) {
  const row = db.prepare('SELECT id FROM jobs WHERE domain = ? AND subdomain = ? AND id != ?').get(domain, subdomain, exceptId);
  if (row) throw new HttpError(409, `A job for ${fqdn(subdomain, domain)} already exists (job #${row.id}). Edit that one instead.`, 'DUPLICATE');
}

export function createJob(body) {
  const v = validateBody(body);
  assertUnique(v.domain, v.subdomain);
  if (v.domainPassword) saveDomainPasswordFor(v.domain, v.domainPassword);
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO jobs (domain, subdomain, description, mode, password_enc, raw_command_enc, schedule, enabled, created_at, updated_at, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM jobs))`,
    )
    .run(v.domain, v.subdomain, v.description, v.mode, v.passwordEnc, v.rawEnc, v.schedule, v.enabled, now, now);
  const row = getJobRow(Number(res.lastInsertRowid));
  scheduleJob(row);
  logEvent({
    type: 'job.create',
    jobId: row.id,
    message: `Created job ${fqdn(row.subdomain, row.domain)} (${row.mode}, ${row.schedule})`,
    data: { domain: row.domain, subdomain: row.subdomain, mode: row.mode, schedule: row.schedule, enabled: !!row.enabled },
  });
  bus.emit('jobs.changed');
  return toJobDto(row);
}

export function updateJob(id, body) {
  const existing = getJobRow(id);
  const v = validateBody(body, existing);
  assertUnique(v.domain, v.subdomain, existing.id);
  if (v.domainPassword) saveDomainPasswordFor(v.domain, v.domainPassword);
  db.prepare(
    `UPDATE jobs SET domain = ?, subdomain = ?, description = ?, mode = ?, password_enc = ?, raw_command_enc = ?,
       schedule = ?, enabled = ?, updated_at = ?,
       health_json = CASE WHEN domain = ? AND subdomain = ? THEN health_json ELSE NULL END
     WHERE id = ?`,
  ).run(
    v.domain,
    v.subdomain,
    v.description,
    v.mode,
    v.passwordEnc,
    v.rawEnc,
    v.schedule,
    v.enabled,
    new Date().toISOString(),
    v.domain,
    v.subdomain,
    existing.id,
  );
  const row = getJobRow(existing.id);
  scheduleJob(row);
  const changed = ['domain', 'subdomain', 'description', 'mode', 'schedule', 'enabled'].filter(
    (k) => String(existing[k]) !== String(row[k]),
  );
  if (typeof body?.password === 'string' && body.password) changed.push('password');
  if (typeof body?.rawCommand === 'string' && body.rawCommand && row.mode === 'shell') changed.push('rawCommand');
  logEvent({
    type: 'job.update',
    jobId: row.id,
    message: `Updated job ${fqdn(row.subdomain, row.domain)}${changed.length ? ` (${changed.join(', ')})` : ''}`,
    data: { changed },
  });
  bus.emit('jobs.changed');
  return toJobDto(row);
}

function saveDomainPasswordFor(domain, password) {
  const had = hasDomainPassword(domain);
  setDomainPassword(domain, password);
  logEvent({
    type: 'system',
    message: `${had ? 'Replaced' : 'Saved'} the Dynamic DNS password for ${domain}`,
    data: { domain },
  });
}

/**
 * Save the manual row order (drag & drop). `ids` is every job id in the new order;
 * ids not listed keep their relative order after the listed ones.
 */
export function reorderJobs(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 10000) throw badRequest('ids must be a non-empty array of job ids');
  const wanted = ids.map(Number);
  if (wanted.some((n) => !Number.isInteger(n) || n < 1)) throw badRequest('ids must be job ids');
  if (new Set(wanted).size !== wanted.length) throw badRequest('ids contains duplicates');
  const all = db.prepare('SELECT id FROM jobs ORDER BY sort_order, id').all().map((r) => r.id);
  const known = new Set(all);
  const order = wanted.filter((id) => known.has(id)).concat(all.filter((id) => !wanted.includes(id)));
  const upd = db.prepare('UPDATE jobs SET sort_order = ? WHERE id = ?');
  transaction(() => order.forEach((id, i) => upd.run(i + 1, id)));
  bus.emit('jobs.changed');
  return listJobs();
}

export function setJobEnabled(id, enabled) {
  if (typeof enabled !== 'boolean') throw badRequest('enabled must be a boolean');
  const existing = getJobRow(id);
  db.prepare('UPDATE jobs SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, new Date().toISOString(), existing.id);
  const row = getJobRow(existing.id);
  scheduleJob(row);
  logEvent({
    type: 'job.update',
    jobId: row.id,
    message: `${enabled ? 'Enabled' : 'Disabled'} job ${fqdn(row.subdomain, row.domain)}`,
    data: { changed: ['enabled'], enabled },
  });
  bus.emit('jobs.changed');
  return toJobDto(row);
}

export function deleteJob(id, extra = {}) {
  const row = getJobRow(id);
  unscheduleJob(row.id);
  db.prepare('DELETE FROM jobs WHERE id = ?').run(row.id);
  logEvent({
    type: 'job.delete',
    jobId: row.id,
    message: `Deleted job ${fqdn(row.subdomain, row.domain)}${extra.backupFile ? ' and removed its DNS records' : ''}`,
    data: { domain: row.domain, subdomain: row.subdomain, ...extra },
  });
  bus.emit('jobs.changed');
}
