import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import otplib from 'otplib';
import { db } from '../libs/db.js';
import { encrypt } from '../libs/crypto.js';
import {
  generateTotpSecret,
  verifyTotp,
  verifyUserTotp,
  generateRecoveryCodes,
  storeRecoveryCodes,
  consumeRecoveryCode,
  remainingRecoveryCodes,
  recordFailure,
  lockedForMs,
  getUser,
  LOCK_AFTER,
} from '../functions/auth.js';
import { issueSetupToken, verifySetupToken, burnSetupTokens } from '../functions/setup.js';

const { authenticator } = otplib;
let n = 0;

function makeUser(secret) {
  const r = db
    .prepare('INSERT INTO users (username, password_hash, totp_secret_enc, created_at) VALUES (?, ?, ?, ?)')
    .run(`user${++n}`, 'x', encrypt(secret), new Date().toISOString());
  return getUser(Number(r.lastInsertRowid));
}

test('TOTP verify with an otplib-generated code', () => {
  const secret = generateTotpSecret();
  const code = authenticator.generate(secret);
  assert.notEqual(verifyTotp(secret, code), null);
  assert.equal(verifyTotp(secret, 'abc'), null);
  assert.equal(verifyTotp(secret, ''), null);
  const other = generateTotpSecret();
  const wrong = authenticator.generate(other);
  if (wrong !== code) assert.equal(verifyTotp(secret, wrong), null);
});

test('TOTP replay is rejected for a stored user', () => {
  const secret = generateTotpSecret();
  const user = makeUser(secret);
  const code = authenticator.generate(secret);
  assert.equal(verifyUserTotp(user, code), true);
  assert.equal(verifyUserTotp(getUser(user.id), code), false);
});

test('recovery codes: format, consume exactly once', () => {
  const user = makeUser(generateTotpSecret());
  const codes = generateRecoveryCodes(10);
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[a-z0-9]{4}-[a-z0-9]{4}$/);
  storeRecoveryCodes(user.id, codes);
  assert.equal(remainingRecoveryCodes(user.id), 10);
  assert.equal(consumeRecoveryCode(user.id, codes[0].toUpperCase()), true);
  assert.equal(consumeRecoveryCode(user.id, codes[0]), false);
  assert.equal(consumeRecoveryCode(user.id, 'zzzz-zzzz'), false);
  assert.equal(remainingRecoveryCodes(user.id), 9);
  // Stored as hashes, never plaintext.
  const rows = db.prepare('SELECT code_hash FROM recovery_codes WHERE user_id = ?').all(user.id);
  assert.ok(rows.every((r) => !codes.includes(r.code_hash)));
});

test('lockout after repeated failures', () => {
  let user = makeUser(generateTotpSecret());
  for (let i = 0; i < LOCK_AFTER; i++) {
    recordFailure(user);
    user = getUser(user.id);
  }
  assert.ok(lockedForMs(user) > 14 * 60 * 1000);
});

test('setup token verify + burn', () => {
  const token = issueSetupToken('');
  assert.equal(token.length, 24);
  assert.equal(verifySetupToken(token), true);
  assert.equal(verifySetupToken(`${token}x`), false);
  burnSetupTokens();
  assert.equal(verifySetupToken(token), false);
});
