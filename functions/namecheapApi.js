// Namecheap XML API client for domains.dns.getHosts / domains.dns.setHosts.
// Docs: https://www.namecheap.com/support/api/methods/domains-dns/set-hosts/
//
// IMPORTANT: setHosts REPLACES the whole host list for a domain. Every change
// therefore goes: getHosts -> compute new list (pure functions below) ->
// preview shown to the admin -> backup current list to disk -> setHosts.
import fs from 'node:fs';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { config } from '../libs/config.js';
import { db, getSetting, setSetting } from '../libs/db.js';
import { encrypt, decrypt, randomToken } from '../libs/crypto.js';
import { HttpError, badRequest } from '../libs/errors.js';
import { isDomain, isHost, isIPv4, normalizeDomain, normalizeHost } from '../libs/validate.js';
import { bus, logEvent } from '../libs/events.js';
import { currentIp } from './ip.js';

export const ENDPOINTS = {
  production: 'https://api.namecheap.com/xml.response',
  sandbox: 'https://api.sandbox.namecheap.com/xml.response',
};

// Multi-label public suffixes Namecheap sells. Anything else is treated as a
// single-label TLD (example.com -> SLD "example", TLD "com").
const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'me.uk', 'ltd.uk', 'plc.uk', 'net.uk',
  'com.au', 'net.au', 'org.au', 'id.au',
  'co.nz', 'net.nz', 'org.nz',
  'co.in', 'net.in', 'org.in', 'firm.in', 'gen.in', 'ind.in',
  'com.br', 'net.br', 'com.mx', 'co.za', 'com.cn', 'net.cn', 'org.cn', 'com.tw', 'org.tw',
  'com.sg', 'com.ph', 'com.pe', 'net.pe', 'org.pe', 'com.ar', 'com.co', 'net.co', 'nom.co',
  'com.vc', 'com.ec', 'net.ec', 'info.ec', 'com.es', 'nom.es', 'org.es', 'com.de',
  'co.com', 'us.com', 'uk.com', 'eu.com', 'de.com', 'br.com', 'cn.com', 'jpn.com', 'gb.net', 'uk.net', 'in.net',
]);

// Record types that "occupy" a host name and are removed when a subdomain is removed.
const ADDRESS_TYPES = new Set(['A', 'AAAA', 'CNAME', 'ALIAS', 'URL', 'URL301', 'FRAME']);
// Types that cannot coexist with an A record on the same name.
const CONFLICTS_WITH_A = new Set(['CNAME', 'ALIAS', 'URL', 'URL301', 'FRAME']);

export const DEFAULT_TTL = 1799; // Namecheap's "Automatic"

/** Split "example.co.uk" into { sld: "example", tld: "co.uk" }. */
export function splitDomain(domain) {
  const d = normalizeDomain(domain);
  if (!isDomain(d)) throw badRequest('Invalid domain');
  const labels = d.split('.');
  const lastTwo = labels.slice(-2).join('.');
  const tldLabels = labels.length >= 3 && MULTI_PART_TLDS.has(lastTwo) ? 2 : 1;
  if (labels.length !== tldLabels + 1) {
    throw badRequest('Use the registered domain only (e.g. example.com), not a subdomain');
  }
  return { sld: labels[0], tld: labels.slice(1).join('.') };
}

// ---------------------------------------------------------------- settings

export function getNamecheapSettings() {
  const s = getSetting('namecheap', {}) || {};
  return {
    apiUser: s.apiUser || '',
    username: s.username || '',
    clientIp: s.clientIp || '',
    sandbox: typeof s.sandbox === 'boolean' ? s.sandbox : config.namecheapSandbox,
    hasApiKey: !!s.apiKeyEnc,
  };
}

