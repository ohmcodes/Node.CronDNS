// Saved Dynamic DNS passwords, one per domain.
//
// Namecheap issues ONE Dynamic DNS password per domain (Advanced DNS → Dynamic
// DNS), shared by every subdomain. Saving it here once means new jobs for that
// domain don't need it re-typed, and changing it at Namecheap is a single edit.
// A job's own password (jobs.password_enc), when set, wins over the saved one.
//
// Stored encrypted in settings key "ddnsPasswords": { [domain]: { enc, updatedAt } }.
// The plain password never leaves the server.
import { getSetting, setSetting } from '../libs/db.js';
import { encrypt, decrypt } from '../libs/crypto.js';
import { badRequest, notFound } from '../libs/errors.js';
import { isDomain, normalizeDomain } from '../libs/validate.js';

const KEY = 'ddnsPasswords';

function load() {
  const s = getSetting(KEY, {});
  return s && typeof s === 'object' ? s : {};
}

function cleanDomain(domain) {
  const d = normalizeDomain(domain);
  if (!isDomain(d)) throw badRequest('Invalid domain');
  return d;
}

/** True when a password is saved for the domain. */
export function hasDomainPassword(domain) {
  return !!load()[normalizeDomain(domain)]?.enc;
}

/** The saved password, or null (also null when it can't be decrypted). */
export function getDomainPassword(domain) {
  const entry = load()[normalizeDomain(domain)];
  if (!entry?.enc) return null;
  try {
    return decrypt(entry.enc);
  } catch {
    return null;
  }
}

/** [{ domain, updatedAt }] sorted by domain. No secrets. */
export function listDomainPasswords() {
  return Object.entries(load())
    .filter(([, v]) => v && v.enc)
    .map(([domain, v]) => ({ domain, updatedAt: v.updatedAt || null }))
    .sort((a, b) => a.domain.localeCompare(b.domain));
}

export function setDomainPassword(domain, password) {
  const d = cleanDomain(domain);
  if (typeof password !== 'string' || !password) throw badRequest('Password is required');
  if (password.length > 256) throw badRequest('Password too long');
  const all = load();
  all[d] = { enc: encrypt(password), updatedAt: new Date().toISOString() };
  setSetting(KEY, all);
  return { domain: d, updatedAt: all[d].updatedAt };
}

export function removeDomainPassword(domain) {
  const d = cleanDomain(domain);
  const all = load();
  if (!all[d]) throw notFound('No saved password for that domain');
  delete all[d];
  setSetting(KEY, all);
}
