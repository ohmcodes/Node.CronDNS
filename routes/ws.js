// WebSocket endpoint /ws on the same HTTP server.
// Auth: the express-session cookie is unsigned with SESSION_SECRET and the
// session is loaded from the SQLite store. Unauthenticated sockets are
// accepted and immediately closed with 4401 so the browser sees the code.
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { config } from '../libs/config.js';
import { bus } from '../libs/events.js';
import { logger } from '../libs/logger.js';
import { getIpState } from '../functions/ip.js';
import { listJobs } from '../functions/jobs.js';
import { collectMetrics } from '../functions/metrics.js';
import { getMeta } from './meta.js';

const COOKIE_NAME = 'crondns.sid';

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!(k in out)) {
      try {
        out[k] = decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        out[k] = part.slice(i + 1).trim();
      }
    }
  }
  return out;
}

/** Same algorithm as the cookie-signature package used by express-session. */
export function unsignCookie(value, secret) {
  if (typeof value !== 'string' || !value.startsWith('s:')) return null;
  const signed = value.slice(2);
  const dot = signed.lastIndexOf('.');
  if (dot < 1) return null;
  const sid = signed.slice(0, dot);
  const expected = `${sid}.${crypto.createHmac('sha256', secret).update(sid).digest('base64').replace(/=+$/, '')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signed);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? sid : null;
}

// Reject cross-site WebSocket hijacking: when an Origin header is present its
// host must match the Host header. Behind a reverse proxy that rewrites Host
// (TRUST_PROXY set), X-Forwarded-Host counts too, and ALLOWED_ORIGINS can list
// extra origins (e.g. https://dns.example.com). Default ports are ignored, so
// "example.com" and "example.com:443" match.
const stripDefaultPort = (h) => String(h || '').trim().toLowerCase().replace(/:(80|443)$/, '');
export function originOk(req, { trustProxy = config.trustProxy, allowedOrigins = config.allowedOrigins } = {}) {
  const origin = req.headers.origin;
  if (!origin) return true;
  let host;
  try {
    host = stripDefaultPort(new URL(origin).host);
  } catch {
    return false;
  }
  if (allowedOrigins.includes(origin.toLowerCase().replace(/\/$/, ''))) return true;
  const candidates = [req.headers.host];
  if (trustProxy) candidates.push(...String(req.headers['x-forwarded-host'] || '').split(','));
  return candidates.some((h) => h && stripDefaultPort(h) === host);
}

let lastOriginWarn = 0;

function send(ws, type, data) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, data }));
}

export function attachWebSocket(server, store) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

  async function sessionFor(req) {
    const sid = unsignCookie(parseCookies(req.headers.cookie)[COOKIE_NAME], config.sessionSecret);
    if (!sid) return null;
    const sess = await store.getAsync(sid);
    return sess?.userId ? { sid, sess } : null;
  }

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url, 'http://x').pathname;
    } catch {
      /* ignore */
    }
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }
    if (!originOk(req)) {
      // Rate-limited so a reconnecting browser doesn't flood the log.
      if (Date.now() - lastOriginWarn > 60000) {
        lastOriginWarn = Date.now();
        logger.warn(
          `WebSocket refused: Origin ${req.headers.origin} does not match Host ${req.headers.host}. ` +
            'Behind a reverse proxy set TRUST_PROXY=1 (and forward X-Forwarded-Host), or add the origin to ALLOWED_ORIGINS. ' +
            'The dashboard falls back to polling meanwhile.',
        );
      }
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    sessionFor(req)
      .catch(() => null)
      .then((auth) => {
        wss.handleUpgrade(req, socket, head, (ws) => {
          if (!auth) {
            ws.close(4401, 'Unauthorized');
            return;
          }
          ws.sid = auth.sid;
          ws.isAlive = true;
          wss.emit('connection', ws, req);
        });
      });
  });

  wss.on('connection', (ws) => {
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('message', () => {
      /* client messages are not used; ignore */
    });
    send(ws, 'hello', { ip: getIpState(), meta: getMeta() });
    try {
      send(ws, 'jobs', listJobs());
    } catch (err) {
      logger.error('ws jobs send failed', err.message);
    }
    if (lastMetrics) send(ws, 'metrics', lastMetrics);
    ensureMetricsLoop();
  });

  const broadcast = (type, data) => {
    if (!wss.clients.size) return;
    const msg = JSON.stringify({ type, data });
    for (const ws of wss.clients) if (ws.readyState === ws.OPEN) ws.send(msg);
  };

  // --- bus -> clients
  bus.on('event', (e) => broadcast('event', e));
  bus.on('ip', (s) => broadcast('ip', s));
  let jobsTimer = null;
  bus.on('jobs.changed', () => {
    // Debounce bursts (e.g. health sweep + run) into one message.
    if (jobsTimer) return;
    jobsTimer = setTimeout(() => {
      jobsTimer = null;
      try {
        broadcast('jobs', listJobs());
      } catch (err) {
        logger.error('ws jobs broadcast failed', err.message);
      }
    }, 250);
  });
  bus.on('session.destroyed', (sid) => {
    for (const ws of wss.clients) if (ws.sid === sid) ws.close(4401, 'Logged out');
  });

  // --- metrics: only collected while someone is watching
  let lastMetrics = null;
  let metricsTimer = null;
  let collecting = false;
  function ensureMetricsLoop() {
    if (metricsTimer) return;
    const tick = async () => {
      if (!wss.clients.size) {
        clearInterval(metricsTimer);
        metricsTimer = null;
        return;
      }
      if (collecting) return;
      collecting = true;
      try {
        lastMetrics = await collectMetrics();
        broadcast('metrics', lastMetrics);
      } catch (err) {
        logger.debug('metrics failed', err.message);
      } finally {
        collecting = false;
      }
    };
    metricsTimer = setInterval(tick, config.metricsIntervalMs);
    tick();
  }

  // --- heartbeat + session revalidation (idle expiry, logout elsewhere)
  const heartbeat = setInterval(async () => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
      const sess = await store.getAsync(ws.sid);
      if (!sess?.userId) ws.close(4401, 'Session expired');
    }
  }, 30000);
  heartbeat.unref();

  return {
    wss,
    close() {
      clearInterval(heartbeat);
      if (metricsTimer) clearInterval(metricsTimer);
      for (const ws of wss.clients) ws.close(1001, 'Server shutting down');
      wss.close();
    },
  };
}
