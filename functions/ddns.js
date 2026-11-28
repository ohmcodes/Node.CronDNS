// Namecheap Dynamic DNS updater (structured job mode).
// Docs: https://www.namecheap.com/support/knowledgebase/article.aspx/29/11/how-to-dynamically-update-the-hosts-ip-with-an-http-request/
import { XMLParser } from 'fast-xml-parser';
import { config } from '../libs/config.js';
import { isIPv4, fqdn } from '../libs/validate.js';

const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true });

/** Build the real update URL (contains the password: never log it). */
export function buildDdnsUrl({ host, domain, password, ip, baseUrl = config.namecheapDdnsUrl }) {
  const url = new URL(baseUrl);
  url.searchParams.set('host', host || '@');
  url.searchParams.set('domain', domain);
  url.searchParams.set('password', password ?? '');
  if (ip) url.searchParams.set('ip', ip);
  return url.toString();
}

/** Human-readable command shown in the UI, with the password masked. */
export function maskedCommand({ host, domain, baseUrl = config.namecheapDdnsUrl }) {
  return `curl "${baseUrl}?host=${encodeURIComponent(host || '@')}&domain=${encodeURIComponent(domain)}&password=********&ip=<live-ip>"`;
}

/**
 * Parse the interface-response XML. Success means ErrCount == 0.
 * Returns { ok, errCount, errors: string[], ip }.
 */
export function parseDdnsResponse(xml) {
  let doc;
  try {
    doc = parser.parse(String(xml ?? ''));
  } catch {
    return { ok: false, errCount: 1, errors: ['Unparseable response from Namecheap'], ip: null };
  }
  const r = doc?.['interface-response'];
  if (!r) return { ok: false, errCount: 1, errors: ['Unexpected response from Namecheap'], ip: null };
  const errCount = Number.parseInt(r.ErrCount, 10) || 0;
  const errors = [];
  if (r.errors && typeof r.errors === 'object') {
    for (const [k, v] of Object.entries(r.errors)) {
      if (/^Err\d+$/i.test(k)) errors.push(String(v));
    }
  }
  if (errCount > 0 && errors.length === 0) errors.push('Namecheap reported an error');
  return { ok: errCount === 0, errCount, errors, ip: r.IP ? String(r.IP) : null };
}

/** Perform the update. Resolves to { status, message, ip }. Never throws. */
export async function runDdnsUpdate({ host, domain, password, ip, timeoutMs = 15000 }) {
  if (!isIPv4(ip)) return { status: 'error', message: 'No valid public IP available', ip: ip ?? null };
  if (!password) return { status: 'error', message: 'No Dynamic DNS password for this job or its domain (add it under Settings → Domains)', ip };
  try {
    const res = await fetch(buildDdnsUrl({ host, domain, password, ip }), {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': 'CronDNS/1.0' },
    });
    const text = await res.text();
    if (!res.ok) return { status: 'error', message: `HTTP ${res.status} from Namecheap`, ip };
    const parsed = parseDdnsResponse(text);
    if (parsed.ok) return { status: 'ok', message: `Updated ${fqdn(host, domain)} to ${parsed.ip || ip}`, ip: parsed.ip || ip };
    return { status: 'error', message: parsed.errors.join('; '), ip };
  } catch (err) {
    const msg = err?.name === 'TimeoutError' ? 'Request to Namecheap timed out' : `Request failed: ${err.message}`;
    return { status: 'error', message: msg, ip };
  }
}
