// HTML pages (from screens/) with auth-aware redirects, plus static assets.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { Router } from 'express';
import { hasAdmin } from '../libs/db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCREENS = path.join(ROOT, 'screens');

const router = Router();

function sendScreen(res, file, next) {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(SCREENS, file), (err) => {
    if (err && !res.headersSent) next(err.status === 404 || err.code === 'ENOENT' ? undefined : err);
  });
}

// Static assets. Missing files fall through to the 404 handler.
// maxAge 0: the browser revalidates every file with its ETag (cheap 304s), so an
// upgraded CronDNS never runs a stale mix of old and new ES modules.
const staticOpts = { index: false, fallthrough: true, maxAge: 0 };
router.use('/public', express.static(path.join(ROOT, 'public'), staticOpts));
router.use('/assets', express.static(path.join(ROOT, 'assets'), staticOpts));
router.get('/vendor/chart.umd.js', (req, res, next) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(ROOT, 'node_modules/chart.js/dist/chart.umd.js'), (err) => err && next());
});

router.get('/setup', (req, res, next) => {
  if (hasAdmin()) return res.redirect(302, '/login');
  sendScreen(res, 'setup.html', next);
});

router.get('/login', (req, res, next) => {
  if (!hasAdmin()) return res.redirect(302, '/setup');
  if (req.session?.userId) return res.redirect(302, '/');
  sendScreen(res, 'login.html', next);
});

function page(file) {
  return (req, res, next) => {
    if (!hasAdmin()) return res.redirect(302, '/setup');
    if (!req.session?.userId) return res.redirect(302, '/login');
    sendScreen(res, file, next);
  };
}

router.get('/', page('dashboard.html'));
router.get('/activity', page('activity.html'));

export default router;
