// Startup guard: make sure ENCRYPTION_KEY is the key the database was encrypted with.
//
// Why: every stored secret (TOTP secret, DDNS passwords, Namecheap API key) is
// AES-GCM encrypted with ENCRYPTION_KEY. If the key changes (a new .env, a lost
// secrets.json) nothing decrypts, 2FA always says "Invalid code" and the admin is
// locked out with no hint why. We store a small encrypted canary on first boot and
// refuse to start, with a clear message, when it no longer decrypts.
import { db, getSetting, setSetting } from './db.js';
import { encrypt, decrypt } from './crypto.js';

const CANARY_KEY = 'encryptionKeyCheck';
const CANARY_TEXT = 'crondns-key-check';

export class EncryptionKeyMismatchError extends Error {
  constructor() {
    super(
      'ENCRYPTION_KEY does not match the key this database was encrypted with. ' +
        'Stored secrets (2FA, DDNS passwords, Namecheap API key) cannot be read. ' +
        'Restore the original ENCRYPTION_KEY (check .env and DATA_DIR/secrets.json), ' +
        'or start over with `docker compose run --rm crondns npm run reset-admin` (local: `npm run reset-admin`) ' +
        'and then re-enter your DDNS passwords and Namecheap API key.',
    );
    this.name = 'EncryptionKeyMismatchError';
  }
}

function decrypts(payload) {
  try {
    decrypt(payload);
    return true;
  } catch {
    return false;
  }
}

/** Throws EncryptionKeyMismatchError when the configured key cannot read the data. */
export function verifyEncryptionKey() {
  const canary = getSetting(CANARY_KEY);
  if (canary) {
    if (!decrypts(canary)) throw new EncryptionKeyMismatchError();
    return;
  }
  // No canary yet (new install, or a database from before this check existed):
  // test an existing secret if there is one, then write the canary.
  const user = db.prepare('SELECT totp_secret_enc FROM users WHERE totp_secret_enc IS NOT NULL LIMIT 1').get();
  if (user && !decrypts(user.totp_secret_enc)) throw new EncryptionKeyMismatchError();
  setSetting(CANARY_KEY, encrypt(CANARY_TEXT));
}
