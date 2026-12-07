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
import { getMeta, storage } from '../routes/meta.js';
import { dbExisted, hasAdmin } from '../libs/db.js';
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

// Say plainly whether this start reuses existing data. "New, empty database"
// after a redeploy means the data folder was not persisted.
if (dbExisted && hasAdmin()) {
  logger.info(`Using existing database in ${config.dataDir}; admin account and 2FA are already set up (no setup needed).`);
} else if (dbExisted) {
  logger.info(`Using existing database in ${config.dataDir}; setup has not been completed yet.`);
} else {
  logger.warn(
    `New, empty database created in ${config.dataDir}. If CronDNS was already set up before, the data folder was not ` +
      'persisted: check the /data mount (HOST_DATA_DIR) before running setup again.',
  );
}
if (storage.warning) {
  logger.warn(storage.warning);
  logEvent({ type: 'system', level: 'warn', message: `Data is not persistent: ${storage.warning}` });
}

ensureSetupToken();
startEventPruning();
startIpMonitor();
startScheduler();
startHealthMonitor();

const onListening = () => {
  logger.info(`CronDNS listening on ${config.bindHost || ''}:${config.port} (data: ${config.dataDir}, env: ${config.nodeEnv})`);
  logEvent({ type: 'system', message: 'CronDNS started', data: { version: getMeta().version, node: process.version } });
};
if (config.bindHost) server.listen(config.port, config.bindHost, onListening);
else server.listen(config.port, onListening);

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
