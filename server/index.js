// CronDNS bootstrap: wire modules together and start listening.
// Business logic lives in functions/, HTTP in routes/, shared code in libs/.
import http from 'node:http';
import { config } from '../libs/config.js';
import { logger } from '../libs/logger.js';
import { db } from '../libs/db.js';
import { logEvent, startEventPruning, stopEventPruning } from '../libs/events.js';
import { ensureSetupToken } from '../functions/setup.js';
import { startIpMonitor, stopIpMonitor } from '../functions/ip.js';
import { startScheduler, stopScheduler } from '../functions/scheduler.js';
import { startHealthMonitor, stopHealthMonitor } from '../functions/health.js';
import { createApp } from './app.js';
import { attachWebSocket } from '../routes/ws.js';
import { getMeta } from '../routes/meta.js';
import { verifyEncryptionKey } from '../libs/keyCheck.js';

if (config.generatedSecrets.length) {
  logger.warn(
    `${config.generatedSecrets.join(' and ')} not set; generated and saved to ${config.secretsFile}. ` +
      'Back up this file: losing ENCRYPTION_KEY makes stored secrets unreadable.',
  );
}

try {
  verifyEncryptionKey();
} catch (err) {
  logger.error(err.message);
  process.exit(1);
}

const { app, store } = createApp();
const server = http.createServer(app);
const ws = attachWebSocket(server, store);

ensureSetupToken();
startEventPruning();
startIpMonitor();
startScheduler();
startHealthMonitor();

server.listen(config.port, () => {
  logger.info(`CronDNS listening on :${config.port} (data: ${config.dataDir}, env: ${config.nodeEnv})`);
  logEvent({ type: 'system', message: 'CronDNS started', data: { version: getMeta().version, node: process.version } });
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down`);
  logEvent({ type: 'system', message: `CronDNS stopping (${signal})` });
  stopScheduler();
  stopHealthMonitor();
  stopIpMonitor();
  stopEventPruning();
  ws.close();
  store.close();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  server.closeAllConnections?.();
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => {
  logger.error('Unhandled rejection', err);
  logEvent({ type: 'error', level: 'error', message: `Unhandled rejection: ${err?.message || err}` });
});
