// Test helper: point DATA_DIR at a fresh temp dir BEFORE any app module loads.
// Import this first in every test file that touches config/db.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crondns-test-'));
process.env.DATA_DIR = dir;
process.env.LOG_LEVEL = 'silent';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.SESSION_SECRET = 'test-session-secret';

export const tempDataDir = dir;
