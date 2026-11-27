// Activity log. Every event is written to SQLite and emitted on the in-process
// bus so the WebSocket layer can live-tail it. The bus also carries internal
// notifications (ip change, jobs changed, session destroyed).
import { EventEmitter } from 'node:events';
import { db } from './db.js';
import { config } from './config.js';
import { logger } from './logger.js';
import { retentionCutoff, describeRetention } from './retention.js';

export const bus = new EventEmitter();
bus.setMaxListeners(50);

export const EVENT_TYPES = [
  'job.run',
  'ip.change',
  'auth.login',
  'auth.fail',
  'auth.logout',
  'setup',
  'job.create',
  'job.update',
  'job.delete',
  'dns.sethosts',
  'dns.restore',
  'system',
  'error',
];
export const EVENT_LEVELS = ['info', 'warn', 'error'];

function rowToEvent(r) {
  let data = {};
  try {
    data = r.data ? JSON.parse(r.data) : {};
  } catch {
    data = {};
  }
  return { id: r.id, at: r.at, type: r.type, level: r.level, jobId: r.job_id, message: r.message, data };
}

/** Record an event. Never put secrets in message or data. */
export function logEvent({ type, level = 'info', jobId = null, message, data = {} }) {
  if (!EVENT_TYPES.includes(type)) type = 'system';
  if (!EVENT_LEVELS.includes(level)) level = 'info';
  const at = new Date().toISOString();
  try {
    const res = db
      .prepare('INSERT INTO events (at, type, level, job_id, message, data) VALUES (?, ?, ?, ?, ?, ?)')
      .run(at, type, level, jobId ?? null, String(message ?? ''), JSON.stringify(data ?? {}));
    const event = { id: Number(res.lastInsertRowid), at, type, level, jobId: jobId ?? null, message: String(message ?? ''), data: data ?? {} };
    bus.emit('event', event);
    const logFn = level === 'error' ? logger.error : level === 'warn' ? logger.warn : logger.info;
    logFn(`[${type}] ${event.message}`);
    return event;
  } catch (err) {
    logger.error('Failed to record event', err.message);
    return null;
  }
}

/** Build a WHERE clause from API filters. Shared by list + export. */
function buildWhere(f = {}) {
  const where = [];
  const params = [];
  if (f.type && EVENT_TYPES.includes(f.type)) {
    where.push('type = ?');
    params.push(f.type);
  }
  if (f.level && EVENT_LEVELS.includes(f.level)) {
    where.push('level = ?');
    params.push(f.level);
  }
  if (f.jobId !== undefined && f.jobId !== '' && Number.isInteger(Number(f.jobId))) {
    where.push('job_id = ?');
    params.push(Number(f.jobId));
  }
  if (f.q) {
    // Escape LIKE wildcards so the search is literal.
    const q = String(f.q).slice(0, 200).replace(/[\\%_]/g, (c) => `\\${c}`);
    where.push("(message LIKE ? ESCAPE '\\' OR data LIKE ? ESCAPE '\\')");
    params.push(`%${q}%`, `%${q}%`);
  }
  const from = f.from ? new Date(f.from) : null;
  if (from && !Number.isNaN(from.getTime())) {
    where.push('at >= ?');
    params.push(from.toISOString());
  }
  const to = f.to ? new Date(f.to) : null;
  if (to && !Number.isNaN(to.getTime())) {
    where.push('at <= ?');
    params.push(to.toISOString());
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

export function queryEvents(filters = {}) {
  const page = Math.max(1, Number.parseInt(filters.page, 10) || 1);
  const pageSize = Math.min(500, Math.max(1, Number.parseInt(filters.pageSize, 10) || 50));
  const { sql, params } = buildWhere(filters);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM events ${sql}`).get(...params).n;
  const rows = db
    .prepare(`SELECT * FROM events ${sql} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...params, pageSize, (page - 1) * pageSize);
  return { items: rows.map(rowToEvent), total, page, pageSize };
}

/** All matching events (newest first), capped to protect memory. */
export function exportEvents(filters = {}, cap = 100000) {
  const { sql, params } = buildWhere(filters);
  return db.prepare(`SELECT * FROM events ${sql} ORDER BY id DESC LIMIT ?`).all(...params, cap).map(rowToEvent);
}

/**
 * Apply both retention rules: delete events older than the LOG_RETENTION window,
 * then keep only the newest LOG_MAX_EVENTS rows (when set). Returns rows deleted.
 */
export function pruneEvents(rule = config.logRetention, maxEvents = config.logMaxEvents, now = new Date()) {
  let deleted = 0;
  const cutoff = retentionCutoff(rule, now);
  if (cutoff) {
    const res = db.prepare('DELETE FROM events WHERE at < ?').run(cutoff.toISOString());
    if (res.changes) logger.info(`Pruned ${res.changes} events older than ${describeRetention(rule)}`);
    deleted += Number(res.changes);
  }
  if (maxEvents > 0) {
    // ids only grow, so "newest N" is the top N ids.
    const res = db
      .prepare('DELETE FROM events WHERE id <= (SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET ?)')
      .run(maxEvents);
    if (res.changes) logger.info(`Pruned ${res.changes} events over the ${maxEvents}-event cap`);
    deleted += Number(res.changes);
  }
  return deleted;
}

let pruneTimer = null;
export function startEventPruning() {
  pruneEvents();
  // Hourly so the LOG_MAX_EVENTS cap is enforced promptly; the date rule is cheap.
  pruneTimer = setInterval(() => pruneEvents(), 3600 * 1000);
  pruneTimer.unref();
}
export function stopEventPruning() {
  if (pruneTimer) clearInterval(pruneTimer);
}
