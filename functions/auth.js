// Authentication primitives: TOTP, recovery codes and login lockout.
import crypto from 'node:crypto';
import otplib from 'otplib';
import QRCode from 'qrcode';
import { db } from '../libs/db.js';
import { decrypt, sha256 } from '../libs/crypto.js';

const { authenticator } = otplib;
// window 1 = accept the previous/next 30s step to tolerate clock drift.
authenticator.options = { window: 1 };

export const LOCK_AFTER = 5;
export const LOCK_MS = 15 * 60 * 1000;
export const ISSUER = 'CronDNS';

export function generateTotpSecret() {
  return authenticator.generateSecret(20);
}

export async function totpEnrollment(username, secret) {
  const otpauthUrl = authenticator.keyuri(username, ISSUER, secret);
  const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { errorCorrectionLevel: 'M', margin: 1, width: 240 });
  return { secret, otpauthUrl, qrDataUrl };
}

/**
 * Verify a TOTP code. Returns the absolute time step that matched, or null.
 * Callers persist the step to reject replays of the same code.
 */
export function verifyTotp(secret, code) {
  const token = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(token)) return null;
  try {
    const delta = authenticator.checkDelta(token, secret);
    if (delta === null || delta === undefined) return null;
    return Math.floor(Date.now() / 1000 / 30) + delta;
  } catch {
    return null;
  }
}

/** Verify + replay-protect a TOTP for a stored user. */
export function verifyUserTotp(user, code) {
  let secret;
  try {
    secret = decrypt(user.totp_secret_enc);
  } catch {
    return false;
  }
  const step = verifyTotp(secret, code);
  if (step === null || step <= (user.last_totp_step || 0)) return false;
  db.prepare('UPDATE users SET last_totp_step = ? WHERE id = ?').run(step, user.id);
  return true;
}

// ---------------------------------------------------------------- recovery codes

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes (0/o, 1/l/i)

function randomCode() {
  const pick = () => Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
  return `${pick()}-${pick()}`;
}

export function normalizeRecoveryCode(code) {
  const s = String(code ?? '').trim().toLowerCase().replace(/\s+/g, '');
  // The login form accepts "xxxxxxxx" without the dash; store/compare as "xxxx-xxxx".
  return /^[a-z0-9]{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}

export function isRecoveryCodeFormat(code) {
  return /^[a-z0-9]{4}-[a-z0-9]{4}$/.test(normalizeRecoveryCode(code));
}

export function generateRecoveryCodes(n = 10) {
  const set = new Set();
  while (set.size < n) set.add(randomCode());
  return [...set];
}

/** Replace a user's recovery codes; only hashes are stored. */
export function storeRecoveryCodes(userId, codes) {
  db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
  const ins = db.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)');
  for (const c of codes) ins.run(userId, sha256(normalizeRecoveryCode(c)));
}

/** Consume a recovery code. Returns true exactly once per code. */
export function consumeRecoveryCode(userId, code) {
  if (!isRecoveryCodeFormat(code)) return false;
  // Codes are high-entropy random values, so an indexed hash lookup is safe.
  const res = db
    .prepare('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL')
    .run(new Date().toISOString(), userId, sha256(normalizeRecoveryCode(code)));
  return res.changes === 1;
}

export function remainingRecoveryCodes(userId) {
  return db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').get(userId).n;
}

// ---------------------------------------------------------------- lockout

export function findUser(username) {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(String(username ?? ''));
}

export function getUser(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

export function lockedForMs(user) {
  return Math.max(0, (user?.locked_until || 0) - Date.now());
}

/** Count a failure; locks the account after LOCK_AFTER consecutive failures. */
export function recordFailure(user) {
  // Increment in SQL, not from the (possibly stale) row the caller read before
  // an async password check: parallel attempts must all count toward the lock.
  const r = db.prepare('UPDATE users SET failed_count = failed_count + 1 WHERE id = ? RETURNING failed_count').get(user.id);
  const failed = r?.failed_count ?? 1;
  const lockedUntil = failed >= LOCK_AFTER ? Date.now() + LOCK_MS : 0;
  if (lockedUntil) db.prepare('UPDATE users SET failed_count = 0, locked_until = ? WHERE id = ?').run(lockedUntil, user.id);
  return { failed, locked: !!lockedUntil };
}

export function recordSuccess(user) {
  db.prepare('UPDATE users SET failed_count = 0, locked_until = 0, last_login_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    user.id,
  );
}
