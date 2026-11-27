import './helpers.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { toCsv, parseCsv, csvCell, csvValue } from '../libs/csv.js';
import { db } from '../libs/db.js';
import { createJob } from '../functions/jobs.js';
import { exportJobsCsv, planImport, applyImport, CSV_COLUMNS } from '../functions/jobsCsv.js';
import { stopScheduler } from '../functions/scheduler.js';

after(() => stopScheduler());

test('parseCsv handles quotes, commas, newlines, CRLF and a BOM', () => {
  const rows = parseCsv('﻿a,b,c\r\n"x, y","he said ""hi""","multi\nline"\n\n1,,3');
  assert.deepEqual(rows.map((r) => [...r]), [
    ['a', 'b', 'c'],
    ['x, y', 'he said "hi"', 'multi\nline'],
    ['1', '', '3'],
  ]);
  assert.equal(rows[1].line, 2);
  assert.equal(rows[2].line, 5);
  assert.throws(() => parseCsv('a,"b'), /Unclosed quote/);
});

test('formula guard round-trips', () => {
  assert.equal(csvCell('=SUM(A1)'), `"'=SUM(A1)"`);
  assert.equal(csvValue("'=SUM(A1)"), '=SUM(A1)');
  assert.equal(csvValue("'plain"), "'plain");
  const back = parseCsv(toCsv(['v'], [['-dash'], ['@at'], ['ok']])).slice(1).map((r) => csvValue(r[0]));
  assert.deepEqual(back, ['-dash', '@at', 'ok']);
});

test('export hides secrets unless asked', () => {
  db.exec('DELETE FROM jobs');
  createJob({ domain: 'example.com', subdomain: 'home', description: 'Home, NAS', password: 's3cret', schedule: '*/5 * * * *', enabled: false });
  const plain = parseCsv(exportJobsCsv().csv);
  assert.deepEqual([...plain[0]], CSV_COLUMNS);
  assert.deepEqual([...plain[1]], ['example.com', 'home', 'Home, NAS', 'structured', '*/5 * * * *', 'false', '', '']);
  const full = parseCsv(exportJobsCsv({ includeSecrets: true }).csv);
  assert.equal(full[1][6], 's3cret');
});

test('planImport classifies create / update / unchanged / error', () => {
  db.exec('DELETE FROM jobs');
  createJob({ domain: 'example.com', subdomain: 'home', password: 'pw', schedule: '*/5 * * * *', enabled: true });
  createJob({ domain: 'example.com', subdomain: 'same', password: 'pw', schedule: '0 * * * *', enabled: true });
  const csv = [
    'Domain,Subdomain,Schedule,Enabled,Password',
    'example.com,home,*/10 * * * *,true,',        // update (schedule)
    'example.com,same,0 * * * *,yes,',            // unchanged
    'example.com,new,0 3 * * *,,newpw',           // create
    'example.com,nopw,0 3 * * *,true,',           // error: password required for a new job
    'sub.example.com,x,0 3 * * *,true,pw',        // error: not a registered domain
    'example.com,new,0 3 * * *,true,pw',          // error: duplicate row
    'example.com,bad,not a cron,true,pw',         // error: schedule
  ].join('\n');
  const { rows, counts } = planImport(csv);
  assert.deepEqual(counts, { create: 1, update: 1, unchanged: 1, error: 4 });
  assert.deepEqual(rows[0].changes, ['schedule']);
  assert.equal(rows[3].line, 5);
  assert.match(rows[3].error, /password/i);
  assert.match(rows[5].error, /Duplicate/);
});

test('applyImport writes valid rows, keeps stored passwords, skips errors', () => {
  db.exec('DELETE FROM jobs');
  createJob({ domain: 'example.com', subdomain: 'home', password: 'keepme', schedule: '*/5 * * * *', enabled: true });
  const r = applyImport('domain,subdomain,schedule,enabled,description\nexample.com,home,0 * * * *,false,Updated\nexample.com,bad,nope,true,\n');
  assert.equal(r.updated, 1);
  assert.equal(r.skipped, 1);
  const full = parseCsv(exportJobsCsv({ includeSecrets: true }).csv);
  assert.deepEqual([...full[1]].slice(0, 7), ['example.com', 'home', 'Updated', 'structured', '0 * * * *', 'false', 'keepme']);
});

test('planImport rejects files without the required columns', () => {
  assert.throws(() => planImport('domain,schedule\nexample.com,* * * * *'), /subdomain/);
  assert.throws(() => planImport(''), /empty/);
});
