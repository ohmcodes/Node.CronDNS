// Activity-log retention rules. Pure functions (no config/db imports) so they are
// easy to unit test.
//
// LOG_RETENTION is how long events are kept: a number plus a unit:
//   d = days, w = weeks, m = months, y = years   e.g. 30d, 12w, 6m, 1y
// A bare number means days. 0 (or "forever") keeps events forever.
// LOG_MAX_EVENTS caps how many events are kept (oldest deleted first); 0 = no cap.
// Both rules apply together: whichever deletes more wins.

const UNITS = { d: 'day', w: 'week', m: 'month', y: 'year' };
const DEFAULT = { amount: 30, unit: 'd' };

/**
 * Parse a retention string. Falls back to `legacyDays` (the old LOG_RETENTION_DAYS)
 * when LOG_RETENTION is unset, then to 30 days. Invalid values use the default.
 * @returns {{amount:number, unit:'d'|'w'|'m'|'y'}}  amount 0 = keep forever
 */
export function parseRetention(value, legacyDays) {
  if (value === undefined || value === null || String(value).trim() === '') {
    const n = Number.parseInt(legacyDays, 10);
    return Number.isFinite(n) && n >= 0 ? { amount: n, unit: 'd' } : { ...DEFAULT };
  }
  const s = String(value).trim().toLowerCase();
  if (/^(forever|never|off|none)$/.test(s)) return { amount: 0, unit: 'd' };
  const m = s.match(/^(\d+)\s*(d|days?|w|weeks?|m|mo|months?|y|years?)?$/);
  if (!m) return { ...DEFAULT };
  return { amount: Number(m[1]), unit: (m[2] || 'd')[0] };
}

/** Cutoff Date: events older than this are deleted. null = keep forever. */
export function retentionCutoff(rule, now = new Date()) {
  if (!rule || !rule.amount) return null;
  const d = new Date(now.getTime());
  // Months and years use calendar arithmetic so "6m" means six calendar months.
  if (rule.unit === 'm') d.setUTCMonth(d.getUTCMonth() - rule.amount);
  else if (rule.unit === 'y') d.setUTCFullYear(d.getUTCFullYear() - rule.amount);
  else d.setTime(d.getTime() - rule.amount * (rule.unit === 'w' ? 7 : 1) * 86400000);
  return d;
}

/** Human description, e.g. "6 months", "forever". */
export function describeRetention(rule) {
  if (!rule || !rule.amount) return 'forever';
  const word = UNITS[rule.unit] || 'day';
  return `${rule.amount} ${word}${rule.amount === 1 ? '' : 's'}`;
}
