// Central configuration. Reads environment variables (optionally from a .env
// file via dotenv) once, normalises types and fills in defaults.
//
// SESSION_SECRET and ENCRYPTION_KEY are required for a stable install. When
// they are missing we generate them and persist them to DATA_DIR/secrets.json
// so that sessions and encrypted secrets survive restarts. That file must be
// protected like a password (it is chmod 600 where the OS supports it).
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseRetention } from './retention.js';

const env = process.env;

function bool(v, def = false) {
  if (v === undefined || v === '') return def;
  return /^(1|true|yes|on)$/i.test(String(v).trim());
}

function int(v, def, min = -Infinity, max = Infinity) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

// Express "trust proxy" accepts booleans, hop counts or address lists. A bare
// "true" is mapped to 1 hop: trusting every hop lets clients spoof X-Forwarded-For
// and bypass the rate limiter.
function trustProxy(v) {
  if (v === undefined || v === '' || /^(0|false|no|off)$/i.test(v)) return false;
  if (/^(true|yes|on)$/i.test(v)) return 1;
  if (/^\d+$/.test(v)) return Number(v);
  return v; // e.g. "loopback", "10.0.0.0/8"
}

const dataDir = path.resolve(env.DATA_DIR || './crondns-data');

// Fail early with a fix the user can copy, instead of an EACCES stack trace from
// whichever module happens to write first (secrets.json, the SQLite DB, backups).
// Typical cause: Docker created the ./crondns-data bind mount as root, but the container
// runs as the unprivileged "node" user (uid 1000).
function ensureWritableDataDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
  } catch (err) {
    if (err.code !== 'EACCES' && err.code !== 'EPERM' && err.code !== 'EROFS') throw err;
    const uid = typeof process.getuid === 'function' ? process.getuid() : '?';
    console.error(
      [
        '',
        `CronDNS cannot write to its data folder ${dir} (${err.code}).`,
        `It runs as uid ${uid}, which must own that folder.`,
        'With Docker, fix it on the host, in the folder that holds docker-compose.yaml:',
        '    docker compose down',
        '    mkdir -p crondns-data && sudo chown -R 1000:1000 crondns-data',
        '(or the folder you set as HOST_DATA_DIR in .env)',
        '    docker compose up -d',
        '',
      ].join('\n'),
    );
    process.exit(1);
  }
}
ensureWritableDataDir(dataDir);

// Load or create persisted secrets for the ones not supplied via env.
function resolveSecrets() {
  const file = path.join(dataDir, 'secrets.json');
  let stored = {};
  try {
    stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    stored = {};
  }
  let sessionSecret = env.SESSION_SECRET || stored.sessionSecret;
  let encryptionKey = env.ENCRYPTION_KEY || stored.encryptionKey;
  const generated = [];
  if (!sessionSecret) {
    sessionSecret = crypto.randomBytes(48).toString('hex');
    generated.push('SESSION_SECRET');
  }
  if (!encryptionKey) {
    encryptionKey = crypto.randomBytes(32).toString('hex');
    generated.push('ENCRYPTION_KEY');
  }
  if (!/^[0-9a-fA-F]{64}$/.test(encryptionKey)) {
    throw new Error('ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes).');
  }
  if (generated.length) {
    const next = { ...stored };
    if (!env.SESSION_SECRET) next.sessionSecret = sessionSecret;
    if (!env.ENCRYPTION_KEY) next.encryptionKey = encryptionKey;
    fs.writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 });
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* not supported on every filesystem (e.g. Windows) */
    }
  }
  return { sessionSecret, encryptionKey: encryptionKey.toLowerCase(), generated, secretsFile: file };
}

const secrets = resolveSecrets();

export const config = Object.freeze({
  port: int(env.PORT, 3015, 1, 65535),
  // Interface to listen on. Empty = all interfaces (Docker). The desktop app sets 127.0.0.1.
  bindHost: env.BIND_HOST || '',
  // True when started by the Electron desktop app (see electron/main.js).
  desktop: bool(env.CRONDNS_DESKTOP, false),
  nodeEnv: env.NODE_ENV || 'production',
  isDev: (env.NODE_ENV || '') === 'development',
  dataDir,
  sessionSecret: secrets.sessionSecret,
  encryptionKey: secrets.encryptionKey,
  generatedSecrets: secrets.generated,
  secretsFile: secrets.secretsFile,
  cookieSecure: bool(env.COOKIE_SECURE, false),
  trustProxy: trustProxy(env.TRUST_PROXY),
  setupToken: env.SETUP_TOKEN || '',
  ipPollSeconds: int(env.IP_POLL_SECONDS, 60, 10),
  healthCheckSeconds: int(env.HEALTH_CHECK_SECONDS, 60, 10),
  metricsIntervalMs: int(env.METRICS_INTERVAL_MS, 2000, 500),
  allowShell: bool(env.ALLOW_SHELL_COMMANDS, false),
  shellTimeoutMs: int(env.SHELL_TIMEOUT_MS, 30000, 1000),
  namecheapSandbox: bool(env.NAMECHEAP_SANDBOX, false),
  namecheapDdnsUrl: env.NAMECHEAP_DDNS_URL || 'https://dynamicdns.park-your-domain.com/update',
  // LOG_RETENTION (e.g. 30d, 6m, 1y, 0 = forever) wins; LOG_RETENTION_DAYS is the old name.
  logRetention: Object.freeze(parseRetention(env.LOG_RETENTION, env.LOG_RETENTION_DAYS)),
  logMaxEvents: int(env.LOG_MAX_EVENTS, 0, 0),
  sessionIdleMinutes: int(env.SESSION_IDLE_MINUTES, 30, 1),
  logLevel: (env.LOG_LEVEL || 'info').toLowerCase(),
  // Extra origins allowed to open the WebSocket (comma-separated, e.g. https://dns.example.com).
  allowedOrigins: Object.freeze(
    String(env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((o) => o.trim().toLowerCase().replace(/\/$/, ''))
      .filter(Boolean),
  ),
  hostProc: env.HOST_PROC || '/host/proc',
  hostSys: env.HOST_SYS || '/host/sys',
});

export default config;
