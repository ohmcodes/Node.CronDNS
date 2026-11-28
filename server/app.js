// Express application wiring: security headers, session, CSRF, routers.
import express from 'express';
import helmet from 'helmet';
import session from 'express-session';
import { config } from '../libs/config.js';
import { SqliteStore } from '../libs/sessionStore.js';
import { requireAuth, csrfProtect, ensureCsrfToken, notFoundApi, errorHandler } from '../libs/middleware.js';
import setupRoutes from '../routes/setup.js';
import authRoutes from '../routes/auth.js';
import jobRoutes from '../routes/jobs.js';
import dnsRoutes from '../routes/dns.js';
import settingsRoutes from '../routes/settings.js';
import eventRoutes from '../routes/events.js';
import metaRoutes from '../routes/meta.js';
import pageRoutes from '../routes/pages.js';
import prefsRoutes from '../routes/prefs.js';

export function createApp() {
  const app = express();
  const idleMs = config.sessionIdleMinutes * 60 * 1000;
  const store = new SqliteStore({ defaultTtlMs: idleMs });

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      // Plain-HTTP LAN installs are supported, so only send HSTS when the
      // operator has declared HTTPS via COOKIE_SECURE=true.
      strictTransportSecurity: config.cookieSecure ? { maxAge: 15552000 } : false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  // Liveness probe for Docker HEALTHCHECK (no session, no DB writes).
  app.get('/healthz', (req, res) => res.json({ ok: true }));

  app.use(
    session({
      name: 'crondns.sid',
      secret: config.sessionSecret,
      store,
      resave: false,
      saveUninitialized: false,
      rolling: true, // every request pushes the idle expiry forward
      unset: 'destroy',
      cookie: {
        httpOnly: true,
        sameSite: 'strict',
        secure: config.cookieSecure,
        maxAge: idleMs,
        path: '/',
      },
    }),
  );

  // ---- API
  const api = express.Router();
  api.use(express.json({ limit: '64kb' }));
  api.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  api.get('/csrf', (req, res) => res.json({ token: ensureCsrfToken(req) }));
  api.use(csrfProtect);

  api.use('/setup', setupRoutes);
  api.use('/auth', authRoutes);

  api.use(requireAuth);
  api.use('/', metaRoutes);
  api.use('/', jobRoutes);
  api.use('/dns', dnsRoutes);
  api.use('/settings', settingsRoutes);
  api.use('/events', eventRoutes);
  api.use('/prefs', prefsRoutes);
  api.use(notFoundApi);

  app.use('/api', api);

  // ---- pages + static
  app.use(pageRoutes);

  app.use((req, res) => {
    if (req.accepts('html')) return res.status(404).type('text/plain').send('Not found');
    res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
  });
  app.use(errorHandler);

  return { app, store };
}
