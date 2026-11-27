import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, decrypt, hashPassword, verifyPassword, sha256, safeEqual, randomToken } from '../libs/crypto.js';

test('encrypt/decrypt round-trip', () => {
  const secret = 'ddns-p@ss / ünïcødé';
  const enc = encrypt(secret);
  assert.notEqual(enc, secret);
  assert.ok(enc.startsWith('v1:'));
  assert.equal(decrypt(enc), secret);
  assert.notEqual(encrypt(secret), enc, 'random IV each time');
});

test('decrypt rejects tampering and wrong key', () => {
  const enc = encrypt('hello');
  const parts = enc.split(':');
  const ct = Buffer.from(parts[3], 'base64');
  ct[0] ^= 1;
  parts[3] = ct.toString('base64');
  assert.throws(() => decrypt(parts.join(':')));
  assert.throws(() => decrypt(enc, 'b'.repeat(64)));
});

test('hashPassword / verifyPassword', async () => {
  const h = await hashPassword('correct horse battery');
  assert.match(h, /^scrypt\$/);
  assert.equal(await verifyPassword('correct horse battery', h), true);
  assert.equal(await verifyPassword('wrong', h), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
});

test('helpers', () => {
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.ok(randomToken(16).length >= 21);
});
