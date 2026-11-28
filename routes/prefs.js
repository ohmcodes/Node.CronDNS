// Per-user UI preferences (theme, page sizes, visible columns, sorting, ...).
// Stored on the user row so they survive a redeploy, a refresh and a new browser.
// The browser keeps a localStorage copy only as a fast first paint.
import { Router } from 'express';
import { db } from '../libs/db.js';
import { badRequest } from '../libs/errors.js';

const router = Router();
const MAX_BYTES = 16 * 1024;

function read(userId) {
  const row = db.prepare('SELECT prefs_json FROM users WHERE id = ?').get(userId);
  try {
    const v = row?.prefs_json ? JSON.parse(row.prefs_json) : {};
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

router.get('/', (req, res) => {
  res.json(read(req.session.userId));
});

// Shallow merge: { key: value } sets keys, { key: null } removes them.
router.put('/', (req, res) => {
  const patch = req.body;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw badRequest('Send an object of preferences');
  const next = read(req.session.userId);
  for (const [k, v] of Object.entries(patch)) {
    if (!/^[a-zA-Z0-9._-]{1,64}$/.test(k)) throw badRequest(`Invalid preference key "${k}"`);
    if (v === null) delete next[k];
    else next[k] = v;
  }
  const json = JSON.stringify(next);
  if (Buffer.byteLength(json) > MAX_BYTES) throw badRequest('Preferences are too large');
  db.prepare('UPDATE users SET prefs_json = ? WHERE id = ?').run(json, req.session.userId);
  res.json(next);
});

export default router;
