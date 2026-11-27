import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRetention, retentionCutoff, describeRetention } from '../libs/retention.js';
import { db } from '../libs/db.js';
import { pruneEvents } from '../libs/events.js';

test('parseRetention understands days, weeks, months, years and forever', () => {
  assert.deepEqual(parseRetention('30d'), { amount: 30, unit: 'd' });
  assert.deepEqual(parseRetention('45'), { amount: 45, unit: 'd' });
  assert.deepEqual(parseRetention('12w'), { amount: 12, unit: 'w' });
  assert.deepEqual(parseRetention('6m'), { amount: 6, unit: 'm' });
  assert.deepEqual(parseRetention('6 months'), { amount: 6, unit: 'm' });
  assert.deepEqual(parseRetention('1Y'), { amount: 1, unit: 'y' });
  assert.deepEqual(parseRetention('0'), { amount: 0, unit: 'd' });
  assert.deepEqual(parseRetention('forever'), { amount: 0, unit: 'd' });
});

test('parseRetention falls back to LOG_RETENTION_DAYS, then 30 days', () => {
  assert.deepEqual(parseRetention(undefined, '90'), { amount: 90, unit: 'd' });
  assert.deepEqual(parseRetention('', undefined), { amount: 30, unit: 'd' });
  assert.deepEqual(parseRetention('banana'), { amount: 30, unit: 'd' });
});

test('retentionCutoff uses calendar months and years', () => {
  const now = new Date('2026-11-27T12:00:00Z');
  assert.equal(retentionCutoff({ amount: 6, unit: 'm' }, now).toISOString(), '2026-05-27T12:00:00.000Z');
  assert.equal(retentionCutoff({ amount: 1, unit: 'y' }, now).toISOString(), '2025-11-27T12:00:00.000Z');
  assert.equal(retentionCutoff({ amount: 2, unit: 'w' }, now).toISOString(), '2026-11-13T12:00:00.000Z');
  assert.equal(retentionCutoff({ amount: 0, unit: 'd' }, now), null);
  assert.equal(describeRetention({ amount: 6, unit: 'm' }), '6 months');
  assert.equal(describeRetention({ amount: 0, unit: 'd' }), 'forever');
});

test('pruneEvents applies the age rule and the max-events cap', () => {
  db.exec('DELETE FROM events');
  const ins = db.prepare("INSERT INTO events (at, type, level, message, data) VALUES (?, 'system', 'info', ?, '{}')");
  const now = new Date('2026-11-27T12:00:00Z');
  ins.run('2026-01-01T00:00:00.000Z', 'old');   // > 6 months old
  for (let i = 0; i < 5; i++) ins.run(`2026-11-2${i}T00:00:00.000Z`, `recent ${i}`);
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM events').get().n;

  assert.equal(pruneEvents({ amount: 6, unit: 'm' }, 0, now), 1);
  assert.equal(count(), 5);

  assert.equal(pruneEvents({ amount: 0, unit: 'd' }, 3, now), 2);
  assert.equal(count(), 3);
  const kept = db.prepare('SELECT message FROM events ORDER BY id').all().map((r) => r.message);
  assert.deepEqual(kept, ['recent 2', 'recent 3', 'recent 4']);

  // Under the cap: nothing deleted.
  assert.equal(pruneEvents({ amount: 0, unit: 'd' }, 10, now), 0);
});
