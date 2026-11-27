// Shared Express middleware: auth gate, CSRF, rate limits, error handler.
import { rateLimit } from 'express-rate-limit';
import { hasAdmin } from './db.js';
import { randomToken, safeEqual } from './crypto.js';
import { logEvent } from './events.js';
import { logger } from './logger.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** API gate: 409 while no admin exists, 401 when not logged in. */
export function requireAuth(req, res, next) {
  if (!hasAdmin()) return res.status(409).json({ error: 'Setup required', code: 'SETUP_REQUIRED' });
  if (!req.session?.userId) return res.status(401).json({ error: 'Not logged in', code: 'AUTH' });
  next();
}

export function ensureCsrfToken(req) {
  if (!req.session.csrfToken) req.session.csrfToken = randomToken(24);
  return req.session.csrfToken;
}

/** Synchronizer-token CSRF check for mutating API calls. */
export function csrfProtect(req, res, next) {
  if (!MUTATING.has(req.method)) return next();
  const expected = req.session?.csrfToken;
  const got = req.get('x-csrf-token');
  if (!expected || !got || !safeEqual(expected, got)) {
    return res.status(403).json({ error: 'Invalid or missing CSRF token', code: 'CSRF' });
  }
  next();
}

/**
 * Regenerate the session id (prevents fixation) while keeping the CSRF token,
 * so the frontend does not need to re-fetch it after login.
 */
export function regenerateSession(req) {
  const csrfToken = req.session.csrfToken;
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      if (csrfToken) req.session.csrfToken = csrfToken;
      resolve();
    });
  });
}

export function saveSession(req) {
  return new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
}

function limiter(windowMs, limit) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).json({ error: 'Too many requests, try again later', code: 'RATE_LIMIT' }),
  });
}

export const setupLimiter = limiter(15 * 60 * 1000, 30);
export const authLimiter = limiter(15 * 60 * 1000, 30);

export function notFoundApi(req, res) {
  res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  // body-parser errors (bad JSON, too large) carry a 4xx status.
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body', code: 'BAD_JSON' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Body too large', code: 'TOO_LARGE' });
  const status = Number(err?.status) || 500;
  if (status === 502) {
    // Upstream (Namecheap) failure: expected operationally, no stack needed.
    logger.warn(`${req.method} ${req.originalUrl.split('?')[0]}: ${err.message}`);
  } else if (status >= 500) {
    logger.error(`${req.method} ${req.originalUrl.split('?')[0]} failed:`, err?.stack || err);
    logEvent({ type: 'error', level: 'error', message: `${req.method} ${req.originalUrl.split('?')[0]}: ${err?.message || 'error'}` });
  }
  if (res.headersSent) return;
  const body = { error: status === 500 ? 'Internal server error' : err.message || 'Error' };
  if (err?.code && typeof err.code === 'string') body.code = err.code;
  res.status(status).json(body);
}
