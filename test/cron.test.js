import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cron } from 'croner';
import { validateCron } from '../libs/validate.js';

test('croner computes next run for */5 schedule', () => {
  const from = new Date('2026-11-27T10:02:30');
  const c = new Cron('*/5 * * * *', { paused: true });
  const next = c.nextRun(from);
  c.stop();
  assert.equal(next.getMinutes(), 5);
  assert.equal(next.getHours(), 10);
  assert.equal(next.getSeconds(), 0);
});

test('croner nextRuns returns ascending times', () => {
  const c = new Cron('0 * * * *', { paused: true });
  const runs = c.nextRuns(3);
  c.stop();
  assert.equal(runs.length, 3);
  assert.ok(runs[0] < runs[1] && runs[1] < runs[2]);
  assert.equal(runs[1] - runs[0], 3600000);
});

test('validateCron accepts 5-field expressions and normalises spaces', () => {
  const v = validateCron('  */10   *  * * * ');
  assert.equal(v.valid, true);
  assert.equal(v.expr, '*/10 * * * *');
});

test('validateCron rejects garbage, seconds field and out-of-range', () => {
  assert.equal(validateCron('not a cron').valid, false);
  assert.equal(validateCron('* * * * * *').valid, false);
  assert.equal(validateCron('61 * * * *').valid, false);
  assert.equal(validateCron(42).valid, false);
});
