// Step-up 2FA: destructive actions need a fresh authenticator code even though the
// admin is already logged in. A hijacked or unattended session can then still browse,
// but cannot delete jobs or rewrite DNS records at Namecheap.
//
// Used for: DELETE /api/jobs/:id (with or without Namecheap removal),
//           POST /api/dns/apply, POST /api/dns/restore,
//           POST /api/jobs/import and a jobs export that includes secrets.
// The code goes in the JSON body as `totp` (or the X-2FA-Code header for CSV
// uploads): a 6-digit TOTP or a recovery code.
// A TOTP code is single-use (replay protection), so a code just used to log in is
// refused; the user waits for the next one. Failures count toward the login lockout.
import { HttpError } from '../libs/errors.js';
import { logEvent } from '../libs/events.js';
import {
  getUser,
  lockedForMs,
  recordFailure,
  verifyUserTotp,
  isRecoveryCodeFormat,
  consumeRecoveryCode,
  remainingRecoveryCodes,
} from './auth.js';

/** Returns 'totp' | 'recovery' | null. Exported for tests. */
export function checkStepUpCode(user, code) {
  const c = String(code ?? '').trim();
  if (/^\d{6}$/.test(c.replace(/\s+/g, ''))) return verifyUserTotp(user, c) ? 'totp' : null;
  if (isRecoveryCodeFormat(c)) return consumeRecoveryCode(user.id, c) ? 'recovery' : null;
  return null;
}

/** Express middleware factory. `action` is a short label for the activity log. */
export function requireStepUp(action) {
  return (req, res, next) => {
    const user = getUser(req.session?.userId);
    if (!user) throw new HttpError(401, 'Not logged in', 'AUTH');
    const locked = lockedForMs(user);
    if (locked > 0) {
      throw new HttpError(429, `Too many failed attempts. Try again in ${Math.ceil(locked / 60000)} minute(s).`, 'LOCKED');
    }
    // JSON bodies carry the code as `totp`; raw CSV uploads send it in the X-2FA-Code header.
    const code = req.body?.totp ?? req.get?.('x-2fa-code');
    if (code === undefined || code === null || String(code).trim() === '') {
      throw new HttpError(403, 'Enter your 2FA code to confirm this action', 'STEP_UP_REQUIRED');
    }
    const method = checkStepUpCode(user, code);
    if (!method) {
      const { locked: nowLocked } = recordFailure(user);
      logEvent({
        type: 'auth.fail',
        level: nowLocked ? 'error' : 'warn',
        message: `2FA confirmation failed for ${action}${nowLocked ? '; account locked for 15 minutes' : ''}`,
        data: { username: user.username, reason: 'bad step-up code', action, ip: req.ip, locked: nowLocked },
      });
      throw new HttpError(403, 'Invalid or already-used 2FA code. Wait for the next code and try again.', 'STEP_UP_FAILED');
    }
    if (method === 'recovery') {
      logEvent({
        type: 'auth.login',
        level: 'warn',
        message: `Recovery code used to confirm ${action}`,
        data: { username: user.username, action, recoveryCodesLeft: remainingRecoveryCodes(user.id) },
      });
    }
    next();
  };
}
