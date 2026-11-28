// Jobs CSV export and import.
//
// Columns: domain, subdomain, description, mode, schedule, enabled, ddns_password, raw_command
//
// Export: secrets (ddns_password, raw_command) are left blank unless the caller asks
// for them, and the route only allows that after a step-up 2FA code. raw_command is
// treated as a secret because it often contains the DDNS password inline.
//
// Import matches rows to existing jobs by domain + subdomain:
//   - no match        -> create
//   - match, changed  -> update (a blank ddns_password / raw_command keeps the stored one)
//   - match, same     -> unchanged (skipped)
//   - invalid row     -> error (reported with its line number, never applied)
// Every row is validated with the same rules as the API (validateBody), so an
// import can't create anything the form couldn't.
import { db } from '../libs/db.js';
import { decrypt } from '../libs/crypto.js';
import { badRequest } from '../libs/errors.js';
import { normalizeDomain, normalizeHost, fqdn } from '../libs/validate.js';
import { toCsv, parseCsv, csvValue } from '../libs/csv.js';
import { logEvent } from '../libs/events.js';
import { validateBody, createJob, updateJob } from './jobs.js';
import { getDomainPassword } from './ddnsPasswords.js';

export const CSV_COLUMNS = ['domain', 'subdomain', 'description', 'mode', 'schedule', 'enabled', 'ddns_password', 'raw_command'];
export const MAX_IMPORT_ROWS = 1000;

// Header aliases people are likely to type.
const ALIASES = {
  password: 'ddns_password',
  ddnspassword: 'ddns_password',
  rawcommand: 'raw_command',
  command: 'raw_command',
  host: 'subdomain',
  cron: 'schedule',
};

function safeDecrypt(v) {
  try {
    return v ? decrypt(v) : '';
  } catch {
    return '';
  }
}

/** CSV text of every job. Secrets only when includeSecrets is true. */
export function exportJobsCsv({ includeSecrets = false, ids = null } = {}) {
  const only = Array.isArray(ids) && ids.length ? new Set(ids.map(Number)) : null;
  const rows = db.prepare('SELECT * FROM jobs ORDER BY sort_order, id').all().filter((r) => !only || only.has(r.id)).map((r) => [
    r.domain,
    r.subdomain,
    r.description || '',
    r.mode,
    r.schedule,
    r.enabled ? 'true' : 'false',
    // The password the job actually uses: its own, else the one saved for its domain.
    includeSecrets && r.mode === 'structured' ? safeDecrypt(r.password_enc) || getDomainPassword(r.domain) || '' : '',
    includeSecrets && r.mode === 'shell' ? safeDecrypt(r.raw_command_enc) : '',
  ]);
  return { csv: toCsv(CSV_COLUMNS, rows), count: rows.length };
}

function parseBool(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === '') return undefined;
  if (['true', 'yes', 'y', '1', 'on', 'enabled'].includes(s)) return true;
  if (['false', 'no', 'n', '0', 'off', 'disabled'].includes(s)) return false;
  return null; // invalid
}

/** Map the header row to column names; throws on unusable headers. */
function readHeader(cells) {
  const cols = cells.map((h) => {
    const k = String(h).trim().toLowerCase().replace(/[\s-]+/g, '_');
    return ALIASES[k.replace(/_/g, '')] || k;
  });
  for (const req of ['domain', 'subdomain', 'schedule']) {
    if (!cols.includes(req)) throw badRequest(`CSV header must include "${req}". Expected columns: ${CSV_COLUMNS.join(', ')}`);
  }
  return cols;
}

/**
 * Work out what an import would do, without changing anything.
 * Returns { rows: [{ line, domain, subdomain, action, changes?, error? }], counts, plan }.
 * `plan` (internal) holds the request bodies for applyImport.
 */
