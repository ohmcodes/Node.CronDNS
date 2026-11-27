// First-run setup: deploy token -> account + TOTP enrollment -> confirm.
import { Router } from 'express';
import { db, hasAdmin, transaction } from '../libs/db.js';
import { encrypt, hashPassword } from '../libs/crypto.js';
import { logEvent } from '../libs/events.js';
import { setupLimiter, regenerateSession, saveSession } from '../libs/middleware.js';
import { HttpError, badRequest } from '../libs/errors.js';
import { verifySetupToken, burnSetupTokens } from '../functions/setup.js';
import { generateTotpSecret, totpEnrollment, verifyTotp, generateRecoveryCodes, storeRecoveryCodes } from '../functions/auth.js';

const router = Router();

function requireNoAdmin(req, res, next) {
  if (hasAdmin()) return next(new HttpError(403, 'Setup has already been completed', 'SETUP_DONE'));
  next();
}

router.get('/status', (req, res) => {
  res.json({ needsSetup: !hasAdmin() });
});

router.post('/token', setupLimiter, requireNoAdmin, async (req, res) => {
  if (!verifySetupToken(req.body?.token)) {
    logEvent({ type: 'auth.fail', level: 'warn', message: 'Invalid setup token attempt', data: { ip: req.ip } });
    throw new HttpError(401, 'Invalid setup token', 'BAD_TOKEN');
  }
  await regenerateSession(req);
  req.session.setupTokenOk = true;
  await saveSession(req);
  res.json({ ok: true });
});

router.post('/account', setupLimiter, requireNoAdmin, async (req, res) => {
  if (!req.session.setupTokenOk) throw new HttpError(403, 'Enter the deploy token first', 'TOKEN_REQUIRED');
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) throw badRequest('Username must be 3-32 characters: letters, digits, _ . -');
  if (password.length < 12) throw badRequest('Password must be at least 12 characters');
  if (password.length > 256) throw badRequest('Password is too long');

  const secret = generateTotpSecret();
  // The pending account lives only in the session until the TOTP is confirmed.
  req.session.pendingAccount = {
    username,
    passwordHash: await hashPassword(password),
    totpSecretEnc: encrypt(secret),
    secret, // needed for verification; the session row is server-side only
  };
  await saveSession(req);
  res.json(await totpEnrollment(username, secret));
});

router.post('/confirm', setupLimiter, requireNoAdmin, async (req, res) => {
  const pending = req.session.pendingAccount;
  if (!req.session.setupTokenOk || !pending) throw new HttpError(403, 'Create the account first', 'ACCOUNT_REQUIRED');
  const step = verifyTotp(pending.secret, req.body?.code);
  if (step === null) throw new HttpError(400, 'Invalid authenticator code', 'BAD_CODE');

  const recoveryCodes = generateRecoveryCodes(10);
  const userId = transaction(() => {
    if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) throw new HttpError(403, 'Setup has already been completed', 'SETUP_DONE');
    const now = new Date().toISOString();
    const r = db
      .prepare('INSERT INTO users (username, password_hash, totp_secret_enc, last_totp_step, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(pending.username, pending.passwordHash, pending.totpSecretEnc, step, now, now);
    const id = Number(r.lastInsertRowid);
    storeRecoveryCodes(id, recoveryCodes);
    burnSetupTokens();
    return id;
  });

  await regenerateSession(req);
  req.session.userId = userId;
  req.session.username = pending.username;
  await saveSession(req);
  logEvent({ type: 'setup', message: `Admin account "${pending.username}" created`, data: { username: pending.username, ip: req.ip } });
  res.json({ recoveryCodes });
});

export default router;
