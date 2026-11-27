// express-session store backed by the SQLite sessions table.
import session from 'express-session';
import { db } from './db.js';

export class SqliteStore extends session.Store {
  constructor({ defaultTtlMs = 30 * 60 * 1000, pruneIntervalMs = 10 * 60 * 1000 } = {}) {
    super();
    this.defaultTtlMs = defaultTtlMs;
    this.stmts = {
      get: db.prepare('SELECT sess, expires FROM sessions WHERE sid = ?'),
      set: db.prepare(
        'INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires',
      ),
      destroy: db.prepare('DELETE FROM sessions WHERE sid = ?'),
      touch: db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?'),
      clear: db.prepare('DELETE FROM sessions'),
      length: db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires > ?'),
      prune: db.prepare('DELETE FROM sessions WHERE expires <= ?'),
    };
    this.pruneTimer = setInterval(() => this.prune(), pruneIntervalMs);
    this.pruneTimer.unref();
  }

  expiryOf(sess) {
    const exp = sess?.cookie?.expires;
    if (exp) return new Date(exp).getTime();
    return Date.now() + this.defaultTtlMs;
  }

  get(sid, cb) {
    try {
      const row = this.stmts.get.get(sid);
      if (!row) return cb(null, null);
      if (row.expires <= Date.now()) {
        this.stmts.destroy.run(sid);
        return cb(null, null);
      }
      cb(null, JSON.parse(row.sess));
    } catch (err) {
      cb(err);
    }
  }

  set(sid, sess, cb = () => {}) {
    try {
      this.stmts.set.run(sid, JSON.stringify(sess), this.expiryOf(sess));
      cb(null);
    } catch (err) {
      cb(err);
    }
  }

  destroy(sid, cb = () => {}) {
    try {
      this.stmts.destroy.run(sid);
      cb(null);
    } catch (err) {
      cb(err);
    }
  }

  touch(sid, sess, cb = () => {}) {
    try {
      this.stmts.touch.run(this.expiryOf(sess), sid);
      cb(null);
    } catch (err) {
      cb(err);
    }
  }

  clear(cb = () => {}) {
    try {
      this.stmts.clear.run();
      cb(null);
    } catch (err) {
      cb(err);
    }
  }

  length(cb) {
    try {
      cb(null, this.stmts.length.get(Date.now()).n);
    } catch (err) {
      cb(err);
    }
  }

  prune() {
    try {
      this.stmts.prune.run(Date.now());
    } catch {
      /* ignore */
    }
  }

  /** Promise helper used by the WebSocket authenticator. */
  getAsync(sid) {
    return new Promise((resolve) => this.get(sid, (err, s) => resolve(err ? null : s)));
  }

  close() {
    clearInterval(this.pruneTimer);
  }
}
