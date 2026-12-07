// Helpers for the Electron main process that don't need Electron itself, so they
// can be unit-tested with plain node:test (test/desktop.test.js).
import net from 'node:net';
import fs from 'node:fs';

/** The preferred port if it is free on 127.0.0.1, otherwise any free port. */
export function findPort(preferred = 0) {
  const tryPort = (port) =>
    new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.once('error', reject);
      srv.listen(port, '127.0.0.1', () => {
        const { port: got } = srv.address();
        srv.close(() => resolve(got));
      });
    });
  return tryPort(preferred).catch(() => tryPort(0));
}

/**
 * Resolve true once GET url answers 2xx, false after timeoutMs. `isAlive()` lets the
 * caller stop early (e.g. the server process already exited).
 */
export async function waitForHealth(url, { timeoutMs = 30000, intervalMs = 250, isAlive = () => true, fetchImpl = fetch } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isAlive()) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

/** Last `maxBytes` of a text file ('' when missing). Used to show why the server failed. */
export function tailFile(file, maxBytes = 2000) {
  try {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');
    try {
      const len = Math.min(size, maxBytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

/** Keep a log file from growing forever: start over once it passes maxBytes. */
export function rotateIfLarge(file, maxBytes = 2 * 1024 * 1024) {
  try {
    if (fs.statSync(file).size > maxBytes) fs.renameSync(file, `${file}.1`);
  } catch {
    /* no file yet */
  }
}
