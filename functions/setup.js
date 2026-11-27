// First-run "deploy token". While no admin exists, a one-time token is printed
// to stdout (docker logs). Only someone with access to the server logs can
// start setup, which closes the "first visitor becomes admin" hole.
import crypto from 'node:crypto';
import { db, hasAdmin } from '../libs/db.js';
import { sha256 } from '../libs/crypto.js';
import { config } from '../libs/config.js';

function generateToken() {
  // 24 chars from an unambiguous alphabet.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return Array.from({ length: 24 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
}

/** Replace any unused token with a fresh one and return the plaintext. */
export function issueSetupToken(envToken = config.setupToken) {
  const token = envToken || generateToken();
  db.prepare('DELETE FROM setup_tokens WHERE used_at IS NULL').run();
  db.prepare('INSERT INTO setup_tokens (token_hash, created_at) VALUES (?, ?)').run(sha256(token), new Date().toISOString());
  return token;
}

export function printSetupBanner(token, { fromEnv = !!config.setupToken } = {}) {
  const lines = [
    'CronDNS first-run setup',
    '',
    'No admin account exists yet. Open the web UI at /setup',
    'and enter this deploy token:',
    '',
    fromEnv ? '(using SETUP_TOKEN from the environment)' : `    ${token}`,
    '',
    'The token is single-use and is burned when setup completes.',
  ];
  const width = Math.max(...lines.map((l) => l.length)) + 4;
  const bar = `+${'-'.repeat(width - 2)}+`;
  const out = [bar, ...lines.map((l) => `| ${l.padEnd(width - 4)} |`), bar].join('\n');
  // Written straight to stdout (not the leveled logger) so it is always visible.
  process.stdout.write(`\n${out}\n\n`);
}

/** On boot: if there is no admin, issue + print a deploy token. */
export function ensureSetupToken() {
  if (hasAdmin()) return null;
  const token = issueSetupToken();
  printSetupBanner(token);
  return token;
}

/** Timing-safe check against the stored (hashed) unused tokens. */
export function verifySetupToken(token) {
  if (typeof token !== 'string' || !token || token.length > 200) return false;
  const given = Buffer.from(sha256(token.trim()), 'hex');
  const rows = db.prepare('SELECT token_hash FROM setup_tokens WHERE used_at IS NULL').all();
  let ok = false;
  for (const r of rows) {
    const stored = Buffer.from(r.token_hash, 'hex');
    if (stored.length === given.length && crypto.timingSafeEqual(stored, given)) ok = true;
  }
  return ok;
}

export function burnSetupTokens() {
  db.prepare('UPDATE setup_tokens SET used_at = ? WHERE used_at IS NULL').run(new Date().toISOString());
}
