import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import otplib from 'otplib';
import { db, getSetting } from '../libs/db.js';
import { encrypt } from '../libs/crypto.js';
import { generateTotpSecret, getUser, generateRecoveryCodes, storeRecoveryCodes } from '../functions/auth.js';
import { checkStepUpCode, requireStepUp } from '../functions/stepUp.js';
import { verifyEncryptionKey, EncryptionKeyMismatchError } from '../libs/keyCheck.js';

const { authenticator } = otplib;

function makeUser(secret) {
  const r = db
    .prepare('INSERT INTO users (username, password_hash, totp_secret_enc, created_at) VALUES (?, ?, ?, ?)')
    .run(`stepup${Date.now()}${Math.random()}`, 'x', encrypt(secret), new Date().toISOString());
  return getUser(Number(r.lastInsertRowid));
}

// Run the middleware and report what it did: 'next' or the thrown error.
function run(mw, req) {
  try {
    let called = false;
    mw(req, {}, () => { called = true; });
    return called ? 'next' : 'nothing';
  } catch (err) {
    return err;
  }
}

test('step-up accepts a fresh TOTP once, then refuses the replay', () => {
  const secret = generateTotpSecret();
  const user = makeUser(secret);
  const code = authenticator.generate(secret);
  assert.equal(checkStepUpCode(user, code), 'totp');
  assert.equal(checkStepUpCode(getUser(user.id), code), null);
});

test('step-up accepts a recovery code once', () => {
  const user = makeUser(generateTotpSecret());
  const codes = generateRecoveryCodes();
  storeRecoveryCodes(user.id, codes);
  assert.equal(checkStepUpCode(user, codes[0]), 'recovery');
  assert.equal(checkStepUpCode(user, codes[0]), null);
});

test('requireStepUp: missing code is 403 STEP_UP_REQUIRED, bad code is STEP_UP_FAILED and counts a failure', () => {
  const user = makeUser(generateTotpSecret());
  const mw = requireStepUp('test action');
  const missing = run(mw, { session: { userId: user.id }, body: {} });
  assert.equal(missing.status, 403);
  assert.equal(missing.code, 'STEP_UP_REQUIRED');

  const bad = run(mw, { session: { userId: user.id }, body: { totp: '000000' }, ip: '::1' });
  assert.equal(bad.status, 403);
  assert.equal(bad.code, 'STEP_UP_FAILED');
  assert.equal(getUser(user.id).failed_count, 1);
});

test('requireStepUp: a valid code calls next()', () => {
  const secret = generateTotpSecret();
  const user = makeUser(secret);
  const mw = requireStepUp('test action');
  assert.equal(run(mw, { session: { userId: user.id }, body: { totp: authenticator.generate(secret) } }), 'next');
});

test('requireStepUp: refuses while the account is locked', () => {
  const secret = generateTotpSecret();
  const user = makeUser(secret);
  db.prepare('UPDATE users SET locked_until = ? WHERE id = ?').run(Date.now() + 60000, user.id);
  const err = run(requireStepUp('x'), { session: { userId: user.id }, body: { totp: authenticator.generate(secret) } });
  assert.equal(err.status, 429);
});

test('verifyEncryptionKey writes a canary, then detects a changed key', () => {
  db.exec("DELETE FROM settings WHERE key = 'encryptionKeyCheck'");
  verifyEncryptionKey();
  assert.ok(getSetting('encryptionKeyCheck'));
  verifyEncryptionKey(); // same key: fine

  // Simulate a database encrypted with a different key.
  const foreign = encrypt('crondns-key-check', 'b'.repeat(64));
  db.prepare("UPDATE settings SET value = ? WHERE key = 'encryptionKeyCheck'").run(JSON.stringify(foreign));
  assert.throws(() => verifyEncryptionKey(), EncryptionKeyMismatchError);
  db.exec("DELETE FROM settings WHERE key = 'encryptionKeyCheck'");
});