// Namecheap's API takes two names, ApiUser and UserName. For a normal account
// both are simply your Namecheap login name (they only differ for resellers
// acting on a client's account), so the UI asks for one "Namecheap username"
// and we use it for both. Your Namecheap *password* is never needed: the API
// authenticates with the API key plus the whitelisted client IP.
export function saveNamecheapSettings(input = {}) {
  const prev = getSetting('namecheap', {}) || {};
  const str = (v, max = 100) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const username = str(input.username) || str(input.apiUser);
  const apiUser = str(input.apiUser) || username;
  const clientIp = str(input.clientIp, 15);
  if (username && !/^[A-Za-z0-9._-]{1,64}$/.test(username)) throw badRequest('Invalid Namecheap username (letters, digits, . _ - only; not your email address)');
  if (apiUser && !/^[A-Za-z0-9._-]{1,64}$/.test(apiUser)) throw badRequest('Invalid API user');
  if (clientIp && !isIPv4(clientIp)) throw badRequest('Client IP must be an IPv4 address (or empty to use the live IP)');
  const next = {
    apiUser,
    username,
    clientIp,
    sandbox: typeof input.sandbox === 'boolean' ? input.sandbox : !!prev.sandbox,
    apiKeyEnc: prev.apiKeyEnc || null,
  };
  if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    const key = input.apiKey.trim();
    if (!/^[A-Za-z0-9]{8,128}$/.test(key)) throw badRequest('API key looks invalid');
    next.apiKeyEnc = encrypt(key);
  }
  setSetting('namecheap', next);
  return getNamecheapSettings();
}

function credentials() {
  const s = getSetting('namecheap', {}) || {};
  let apiKey = null;
  try {
    apiKey = s.apiKeyEnc ? decrypt(s.apiKeyEnc) : null;
  } catch {
    apiKey = null;
  }
  const clientIp = s.clientIp || currentIp();
  const apiUser = s.apiUser || s.username;
  if (!apiUser || !apiKey) {
    throw new HttpError(400, 'Namecheap API is not set up yet. Open Settings and enter your Namecheap username and API key.', 'NAMECHEAP_NOT_CONFIGURED');
  }
  if (!isIPv4(clientIp)) throw new HttpError(400, 'No client IP available for the Namecheap API', 'NAMECHEAP_NOT_CONFIGURED');
  const sandbox = typeof s.sandbox === 'boolean' ? s.sandbox : config.namecheapSandbox;
  return { apiUser, username: s.username || apiUser, apiKey, clientIp, endpoint: sandbox ? ENDPOINTS.sandbox : ENDPOINTS.production };
}

// ---------------------------------------------------------------- XML API

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseAttributeValue: false,
  parseTagValue: false,
  isArray: (name) => name === 'host' || name === 'Error' || name === 'Warning',
});

/** A plain-language next step for the Namecheap errors people actually hit. */
export function apiErrorHint(text) {
  const t = String(text);
  if (/request ip|client ?ip|whitelist/i.test(t)) {
    return ' → Add this server\'s public IP to the whitelist in Namecheap → Profile → Tools → API Access, and make sure Settings → Client IP matches it.';
  }
  if (/api ?key|api access/i.test(t)) {
    return ' → Check the API key in Settings, and that API access is turned on in Namecheap → Profile → Tools → API Access.';
  }
  if (/user ?name|apiuser|api user/i.test(t)) {
    return ' → Settings → Namecheap username must be your Namecheap login name (not your email).';
  }
  if (/domain.*(not found|not associated|invalid)/i.test(t)) {
    return ' → The domain must be in this Namecheap account (and in the sandbox account when Sandbox is on).';
  }
  return '';
}

/** Parse an ApiResponse document; throws HttpError(502) on Status="ERROR". */
export function parseApiResponse(xml) {
  let doc;
  try {
    doc = parser.parse(String(xml));
  } catch {
    throw new HttpError(502, 'Unparseable response from Namecheap API', 'NAMECHEAP');
  }
  const r = doc?.ApiResponse;
  if (!r) throw new HttpError(502, 'Unexpected response from Namecheap API', 'NAMECHEAP');
  if (String(r.Status).toUpperCase() !== 'OK') {
    const errs = (r.Errors?.Error || []).map((e) => (typeof e === 'object' ? `${e['#text'] ?? ''}${e.Number ? ` (${e.Number})` : ''}` : String(e)));
    const text = errs.join('; ') || 'unknown error';
    throw new HttpError(502, `Namecheap API error: ${text}${apiErrorHint(text)}`, 'NAMECHEAP');
  }
  return r.CommandResponse || {};
}

