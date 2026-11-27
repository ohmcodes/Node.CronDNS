// Login (password -> TOTP/recovery code), logout, whoami.
import { Router } from 'express';
import { hasAdmin } from '../libs/db.js';
import { verifyPassword, dummyVerify } from '../libs/crypto.js';
import { bus, logEvent } from '../libs/events.js';
import { authLimiter, regenerateSession, saveSession } from '../libs/middleware.js';
import { HttpError } from '../libs/errors.js';
import {
  findUser,
  getUser,
  lockedForMs,
  recordFailure,
  recordSuccess,
  verifyUserTotp,
  consumeRecoveryCode,
  isRecoveryCodeFormat,
  remainingRecoveryCodes,
} from '../functions/auth.js';

const router = Router();
const PENDING_MFA_MS = 5 * 60 * 1000;

function lockedError(ms) {
  const minutes = Math.ceil(ms / 60000);
  return new HttpError(429, `Too many failed attempts. Try again in ${minutes} minute(s).`, 'LOCKED');
}

// Same response for unknown user, wrong password and locked account, so the
// login endpoint can't be used to discover which usernames exist.
const badCredentials = () => new HttpError(401, 'Invalid credentials', 'BAD_CREDENTIALS');

function fail(req, user, reason) {
  let locked = false;
  if (user) locked = recordFailure(user).locked;
  logEvent({
    type: 'auth.fail',
    level: locked ? 'error' : 'warn',
    message: `Login failed (${reason})${locked ? '; account locked for 15 minutes' : ''}`,
    data: { username: user?.username ?? String(req.body?.username ?? '').slice(0, 64), reason, ip: req.ip, locked },
  });
  return locked;
}

router.post('/login', authLimiter, async (req, res) => {
  if (!hasAdmin()) throw new HttpError(409, 'Setup required', 'SETUP_REQUIRED');
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    throw new HttpError(400, 'Username and password are required', 'VALIDATION');
  }
  const user = findUser(username.trim());
  if (user && lockedForMs(user) > 0) {
    await dummyVerify(password); // keep timing similar to a real check
    logEvent({
      type: 'auth.fail',
      level: 'warn',
      message: 'Login failed (locked)',
      data: { username: user.username, reason: 'locked', ip: req.ip, locked: true },
    });
    throw badCredentials();
  }
  const ok = user ? await verifyPassword(password, user.password_hash) : await dummyVerify(password);
  if (!ok) {
    fail(req, user, 'bad credentials');
    throw badCredentials();
  }
  await regenerateSession(req);
  req.session.pendingMfa = { userId: user.id, at: Date.now() };
  await saveSession(req);
  res.json({ mfaRequired: true });
});

router.post('/mfa', authLimiter, async (req, res) => {
  const pending = req.session.pendingMfa;
  if (!pending || Date.now() - pending.at > PENDING_MFA_MS) {
    delete req.session.pendingMfa;
    throw new HttpError(401, 'Login session expired; enter your password again', 'AUTH');
  }
  const user = getUser(pending.userId);
  if (!user) throw new HttpError(401, 'Login session expired', 'AUTH');
  if (lockedForMs(user) > 0) throw lockedError(lockedForMs(user));

  const code = String(req.body?.code ?? '').trim();
  let method = null;
  if (/^\d{6}$/.test(code.replace(/\s+/g, ''))) {
    if (verifyUserTotp(user, code)) method = 'totp';
  } else if (isRecoveryCodeFormat(code)) {
    if (consumeRecoveryCode(user.id, code)) method = 'recovery';
  }
  if (!method) {
    // After the password step the account is known, so a 429 here leaks nothing.
    if (fail(req, user, 'bad 2FA code')) throw lockedError(15 * 60 * 1000);
    throw new HttpError(401, 'Invalid code', 'BAD_CODE');
  }

  recordSuccess(user);
  await regenerateSession(req);
  req.session.userId = user.id;
  req.session.username = user.username;
  await saveSession(req);
  const data = { username: user.username, method, ip: req.ip };
  if (method === 'recovery') data.recoveryCodesLeft = remainingRecoveryCodes(user.id);
  logEvent({
    type: 'auth.login',
    level: method === 'recovery' ? 'warn' : 'info',
    message: `${user.username} logged in${method === 'recovery' ? ' with a recovery code' : ''}`,
    data,
  });
  res.json({ ok: true });
});

router.post('/logout', async (req, res) => {
  const username = req.session?.username;
  const sid = req.sessionID;
  await new Promise((resolve) => req.session.destroy(() => resolve()));
  res.clearCookie('crondns.sid', { path: '/' });
  if (username) {
    logEvent({ type: 'auth.logout', message: `${username} logged out`, data: { username } });
    // Close any WebSocket that was authenticated with this session.
    bus.emit('session.destroyed', sid);
  }
  res.json({ ok: true });
});

router.get('/me', (req, res) => {
  if (!req.session?.userId) return res.status(401).json({ error: 'Not logged in', code: 'AUTH' });
  res.json({ username: req.session.username });
});

export default router;