export function planImport(text) {
  let table;
  try {
    table = parseCsv(text);
  } catch (err) {
    throw badRequest(`Could not read CSV: ${err.message}`);
  }
  if (!table.length) throw badRequest('The CSV file is empty');
  const cols = readHeader(table[0]);
  const data = table.slice(1);
  if (!data.length) throw badRequest('The CSV file has a header but no rows');
  if (data.length > MAX_IMPORT_ROWS) throw badRequest(`Too many rows (${data.length}); the limit is ${MAX_IMPORT_ROWS}`);

  const findExisting = db.prepare('SELECT * FROM jobs WHERE domain = ? AND subdomain = ? ORDER BY id LIMIT 1');
  const seen = new Set();
  const rows = [];
  const plan = [];

  for (const cells of data) {
    const get = (name) => {
      const i = cols.indexOf(name);
      return i >= 0 && i < cells.length ? csvValue(cells[i]) : '';
    };
    const domain = normalizeDomain(get('domain'));
    const subdomain = normalizeHost(get('subdomain'));
    const out = { line: cells.line, domain, subdomain };
    try {
      const key = `${domain}|${subdomain}`;
      if (seen.has(key)) throw badRequest(`Duplicate of an earlier row for ${fqdn(subdomain, domain)}`);
      seen.add(key);

      const existing = domain && subdomain ? findExisting.get(domain, subdomain) : null;
      const enabledRaw = parseBool(get('enabled'));
      if (enabledRaw === null) throw badRequest('enabled must be true or false');
      const modeRaw = get('mode').trim().toLowerCase();
      const body = {
        domain,
        subdomain,
        description: cols.includes('description') ? get('description') : existing?.description ?? '',
        mode: modeRaw || existing?.mode || 'structured',
        schedule: get('schedule').trim(),
        enabled: enabledRaw ?? (existing ? !!existing.enabled : true),
        password: get('ddns_password'),
        rawCommand: get('raw_command'),
      };
      const v = validateBody(body, existing); // throws a 400/403 with a readable message

      if (existing) {
        const changes = [];
        if ((existing.description || '') !== v.description) changes.push('description');
        if (existing.mode !== v.mode) changes.push('mode');
        if (existing.schedule !== v.schedule) changes.push('schedule');
        if (!!existing.enabled !== !!v.enabled) changes.push('enabled');
        if (body.mode === 'structured' && body.password && body.password !== (safeDecrypt(existing.password_enc) || getDomainPassword(existing.domain))) changes.push('password');
        if (body.mode === 'shell' && body.rawCommand && body.rawCommand.trim() !== safeDecrypt(existing.raw_command_enc)) changes.push('command');
        out.action = changes.length ? 'update' : 'unchanged';
        if (changes.length) {
          out.changes = changes;
          plan.push({ kind: 'update', id: existing.id, body, line: out.line });
        }
      } else {
        out.action = 'create';
        plan.push({ kind: 'create', body, line: out.line });
      }
    } catch (err) {
      out.action = 'error';
      out.error = err.message;
    }
    rows.push(out);
  }

  const counts = { create: 0, update: 0, unchanged: 0, error: 0 };
  for (const r of rows) counts[r.action]++;
  return { rows, counts, plan };
}

/**
 * Apply the valid rows of an import. Rows with errors are skipped.
 * options.onExisting: 'replace' (default) updates jobs that already exist,
 *   'skip' leaves them alone.
 * options.lines: optional list of CSV line numbers to apply; other rows are skipped.
 */
export function applyImport(text, { onExisting = 'replace', lines = null } = {}) {
  const { rows, counts, plan: fullPlan } = planImport(text);
  const pick = Array.isArray(lines) && lines.length ? new Set(lines.map(Number)) : null;
  let skippedByChoice = 0;
  const plan = fullPlan.filter((p) => {
    const keep = (!pick || pick.has(p.line)) && !(p.kind === 'update' && onExisting === 'skip');
    if (!keep) skippedByChoice++;
    return keep;
  });
  const failed = [];
  let created = 0;
  let updated = 0;
  for (const p of plan) {
    try {
      if (p.kind === 'create') { createJob(p.body); created++; } else { updateJob(p.id, p.body); updated++; }
    } catch (err) {
      // Validated in planImport, so this only happens if data changed in between.
      failed.push({ line: p.line, error: err.message });
    }
  }
  const result = { created, updated, unchanged: counts.unchanged, skipped: counts.error + skippedByChoice, failed, rows };
  logEvent({
    type: 'job.update',
    level: failed.length || counts.error ? 'warn' : 'info',
    message: `Imported jobs from CSV: ${created} created, ${updated} updated, ${counts.unchanged} unchanged, ${counts.error + skippedByChoice + failed.length} skipped`,
    data: { created, updated, unchanged: counts.unchanged, skipped: counts.error + skippedByChoice, onExisting, failed },
  });
  return result;
}
