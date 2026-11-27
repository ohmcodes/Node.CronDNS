import './helpers.js';
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  saveNamecheapSettings,
  createPreview,
  applyPreview,
  restoreBackup,
  writeBackup,
  isValidBackupHost,
  withDomainLock,
} from '../functions/namecheapApi.js';

// Fake Namecheap XML API: keeps a host list in memory and records each command.
let state;
let calls;
const realFetch = globalThis.fetch;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function hostsXml() {
  return state.map((h) => `<host Name="${esc(h.name)}" Type="${h.type}" Address="${esc(h.address)}" TTL="${h.ttl}"/>`).join('');
}

globalThis.fetch = async (_url, { body }) => {
  const p = new URLSearchParams(body);
  const cmd = p.get('Command');
  calls.push(cmd);
  await delay(15); // widen the window a race would need
  let inner;
  if (cmd === 'namecheap.domains.dns.getHosts') {
    inner = `<DomainDNSGetHostsResult Domain="example.com" EmailType="NONE" IsUsingOurDNS="true">${hostsXml()}</DomainDNSGetHostsResult>`;
  } else {
    const next = [];
    for (let i = 1; p.has(`HostName${i}`); i++) {
      next.push({ name: p.get(`HostName${i}`), type: p.get(`RecordType${i}`), address: p.get(`Address${i}`), ttl: Number(p.get(`TTL${i}`)) });
    }
    state = next;
    inner = '<DomainDNSSetHostsResult Domain="example.com" IsSuccess="true"/>';
  }
  const xml = `<?xml version="1.0"?><ApiResponse Status="OK"><CommandResponse>${inner}</CommandResponse></ApiResponse>`;
  return new Response(xml, { status: 200 });
};
after(() => {
  globalThis.fetch = realFetch;
});

saveNamecheapSettings({ apiUser: 'tester', apiKey: 'abcdef0123456789', clientIp: '203.0.113.1', sandbox: true });

beforeEach(() => {
  state = [{ name: '@', type: 'A', address: '198.51.100.1', ttl: 1799 }];
  calls = [];
});

const GET = 'namecheap.domains.dns.getHosts';
const SET = 'namecheap.domains.dns.setHosts';

test('applyPreview and restoreBackup on the same domain do not interleave', async () => {
  const backup = writeBackup('example.com', [{ name: '@', type: 'A', address: '198.51.100.7', ttl: 1799 }], 'NONE');
  const preview = await createPreview({ domain: 'example.com', host: 'home', action: 'add', ip: '203.0.113.9' });
  calls = [];
  const [a, r] = await Promise.all([applyPreview(preview.previewId), restoreBackup(backup)]);
  assert.equal(a.ok, true);
  assert.equal(r.ok, true);
  // Each read->setHosts pair must complete before the next starts.
  assert.deepEqual(calls, [GET, SET, GET, SET]);
  // Restore ran last, so its list wins entirely.
  assert.deepEqual(state, [{ name: '@', type: 'A', address: '198.51.100.7', ttl: 1799 }]);
});

test('withDomainLock serialises per domain (case-insensitive) and survives errors', async () => {
  const order = [];
  const p1 = withDomainLock('Example.com', async () => { await delay(20); order.push(1); throw new Error('boom'); });
  const p2 = withDomainLock('example.com', async () => { order.push(2); });
  const p3 = withDomainLock('other.com', async () => { order.push(3); });
  await assert.rejects(p1, /boom/);
  await p2;
  await p3;
  assert.deepEqual(order, [3, 1, 2]);
});

test('restoreBackup rejects malformed host entries without calling the API', async () => {
  const bad = writeBackup('example.com', [{ name: '@', type: 'A', address: '198.51.100.7', ttl: 1799 }, { name: 'x', type: 'BOGUS', address: 'y' }], 'NONE');
  await assert.rejects(restoreBackup(bad), /malformed/);
  assert.deepEqual(calls, []);
});

test('isValidBackupHost checks name/type/address and record type', () => {
  assert.equal(isValidBackupHost({ name: '@', type: 'MX', address: 'mx.example.net.', ttl: 1799, mxPref: 10 }), true);
  assert.equal(isValidBackupHost({ name: '_dmarc', type: 'TXT', address: 'v=DMARC1; p=none' }), true);
  assert.equal(isValidBackupHost({ name: '', type: 'A', address: '1.2.3.4' }), false);
  assert.equal(isValidBackupHost({ name: 'a', type: 'a', address: '1.2.3.4' }), false);
  assert.equal(isValidBackupHost({ name: 'a', type: 'A' }), false);
  assert.equal(isValidBackupHost(null), false);
});

test('adding an identical A record yields an empty change and apply is a no-op', async () => {
  state.push({ name: 'home', type: 'A', address: '203.0.113.9', ttl: 300 });
  const preview = await createPreview({ domain: 'example.com', host: 'HOME', action: 'add', ip: '203.0.113.9' });
  assert.deepEqual(preview.added, []);
  assert.deepEqual(preview.removed, []);
  assert.deepEqual(preview.after, preview.before);
  calls = [];
  const res = await applyPreview(preview.previewId);
  assert.equal(res.ok, true);
  assert.equal(res.backupFile, null);
  assert.deepEqual(calls, []);
});
