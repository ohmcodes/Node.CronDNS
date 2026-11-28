import './helpers.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createJob, listJobs, reorderJobs } from '../functions/jobs.js';
import { stopScheduler, runAllJobs } from '../functions/scheduler.js';
import { setDomainPassword } from '../functions/ddnsPasswords.js';
import { exportJobsCsv, applyImport } from '../functions/jobsCsv.js';
import { originOk } from '../routes/ws.js';
import { storageStatus } from '../libs/storage.js';

after(() => stopScheduler());

setDomainPassword('order.com', 'pw');
const mk = (sub, extra = {}) => createJob({ domain: 'order.com', subdomain: sub, schedule: '*/5 * * * *', enabled: false, ...extra });
const a = mk('a');
const b = mk('b');
const c = mk('c');

test('new jobs go to the end; reorderJobs saves a manual order', () => {
  assert.deepEqual(listJobs().map((j) => j.subdomain), ['a', 'b', 'c']);
  reorderJobs([c.id, a.id, b.id]);
  assert.deepEqual(listJobs().map((j) => j.subdomain), ['c', 'a', 'b']);
  // Ids left out keep their order after the listed ones.
  reorderJobs([b.id]);
  assert.deepEqual(listJobs().map((j) => j.subdomain), ['b', 'c', 'a']);
  assert.throws(() => reorderJobs([a.id, a.id]), /duplicates/);
  assert.throws(() => reorderJobs([]), /non-empty/);
});

test('runAllJobs only runs enabled jobs', async () => {
  const r = await runAllJobs('manual');
  assert.equal(r.total, 0); // all three are disabled
});

test('export can be limited to selected jobs', () => {
  const { csv, count } = exportJobsCsv({ ids: [a.id] });
  assert.equal(count, 1);
  assert.match(csv, /order\.com","a"|order\.com,a/);
  assert.doesNotMatch(csv, /"b"|,b,/);
});

test('import can skip or replace existing jobs, and pick lines', () => {
  const csv = 'domain,subdomain,schedule,description\r\norder.com,a,0 * * * *,changed\r\norder.com,new1,*/5 * * * *,x\r\norder.com,new2,*/5 * * * *,y\r\n';
  const skipped = applyImport(csv, { onExisting: 'skip', lines: [2, 3] });
  assert.equal(skipped.created, 1);
  assert.equal(skipped.updated, 0);
  assert.equal(listJobs().find((j) => j.subdomain === 'a').description, '');
  assert.ok(!listJobs().some((j) => j.subdomain === 'new2'), 'line 4 was not selected');

  const replaced = applyImport(csv, { onExisting: 'replace', lines: [2] });
  assert.equal(replaced.updated, 1);
  assert.equal(listJobs().find((j) => j.subdomain === 'a').description, 'changed');
});

test('WebSocket origin check: same host, forwarded host, allow-list', () => {
  const req = (origin, host, fwd) => ({ headers: { origin, host, ...(fwd ? { 'x-forwarded-host': fwd } : {}) } });
  const opts = { trustProxy: false, allowedOrigins: [] };
  assert.ok(originOk(req('http://10.0.0.5:3015', '10.0.0.5:3015'), opts));
  assert.ok(originOk(req('https://dns.example.com', 'dns.example.com:443'), opts), 'default port ignored');
  assert.ok(!originOk(req('https://evil.example', 'dns.example.com'), opts));
  // Reverse proxy that rewrites Host:
  assert.ok(!originOk(req('https://dns.example.com', 'crondns:3015', 'dns.example.com'), opts));
  assert.ok(originOk(req('https://dns.example.com', 'crondns:3015', 'dns.example.com'), { ...opts, trustProxy: 1 }));
  assert.ok(originOk(req('https://dns.example.com', 'crondns:3015'), { ...opts, allowedOrigins: ['https://dns.example.com'] }));
  assert.ok(originOk({ headers: { host: 'x' } }, opts), 'no Origin header (non-browser client)');
});

test('storageStatus flags an unmounted data folder in Docker', () => {
  const st = storageStatus({ dataDir: '/definitely/not/a/mount', inDocker: true, dbExisted: false });
  if (st.mounted === null) return; // /proc/self/mountinfo not available on this OS
  assert.equal(st.persistent, false);
  assert.match(st.warning, /not mounted/);
  assert.equal(storageStatus({ dataDir: '/x', inDocker: false, dbExisted: true }).warning, null);
});

test('only one job per domain + subdomain', async () => {
  const { updateJob } = await import('../functions/jobs.js');
  assert.throws(() => mk('a'), (err) => err.status === 409 && err.code === 'DUPLICATE' && /already exists/.test(err.message));
  assert.throws(() => mk('A'), (err) => err.code === 'DUPLICATE', 'case-insensitive');
  // Renaming another job onto an existing host is refused; saving a job unchanged is fine.
  assert.throws(() => updateJob(b.id, { domain: 'order.com', subdomain: 'a', schedule: '*/5 * * * *', enabled: false }), (err) => err.code === 'DUPLICATE');
  assert.doesNotThrow(() => updateJob(b.id, { domain: 'order.com', subdomain: 'b', schedule: '*/5 * * * *', enabled: false }));
});