/**
 * POST a command to the XML API. The ApiKey travels in the form body, never
 * in a URL, so it can't leak via logs or proxies.
 */
async function callApi(command, params) {
  const c = credentials();
  const body = new URLSearchParams({
    ApiUser: c.apiUser,
    ApiKey: c.apiKey,
    UserName: c.username,
    ClientIp: c.clientIp,
    Command: command,
    ...params,
  });
  let res;
  try {
    res = await fetch(c.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'CronDNS/1.0' },
      body,
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    throw new HttpError(502, `Could not reach Namecheap API: ${err.name === 'TimeoutError' ? 'timeout' : err.message}`, 'NAMECHEAP');
  }
  const text = await res.text();
  if (!res.ok) throw new HttpError(502, `Namecheap API HTTP ${res.status}`, 'NAMECHEAP');
  return parseApiResponse(text);
}

function toHost(h) {
  const host = {
    name: String(h.Name ?? '').toLowerCase() || '@',
    type: String(h.Type ?? '').toUpperCase(),
    address: String(h.Address ?? ''),
    ttl: Number.parseInt(h.TTL, 10) || DEFAULT_TTL,
  };
  if (host.type === 'MX') {
    // MXPref 0 is valid (e.g. Microsoft 365); `|| 10` would silently rewrite it.
    const pref = Number.parseInt(h.MXPref, 10);
    host.mxPref = Number.isFinite(pref) && pref >= 0 ? pref : 10;
  }
  return host;
}

/** Extract { hosts, emailType } from a parsed getHosts CommandResponse. */
export function parseGetHosts(commandResponse) {
  const result = commandResponse?.DomainDNSGetHostsResult || {};
  return {
    hosts: (result.host || []).map(toHost),
    emailType: result.EmailType || null,
    isUsingOurDNS: String(result.IsUsingOurDNS).toLowerCase() === 'true',
  };
}

export async function getHosts(domain) {
  const { sld, tld } = splitDomain(domain);
  const out = parseGetHosts(await callApi('namecheap.domains.dns.getHosts', { SLD: sld, TLD: tld }));
  if (!out.isUsingOurDNS) {
    throw new HttpError(409, 'Domain is not using Namecheap BasicDNS/PremiumDNS; setHosts would not take effect', 'NOT_NAMECHEAP_DNS');
  }
  return out;
}

/** Build the setHosts form parameters (HostName1/RecordType1/Address1/TTL1/MXPref1 ...). */
export function buildSetHostsParams(domain, hosts, emailType) {
  const { sld, tld } = splitDomain(domain);
  const params = { SLD: sld, TLD: tld };
  hosts.forEach((h, i) => {
    const n = i + 1;
    params[`HostName${n}`] = h.name;
    params[`RecordType${n}`] = h.type;
    params[`Address${n}`] = h.address;
    params[`TTL${n}`] = String(h.ttl ?? DEFAULT_TTL);
    if (h.type === 'MX') params[`MXPref${n}`] = String(h.mxPref ?? 10);
  });
  // Keep the domain's mail setting. MX records only stick with EmailType=MX.
  const hasMx = hosts.some((h) => h.type === 'MX');
  const et = emailType || (hasMx ? 'MX' : null);
  if (et) params.EmailType = et;
  return params;
}

export async function setHosts(domain, hosts, emailType) {
  const cr = await callApi('namecheap.domains.dns.setHosts', buildSetHostsParams(domain, hosts, emailType));
  const ok = String(cr?.DomainDNSSetHostsResult?.IsSuccess).toLowerCase() === 'true';
  if (!ok) throw new HttpError(502, 'Namecheap setHosts did not report success', 'NAMECHEAP');
  return true;
}

// ---------------------------------------------------------------- pure diff helpers

const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/**
 * Add (or repoint) an A record. Unrelated records, including MX/TXT on the
 * same name, are preserved. Existing A records for the name are replaced.
 */
