import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDdnsUrl, maskedCommand, parseDdnsResponse } from '../functions/ddns.js';

const OK_XML = `<?xml version="1.0" encoding="utf-16"?>
<interface-response><Command>SETDNSHOST</Command><Language>eng</Language><IP>203.0.113.7</IP><ErrCount>0</ErrCount><errors /><ResponseCount>0</ResponseCount><responses /><Done>true</Done><debug><![CDATA[]]></debug></interface-response>`;

const ERR_XML = `<?xml version="1.0" encoding="utf-16"?>
<interface-response><Command>SETDNSHOST</Command><Language>eng</Language><ErrCount>1</ErrCount><errors><Err1>Passwords do not match</Err1></errors><ResponseCount>1</ResponseCount><responses><response><Description>Passwords do not match</Description><ResponseNumber>304156</ResponseNumber><ResponseString>Validation error; invalid ; password</ResponseString></response></responses><Done>true</Done><debug><![CDATA[]]></debug></interface-response>`;

const BASE = 'https://dynamicdns.park-your-domain.com/update';

test('buildDdnsUrl encodes host/domain/password/ip', () => {
  const url = new URL(buildDdnsUrl({ host: 'home', domain: 'example.com', password: 'p&ss=1', ip: '203.0.113.7', baseUrl: BASE }));
  assert.equal(url.origin + url.pathname, BASE);
  assert.equal(url.searchParams.get('host'), 'home');
  assert.equal(url.searchParams.get('domain'), 'example.com');
  assert.equal(url.searchParams.get('password'), 'p&ss=1');
  assert.equal(url.searchParams.get('ip'), '203.0.113.7');
});

test('buildDdnsUrl defaults empty host to @', () => {
  const url = new URL(buildDdnsUrl({ host: '', domain: 'example.com', password: 'x', ip: '1.2.3.4', baseUrl: BASE }));
  assert.equal(url.searchParams.get('host'), '@');
});

test('maskedCommand hides the password', () => {
  const cmd = maskedCommand({ host: 'home', domain: 'example.com', baseUrl: BASE });
  assert.equal(cmd, `curl "${BASE}?host=home&domain=example.com&password=********&ip=<live-ip>"`);
});

test('parseDdnsResponse: success', () => {
  const r = parseDdnsResponse(OK_XML);
  assert.equal(r.ok, true);
  assert.equal(r.errCount, 0);
  assert.equal(r.ip, '203.0.113.7');
  assert.deepEqual(r.errors, []);
});

test('parseDdnsResponse: error', () => {
  const r = parseDdnsResponse(ERR_XML);
  assert.equal(r.ok, false);
  assert.equal(r.errCount, 1);
  assert.deepEqual(r.errors, ['Passwords do not match']);
});

test('parseDdnsResponse: garbage', () => {
  assert.equal(parseDdnsResponse('<html>nope</html>').ok, false);
  assert.equal(parseDdnsResponse('').ok, false);
});
