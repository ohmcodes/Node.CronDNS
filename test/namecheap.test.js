import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  splitDomain,
  computeAdd,
  computeRemove,
  buildSetHostsParams,
  parseApiResponse,
  parseGetHosts,
} from '../functions/namecheapApi.js';

const HOSTS = [
  { name: '@', type: 'A', address: '198.51.100.1', ttl: 1799 },
  { name: 'www', type: 'CNAME', address: 'example.com.', ttl: 1799 },
  { name: '@', type: 'MX', address: 'mx1.mail.example.net.', ttl: 1799, mxPref: 10 },
  { name: '@', type: 'MX', address: 'mx2.mail.example.net.', ttl: 1799, mxPref: 20 },
  { name: '@', type: 'TXT', address: 'v=spf1 include:example.net ~all', ttl: 1799 },
  { name: 'home', type: 'A', address: '198.51.100.9', ttl: 300 },
  { name: 'home', type: 'TXT', address: 'keep-me', ttl: 1799 },
];

test('splitDomain handles single and multi-part TLDs', () => {
  assert.deepEqual(splitDomain('example.com'), { sld: 'example', tld: 'com' });
  assert.deepEqual(splitDomain('Example.CO.UK'), { sld: 'example', tld: 'co.uk' });
  assert.deepEqual(splitDomain('shop.com.au'), { sld: 'shop', tld: 'com.au' });
  assert.deepEqual(splitDomain('example.io'), { sld: 'example', tld: 'io' });
  assert.throws(() => splitDomain('sub.example.com'));
  assert.throws(() => splitDomain('not a domain'));
});

test('computeAdd adds a new A record and keeps everything else', () => {
  const { after, added, removed } = computeAdd(HOSTS, { name: 'nas', address: '203.0.113.5', ttl: 600 });
  assert.equal(removed.length, 0);
  assert.deepEqual(added, [{ name: 'nas', type: 'A', address: '203.0.113.5', ttl: 600 }]);
  assert.equal(after.length, HOSTS.length + 1);
  for (const h of HOSTS) assert.ok(after.includes(h));
  assert.equal(after.filter((h) => h.type === 'MX').length, 2);
});

test('computeAdd replaces an existing A record for the same name only', () => {
  const { after, added, removed } = computeAdd(HOSTS, { name: 'HOME', address: '203.0.113.5' });
  assert.equal(removed.length, 1);
  assert.equal(removed[0].address, '198.51.100.9');
  assert.equal(added[0].name, 'home');
  assert.equal(after.length, HOSTS.length);
  assert.ok(after.some((h) => h.name === 'home' && h.type === 'TXT'));
  assert.ok(after.some((h) => h.name === '@' && h.type === 'A'));
});

test('computeAdd refuses to shadow a CNAME', () => {
  assert.throws(() => computeAdd(HOSTS, { name: 'www', address: '203.0.113.5' }), /CNAME/);
});

test('computeRemove removes address records only and keeps MX/TXT', () => {
  const { after, removed, added } = computeRemove(HOSTS, { name: 'home' });
  assert.equal(added.length, 0);
  assert.deepEqual(removed, [HOSTS[5]]);
  assert.equal(after.length, HOSTS.length - 1);
  assert.ok(after.some((h) => h.name === 'home' && h.type === 'TXT'));
  assert.equal(after.filter((h) => h.type === 'MX').length, 2);
});

test('computeRemove refuses root', () => {
  assert.throws(() => computeRemove(HOSTS, { name: '@' }));
});

test('buildSetHostsParams numbers hosts, sets MXPref and keeps EmailType', () => {
  const p = buildSetHostsParams('example.co.uk', HOSTS, 'MX');
  assert.equal(p.SLD, 'example');
  assert.equal(p.TLD, 'co.uk');
  assert.equal(p.EmailType, 'MX');
  assert.equal(p.HostName1, '@');
  assert.equal(p.RecordType1, 'A');
  assert.equal(p.Address1, '198.51.100.1');
  assert.equal(p.TTL1, '1799');
  assert.equal(p.MXPref1, undefined);
  assert.equal(p.RecordType3, 'MX');
  assert.equal(p.MXPref3, '10');
  assert.equal(p.MXPref4, '20');
  assert.equal(p.HostName7, 'home');
  assert.equal(p.HostName8, undefined);
});

test('buildSetHostsParams infers EmailType=MX when MX records exist and none given', () => {
  assert.equal(buildSetHostsParams('example.com', HOSTS, null).EmailType, 'MX');
  assert.equal(buildSetHostsParams('example.com', [HOSTS[0]], null).EmailType, undefined);
  assert.equal(buildSetHostsParams('example.com', [HOSTS[0]], 'FWD').EmailType, 'FWD');
});

test('parse getHosts response', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<ApiResponse Status="OK" xmlns="http://api.namecheap.com/xml.response">
  <Errors /><Warnings />
  <RequestedCommand>namecheap.domains.dns.gethosts</RequestedCommand>
  <CommandResponse Type="namecheap.domains.dns.getHosts">
    <DomainDNSGetHostsResult Domain="example.com" EmailType="MX" IsUsingOurDNS="true">
      <host HostId="1" Name="@" Type="A" Address="198.51.100.1" MXPref="10" TTL="1799" IsActive="true" IsDDNSEnabled="false" />
      <host HostId="2" Name="@" Type="MX" Address="mx1.mail.example.net." MXPref="10" TTL="1799" IsActive="true" IsDDNSEnabled="false" />
    </DomainDNSGetHostsResult>
  </CommandResponse>
</ApiResponse>`;
  const out = parseGetHosts(parseApiResponse(xml));
  assert.equal(out.emailType, 'MX');
  assert.equal(out.isUsingOurDNS, true);
  assert.deepEqual(out.hosts, [
    { name: '@', type: 'A', address: '198.51.100.1', ttl: 1799 },
    { name: '@', type: 'MX', address: 'mx1.mail.example.net.', ttl: 1799, mxPref: 10 },
  ]);
});

test('parseApiResponse surfaces API errors', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?><ApiResponse Status="ERROR"><Errors><Error Number="1011150">Parameter RequestIP is invalid</Error></Errors></ApiResponse>`;
  assert.throws(() => parseApiResponse(xml), /RequestIP is invalid \(1011150\)/);
});

test('computeAdd is a no-op when an identical A record exists (case-insensitive name)', () => {
  const hosts = [...HOSTS, { name: 'NAS', type: 'A', address: '203.0.113.5', ttl: 300 }];
  const { after, added, removed } = computeAdd(hosts, { name: 'nas', address: '203.0.113.5' });
  assert.deepEqual(added, []);
  assert.deepEqual(removed, []);
  assert.deepEqual(after, hosts);
  // Different address still repoints.
  const r2 = computeAdd(hosts, { name: 'nas', address: '203.0.113.6' });
  assert.equal(r2.added.length, 1);
  assert.equal(r2.removed.length, 1);
});