export function computeAdd(hosts, { name, address, ttl = DEFAULT_TTL, type = 'A' }) {
  const host = normalizeHost(name);
  if (!isHost(host)) throw badRequest('Invalid host name');
  if (type !== 'A') throw badRequest('Only A records can be added');
  if (!isIPv4(address)) throw badRequest('Invalid IPv4 address');
  const conflict = hosts.find((h) => sameName(h.name, host) && CONFLICTS_WITH_A.has(h.type));
  if (conflict) throw new HttpError(409, `"${host}" already has a ${conflict.type} record; remove it first`, 'CONFLICT');
  const existingA = hosts.filter((h) => sameName(h.name, host) && h.type === 'A');
  // Identical record already present (and it's the only A for the name): nothing to do.
  if (existingA.length === 1 && existingA[0].address === address) {
    return { after: hosts.slice(), added: [], removed: [] };
  }
  const removed = existingA;
  const added = [{ name: host, type: 'A', address, ttl: Number(ttl) || DEFAULT_TTL }];
  const after = hosts.filter((h) => !removed.includes(h)).concat(added);
  return { after, added, removed };
}

/** Remove the address-type records (A/AAAA/CNAME/URL...) of a subdomain. */
export function computeRemove(hosts, { name }) {
  const host = normalizeHost(name);
  if (!isHost(host)) throw badRequest('Invalid host name');
  if (host === '@') throw badRequest('Refusing to remove records of the root domain (@)');
  const removed = hosts.filter((h) => sameName(h.name, host) && ADDRESS_TYPES.has(h.type));
  const after = hosts.filter((h) => !removed.includes(h));
  return { after, added: [], removed };
}

// ---------------------------------------------------------------- per-domain lock

// setHosts replaces the whole list, so read->check->backup->setHosts for one
// domain must never interleave (apply vs restore, or two applies).
const domainLocks = new Map();

/** Run fn() after any pending work for the same domain; serialises per domain. */
export function withDomainLock(domain, fn) {
  const key = String(domain || '').toLowerCase();
  const prevTail = domainLocks.get(key) || Promise.resolve();
  const run = prevTail.then(() => fn());
  const tail = run.catch(() => {});
  domainLocks.set(key, tail);
  tail.then(() => {
    if (domainLocks.get(key) === tail) domainLocks.delete(key);
  });
  return run;
}

// ---------------------------------------------------------------- previews

const PREVIEW_TTL_MS = 5 * 60 * 1000;
const previews = new Map();

function sweepPreviews() {
  const now = Date.now();
  for (const [id, p] of previews) if (p.expires <= now) previews.delete(id);
}

// ---------------------------------------------------------------- per-job status

/**
 * Remember the last "create at Namecheap" outcome on the job row (jobs.dns_json),
 * so the dashboard can show it after the toast is gone and offer a retry.
 * status: 'ok' | 'pending' (previewed, not applied yet) | 'error'.
 */
export function setJobDnsStatus(jobId, status, message) {
  const id = Number(jobId);
  if (!Number.isInteger(id) || id < 1) return;
  const value = JSON.stringify({ status, message: String(message || '').slice(0, 500), at: new Date().toISOString() });
  const res = db.prepare('UPDATE jobs SET dns_json = ? WHERE id = ?').run(value, id);
  if (res.changes) bus.emit('jobs.changed');
}

/**
 * Create a preview. With jobId (the "create this subdomain at Namecheap" flow of a
 * job), the outcome is also stored on the job and failures go to the activity log.
 */
export async function createPreview({ domain, host, action, ip, ttl, jobId }) {
  if (!jobId) return buildPreview({ domain, host, action, ip, ttl });
  const name = `${normalizeHost(host)}.${normalizeDomain(domain)}`;
  try {
    const p = await buildPreview({ domain, host, action, ip, ttl, jobId });
    if (action === 'add') {
      if (p.added.length) setJobDnsStatus(jobId, 'pending', 'Previewed but not applied yet');
      else setJobDnsStatus(jobId, 'ok', 'Record already exists at Namecheap');
    }
    return p;
  } catch (err) {
    setJobDnsStatus(jobId, 'error', err.message);
    logEvent({
      type: 'dns.sethosts',
      level: 'error',
      jobId: Number(jobId),
      message: `Could not prepare Namecheap change for ${name}: ${err.message}`,
      data: { domain: normalizeDomain(domain), host: normalizeHost(host), action, code: err.code || null },
    });
    throw err;
  }
}

