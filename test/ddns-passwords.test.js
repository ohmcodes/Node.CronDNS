import './helpers.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, getSetting } from '../libs/db.js';
import { createJob, updateJob, getJob, getJobRow } from '../functions/jobs.js';
import { stopScheduler } from '../functions/scheduler.js';
import {
  setDomainPassword,
  getDomainPassword,
  hasDomainPassword,
  listDomainPasswords,
  removeDomainPassword,
} from '../functions/ddnsPasswords.js';
import { saveNamecheapSettings, getNamecheapSettings, apiErrorHint, setJobDnsStatus, createPreview } from '../functions/namecheapApi.js';
import { exportJobsCsv } from '../functions/jobsCsv.js';

after(() => stopScheduler());

const base = { subdomain: 'home', schedule: '*/5 * * * *', mode: 'structured' };

test('domain passwords are stored encrypted and listed without secrets', () => {
  setDomainPassword('Pw-Example.com', 's3cret-ddns');
  assert.equal(getDomainPassword('pw-example.com'), 's3cret-ddns');
  assert.ok(hasDomainPassword('pw-example.com'));
  const raw = JSON.stringify(getSetting('ddnsPasswords'));
  assert.ok(!raw.includes('s3cret-ddns'), 'plain password must not be stored');
  const list = listDomainPasswords();
  assert.deepEqual(list.map((p) => p.domain), ['pw-example.com']);
  assert.ok(!JSON.stringify(list).includes('s3cret'));
  removeDomainPassword('pw-example.com');
  assert.equal(getDomainPassword('pw-example.com'), null);
  assert.throws(() => setDomainPassword('not a domain', 'x'), /Invalid domain/);
});

test('a job may omit its password when the domain has one saved', () => {
  assert.throws(() => createJob({ ...base, domain: 'nopw.com' }), /No Dynamic DNS password/);
  setDomainPassword('shared.com', 'domain-pass');
  const job = createJob({ ...base, domain: 'shared.com' });
  assert.equal(job.hasPassword, false);
  assert.equal(job.passwordSource, 'domain');
  assert.equal(getJobRow(job.id).password_enc, null);
});

test('rememberPassword saves the typed password for the whole domain', () => {
  const job = createJob({ ...base, subdomain: 'nas', domain: 'remember.com', password: 'typed-pass', rememberPassword: true });
  assert.equal(job.passwordSource, 'domain');
  assert.equal(getJobRow(job.id).password_enc, null);
  assert.equal(getDomainPassword('remember.com'), 'typed-pass');

  // Without rememberPassword the password stays on the job and wins.
  const own = updateJob(job.id, { ...base, subdomain: 'nas', domain: 'remember.com', password: 'own-pass' });
  assert.equal(own.passwordSource, 'job');
  assert.equal(getDomainPassword('remember.com'), 'typed-pass');

  // Export with secrets gives the password the job actually uses.
  const { csv } = exportJobsCsv({ includeSecrets: true });
  assert.match(csv, /own-pass/);
});

test('one Namecheap username fills both ApiUser and UserName', () => {
  const s = saveNamecheapSettings({ username: 'myuser', clientIp: '' });
  assert.equal(s.username, 'myuser');
  assert.equal(s.apiUser, 'myuser');
  assert.throws(() => saveNamecheapSettings({ username: 'me@example.com' }), /not your email/);
  assert.equal(getNamecheapSettings().apiUser, 'myuser');
});

test('common Namecheap API errors get a plain next step', () => {
  assert.match(apiErrorHint('Invalid request IP: 203.0.113.5 (1011150)'), /whitelist/i);
  assert.match(apiErrorHint('API Key is invalid or API access has not been enabled'), /API key/);
  assert.equal(apiErrorHint('something else'), '');
});

test('a failed "create at Namecheap" is stored on the job and logged', async () => {
  setDomainPassword('status.com', 'p');
  const job = createJob({ ...base, domain: 'status.com' });
  // No API key configured -> NAMECHEAP_NOT_CONFIGURED.
  await assert.rejects(
    createPreview({ domain: 'status.com', host: 'home', action: 'add', ip: '203.0.113.7', jobId: job.id }),
    (err) => err.code === 'NAMECHEAP_NOT_CONFIGURED',
  );
  const dns = getJob(job.id).dns;
  assert.equal(dns.status, 'error');
  assert.match(dns.message, /not set up/);
  const ev = db.prepare("SELECT * FROM events WHERE type = 'dns.sethosts' AND job_id = ? ORDER BY id DESC").get(job.id);
  assert.ok(ev, 'failure is in the activity log');
  assert.equal(ev.level, 'error');

  setJobDnsStatus(job.id, 'ok', 'done');
  assert.equal(getJob(job.id).dns.status, 'ok');
});

test('useDomainPassword drops the job password in favour of the saved one', () => {
  setDomainPassword('switch.com', 'domain-pass');
  const job = createJob({ ...base, domain: 'switch.com', password: 'own' });
  assert.equal(job.passwordSource, 'job');
  const back = updateJob(job.id, { ...base, domain: 'switch.com', useDomainPassword: true });
  assert.equal(back.passwordSource, 'domain');
  assert.equal(getJobRow(job.id).password_enc, null);
});
