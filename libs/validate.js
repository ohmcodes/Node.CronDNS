// Input validation helpers shared by routes and functions.
import { Cron } from 'croner';

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const TLD = '(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})';
const DOMAIN_RE = new RegExp(`^(?=.{1,253}$)(?:${LABEL}\\.)+${TLD}$`, 'i');
// Host labels may also contain "_" (e.g. "_dmarc", "_acme-challenge").
const HOST_LABEL = '[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?';
// Host part relative to the domain: "@" (root), "*" (wildcard), "home", "a.b", "*.dev", "_dmarc".
// Keep in sync with SUB_RE in public/js/job-form.js.
const HOST_RE = new RegExp(`^(?:@|\\*|(?:\\*\\.)?${HOST_LABEL}(?:\\.${HOST_LABEL})*)$`, 'i');

export function isDomain(v) {
  return typeof v === 'string' && DOMAIN_RE.test(v);
}

export function isHost(v) {
  return typeof v === 'string' && v.length <= 190 && HOST_RE.test(v);
}

/** Strict dotted-quad IPv4 (no leading zeros, each octet 0-255). */
export function isIPv4(v) {
  if (typeof v !== 'string') return false;
  const parts = v.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

/** A 5-field cron expression that croner accepts. */
export function validateCron(expr) {
  if (typeof expr !== 'string') return { valid: false, error: 'Schedule must be a string' };
  const trimmed = expr.trim().replace(/\s+/g, ' ');
  if (trimmed.split(' ').length !== 5) {
    return { valid: false, error: 'Use a standard 5-field cron expression (minute hour day month weekday)' };
  }
  try {
    const c = new Cron(trimmed, { paused: true });
    const next = c.nextRun();
    c.stop();
    if (!next) return { valid: false, error: 'Expression never runs' };
    return { valid: true, expr: trimmed };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

export function fqdn(subdomain, domain) {
  return !subdomain || subdomain === '@' ? domain : `${subdomain}.${domain}`;
}

export function normalizeDomain(v) {
  return typeof v === 'string' ? v.trim().toLowerCase().replace(/\.$/, '') : v;
}

export function normalizeHost(v) {
  if (typeof v !== 'string') return v;
  const t = v.trim().toLowerCase();
  return t === '' ? '@' : t;
}