async function buildPreview({ domain, host, action, ip, ttl, jobId }) {
  const d = normalizeDomain(domain);
  splitDomain(d); // validates
  if (action !== 'add' && action !== 'remove') throw badRequest('action must be "add" or "remove"');
  const h = normalizeHost(host);
  if (!isHost(h)) throw badRequest('Invalid host');
  let ttlNum = DEFAULT_TTL;
  if (ttl !== undefined && ttl !== null && ttl !== '') {
    ttlNum = Number(ttl);
    if (!Number.isInteger(ttlNum) || ttlNum < 60 || ttlNum > 60000) throw badRequest('TTL must be 60-60000 seconds');
  }
  const address = ip || currentIp();
  if (action === 'add' && !isIPv4(address)) throw badRequest('A valid IPv4 address is required');

  const current = await getHosts(d);
  const diff = action === 'add' ? computeAdd(current.hosts, { name: h, address, ttl: ttlNum }) : computeRemove(current.hosts, { name: h });

  sweepPreviews();
  const previewId = randomToken(16);
  previews.set(previewId, {
    domain: d,
    host: h,
    action,
    jobId: jobId ? Number(jobId) : null,
    emailType: current.emailType,
    before: current.hosts,
    after: diff.after,
    added: diff.added,
    removed: diff.removed,
    expires: Date.now() + PREVIEW_TTL_MS,
  });
  return { previewId, domain: d, before: current.hosts, after: diff.after, added: diff.added, removed: diff.removed };
}

export function getPreview(previewId) {
  sweepPreviews();
  const p = previews.get(String(previewId || ''));
  if (!p) throw new HttpError(410, 'Preview expired or not found; create a new preview', 'PREVIEW_EXPIRED');
  return p;
}

const hostKey = (h) => `${h.name}|${h.type}|${h.address}|${h.ttl}|${h.mxPref ?? ''}`.toLowerCase();
function sameHostList(a, b) {
  const ka = a.map(hostKey).sort();
  const kb = b.map(hostKey).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
}

/**
 * Apply a stored preview. Re-reads the live host list first and refuses if it
 * changed since the preview (so we never overwrite someone else's edit).
 */
export async function applyPreview(previewId) {
  const p = getPreview(previewId);
  if (!p.added.length && !p.removed.length) {
    previews.delete(previewId);
    return { ok: true, backupFile: null, preview: p };
  }
  return withDomainLock(p.domain, () => applyLocked(previewId, p));
}

async function applyLocked(previewId, p) {
  const trackJob = p.jobId && p.action === 'add';
  try {
    const out = await applyChecked(previewId, p);
    if (trackJob) setJobDnsStatus(p.jobId, 'ok', `A record ${p.host}.${p.domain} → ${p.added[0]?.address ?? ''} created`);
    return out;
  } catch (err) {
    if (trackJob) setJobDnsStatus(p.jobId, 'error', err.message);
    throw err;
  }
}

async function applyChecked(previewId, p) {
  if (!previews.has(previewId)) throw new HttpError(410, 'Preview expired or not found; create a new preview', 'PREVIEW_EXPIRED');
  const live = await getHosts(p.domain);
  if (!sameHostList(live.hosts, p.before)) {
    previews.delete(previewId);
    throw new HttpError(409, 'DNS records changed since the preview; create a new preview', 'STALE_PREVIEW');
  }
  const backupFile = writeBackup(p.domain, live.hosts, live.emailType);
  try {
    await setHosts(p.domain, p.after, live.emailType ?? p.emailType);
  } catch (err) {
    logEvent({
      type: 'dns.sethosts',
      level: 'error',
      jobId: p.jobId,
      message: `setHosts failed for ${p.domain}: ${err.message}`,
      data: { domain: p.domain, host: p.host, action: p.action, backupFile },
    });
    throw err;
  }
  previews.delete(previewId);
  logEvent({
    type: 'dns.sethosts',
    jobId: p.jobId,
    message: `${p.action === 'add' ? 'Set' : 'Removed'} ${p.host === '@' ? p.domain : `${p.host}.${p.domain}`} via setHosts (${p.after.length} records)`,
    data: { domain: p.domain, host: p.host, action: p.action, added: p.added, removed: p.removed, backupFile },
  });
  return { ok: true, backupFile, preview: p };
}

