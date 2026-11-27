// Public IP monitor. Polls several "what is my IP" services in parallel and
// accepts the majority answer (or the only valid one). A change is persisted
// to ip_history and announced on the bus as 'ip.change' (scheduler listens).
import { db } from '../libs/db.js';
import { bus, logEvent } from '../libs/events.js';
import { config } from '../libs/config.js';
import { logger } from '../libs/logger.js';
import { isIPv4 } from '../libs/validate.js';

export const IP_SOURCES = ['https://ifconfig.me/ip', 'https://api.ipify.org', 'https://icanhazip.com'];

const state = { ip: null, changedAt: null, checkedAt: null };
let timer = null;
let polling = null;

function loadInitial() {
  const row = db.prepare('SELECT ip, at FROM ip_history ORDER BY id DESC LIMIT 1').get();
  if (row) {
    state.ip = row.ip;
    state.changedAt = row.at;
  }
}
loadInitial();

async function fetchOne(url, timeoutMs) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'user-agent': 'curl/8 CronDNS', accept: 'text/plain' },
  });
  const text = (await res.text()).trim();
  return isIPv4(text) ? text : null;
}

/** Pick the most common valid IPv4 among responses; ties go to source order. */
export function pickIp(responses) {
  const counts = new Map();
  for (const r of responses) if (isIPv4(r)) counts.set(r, (counts.get(r) || 0) + 1);
  let best = null;
  let bestN = 0;
  for (const [ip, n] of counts) {
    if (n > bestN) {
      best = ip;
      bestN = n;
    }
  }
  return best;
}

export function getIpState() {
  const history = db
    .prepare('SELECT ip, at FROM ip_history ORDER BY id DESC LIMIT 20')
    .all()
    .map((r) => ({ ip: r.ip, at: r.at }));
  return { ip: state.ip, changedAt: state.changedAt, checkedAt: state.checkedAt, history };
}

export function currentIp() {
  return state.ip;
}

/** Record an IP observation. Returns true when it changed. */
export function applyIp(ip, { source = 'poll' } = {}) {
  const now = new Date().toISOString();
  state.checkedAt = now;
  if (!isIPv4(ip)) return false;
  if (ip === state.ip) {
    bus.emit('ip', getIpState());
    return false;
  }
  const previous = state.ip;
  state.ip = ip;
  state.changedAt = now;
  db.prepare('INSERT INTO ip_history (ip, at) VALUES (?, ?)').run(ip, now);
  // Keep the table small: only the last 500 changes matter.
  db.prepare('DELETE FROM ip_history WHERE id NOT IN (SELECT id FROM ip_history ORDER BY id DESC LIMIT 500)').run();
  logEvent({
    type: 'ip.change',
    level: previous ? 'warn' : 'info',
    message: previous ? `Public IP changed ${previous} → ${ip}` : `Public IP detected: ${ip}`,
    data: { previous, ip, source },
  });
  bus.emit('ip', getIpState());
  bus.emit('ip.change', { ip, previous, source });
  return true;
}

/** Poll all sources once. Concurrent callers share the same in-flight poll. */
export function pollIp({ timeoutMs = 5000 } = {}) {
  if (polling) return polling;
  polling = (async () => {
    const results = await Promise.allSettled(IP_SOURCES.map((u) => fetchOne(u, timeoutMs)));
    const values = results.map((r) => (r.status === 'fulfilled' ? r.value : null));
    const ip = pickIp(values);
    if (!ip) {
      state.checkedAt = new Date().toISOString();
      logger.warn('Public IP lookup failed on all sources');
      bus.emit('ip', getIpState());
      return state.ip;
    }
    applyIp(ip);
    return ip;
  })().finally(() => {
    polling = null;
  });
  return polling;
}

export function startIpMonitor() {
  pollIp().catch((err) => logger.error('IP poll failed', err.message));
  timer = setInterval(() => pollIp().catch((err) => logger.error('IP poll failed', err.message)), config.ipPollSeconds * 1000);
  timer.unref();
}

export function stopIpMonitor() {
  if (timer) clearInterval(timer);
}
