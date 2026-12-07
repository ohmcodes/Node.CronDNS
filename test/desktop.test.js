import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { findPort, waitForHealth, tailFile, rotateIfLarge } from '../electron/lib.js';

test('findPort returns the preferred port when free, another one when busy', async () => {
  const free = await findPort(0);
  assert.ok(free > 0);
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const busy = blocker.address().port;
  const got = await findPort(busy);
  assert.notEqual(got, busy);
  assert.ok(got > 0);
  await new Promise((r) => blocker.close(r));
});

test('waitForHealth waits for the server, and gives up when told the process died', async () => {
  const port = await findPort(0);
  let up = false;
  const srv = http.createServer((req, res) => { res.statusCode = up ? 200 : 503; res.end('x'); });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  setTimeout(() => { up = true; }, 400);
  assert.equal(await waitForHealth(`http://127.0.0.1:${port}/`, { timeoutMs: 5000, intervalMs: 50 }), true);

  up = false;
  assert.equal(await waitForHealth(`http://127.0.0.1:${port}/`, { timeoutMs: 5000, intervalMs: 50, isAlive: () => false }), false);
  assert.equal(await waitForHealth(`http://127.0.0.1:${port}/`, { timeoutMs: 300, intervalMs: 50 }), false);
  await new Promise((r) => srv.close(r));
});

test('tailFile and rotateIfLarge', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crondns-desktop-'));
  const f = path.join(dir, 'server.log');
  assert.equal(tailFile(f), '');
  fs.writeFileSync(f, 'a'.repeat(5000) + 'END');
  assert.equal(tailFile(f, 10), 'aaaaaaaEND');
  rotateIfLarge(f, 100);
  assert.ok(fs.existsSync(`${f}.1`) && !fs.existsSync(f), 'large log is moved aside');
});