// ---------------------------------------------------------------- backups

export function backupsDir() {
  const dir = path.join(config.dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const BACKUP_RE = /^[a-z0-9.-]+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-\d+)?\.json$/;

export function writeBackup(domain, hosts, emailType) {
  const at = new Date().toISOString();
  const stamp = at.replace(/[:.]/g, '-');
  const dir = backupsDir();
  let file = `${domain}-${stamp}.json`;
  for (let i = 1; fs.existsSync(path.join(dir, file)); i++) file = `${domain}-${stamp}-${i}.json`;
  fs.writeFileSync(path.join(dir, file), JSON.stringify({ domain, at, emailType, hosts }, null, 2), { mode: 0o600 });
  return file;
}

export function listBackups(domain) {
  const dir = backupsDir();
  const want = domain ? normalizeDomain(domain) : null;
  const out = [];
  for (const file of fs.readdirSync(dir)) {
    if (!BACKUP_RE.test(file)) continue;
    try {
      const b = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (want && b.domain !== want) continue;
      out.push({ file, domain: b.domain, at: b.at, count: Array.isArray(b.hosts) ? b.hosts.length : 0 });
    } catch {
      /* skip unreadable files */
    }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

export function readBackup(file) {
  const name = String(file || '');
  // Strict filename check prevents path traversal.
  if (path.basename(name) !== name || !BACKUP_RE.test(name)) throw badRequest('Invalid backup file name');
  const full = path.join(backupsDir(), name);
  if (!fs.existsSync(full)) throw new HttpError(404, 'Backup not found', 'NOT_FOUND');
  const b = JSON.parse(fs.readFileSync(full, 'utf8'));
  if (!isDomain(b.domain) || !Array.isArray(b.hosts)) throw badRequest('Backup file is malformed');
  return b;
}

/** Restore a backup. The current list is backed up first. */
export async function restoreBackup(file) {
  const b = readBackup(file);
  const bad = b.hosts.findIndex((h) => !isValidBackupHost(h));
  if (bad !== -1) throw badRequest(`Backup file is malformed (host #${bad + 1} is invalid)`);
  return withDomainLock(b.domain, () => restoreLocked(file, b));
}

const RESTORABLE_TYPES = new Set(['A', 'AAAA', 'CNAME', 'MX', 'MXE', 'TXT', 'NS', 'URL', 'URL301', 'FRAME', 'ALIAS', 'CAA', 'SRV']);

/** A backup host entry must have name/type/address and a known record type. */
export function isValidBackupHost(h) {
  if (!h || typeof h !== 'object') return false;
  const { name, type, address } = h;
  if (typeof name !== 'string' || !name || name.length > 255) return false;
  if (typeof type !== 'string' || !RESTORABLE_TYPES.has(type)) return false;
  if (typeof address !== 'string' || !address || address.length > 2048) return false;
  if (h.ttl !== undefined && !(Number.isInteger(Number(h.ttl)) && Number(h.ttl) > 0)) return false;
  return true;
}

async function restoreLocked(file, b) {
  const live = await getHosts(b.domain);
  const backupFile = writeBackup(b.domain, live.hosts, live.emailType);
  try {
    await setHosts(b.domain, b.hosts, b.emailType ?? live.emailType);
  } catch (err) {
    logEvent({
      type: 'dns.restore',
      level: 'error',
      message: `Restore of ${b.domain} from ${file} failed: ${err.message}`,
      data: { domain: b.domain, restoredFrom: file, backupFile },
    });
    throw err;
  }
  logEvent({
    type: 'dns.restore',
    level: 'warn',
    message: `Restored ${b.domain} DNS from ${file} (${b.hosts.length} records)`,
    data: { domain: b.domain, restoredFrom: file, backupFile, count: b.hosts.length },
  });
  return { ok: true, backupFile };
}
