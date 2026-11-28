// SQLite storage using the built-in node:sqlite module (no native npm deps).
// Schema changes are applied as ordered migrations tracked by PRAGMA user_version.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

// Each entry upgrades the schema from version i to i+1. Never edit a shipped
// migration; append a new one instead.
const MIGRATIONS = [
  `
  CREATE TABLE users (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash   TEXT NOT NULL,
    totp_secret_enc TEXT NOT NULL,
    last_totp_step  INTEGER NOT NULL DEFAULT 0,
    failed_count    INTEGER NOT NULL DEFAULT 0,
    locked_until    INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL,
    last_login_at   TEXT
  );
  CREATE TABLE recovery_codes (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_at   TEXT
  );
  CREATE INDEX idx_recovery_user ON recovery_codes(user_id);
  CREATE TABLE sessions (
    sid     TEXT PRIMARY KEY,
    sess    TEXT NOT NULL,
    expires INTEGER NOT NULL
  );
  CREATE INDEX idx_sessions_expires ON sessions(expires);
  CREATE TABLE setup_tokens (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    used_at    TEXT
  );
  CREATE TABLE jobs (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    domain           TEXT NOT NULL,
    subdomain        TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    mode             TEXT NOT NULL DEFAULT 'structured',
    password_enc     TEXT,
    raw_command_enc  TEXT,
    schedule         TEXT NOT NULL,
    enabled          INTEGER NOT NULL DEFAULT 1,
    last_run_at      TEXT,
    last_status      TEXT,
    last_message     TEXT,
    last_ip          TEXT,
    last_trigger     TEXT,
    health_json      TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );
  CREATE TABLE events (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    at      TEXT NOT NULL,
    type    TEXT NOT NULL,
    level   TEXT NOT NULL,
    job_id  INTEGER,
    message TEXT NOT NULL,
    data    TEXT
  );
  CREATE INDEX idx_events_at ON events(at);
  CREATE INDEX idx_events_type ON events(type);
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE ip_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ip TEXT NOT NULL,
    at TEXT NOT NULL
  );
  `,
  // v2: last "create at Namecheap" outcome per job ({ status, message, at }), so a
  // failed or unfinished setHosts stays visible and can be retried from the table.
  `
  ALTER TABLE jobs ADD COLUMN dns_json TEXT;
  `,
  // v3: manual row order (drag & drop in the jobs table) and per-user UI
  // preferences (theme, page sizes, columns, sorting), so they survive a
  // redeploy and a different browser.
  `
  ALTER TABLE jobs ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
  UPDATE jobs SET sort_order = id;
  ALTER TABLE users ADD COLUMN prefs_json TEXT;
  `,
];

function migrate(db) {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export function openDb(file = path.join(config.dataDir, 'crondns.db')) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

const DB_FILE = path.join(config.dataDir, 'crondns.db');
/** Whether the database file was already there when this process started. */
export const dbExisted = fs.existsSync(DB_FILE);
export const db = openDb(DB_FILE);

/** Run fn inside a transaction; rolls back on throw. fn must be synchronous. */
export function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return fallback;
  }
}

export function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, JSON.stringify(value));
}

export function hasAdmin() {
  return !!db.prepare('SELECT 1 FROM users LIMIT 1').get();
}

export default db;
