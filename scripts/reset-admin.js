// Reset the admin account (lost password / lost authenticator).
// Deletes the user, recovery codes, sessions and setup tokens, then issues a
// new deploy token so /setup can be completed again. Jobs, settings, events
// and backups are kept.
//
//   npm run reset-admin                       (local)
//   docker compose exec crondns npm run reset-admin
//   docker compose run --rm crondns npm run reset-admin   (when the container won't start)
import { db, transaction } from '../libs/db.js';
import { logEvent } from '../libs/events.js';
import { issueSetupToken, printSetupBanner } from '../functions/setup.js';

const counts = transaction(() => ({
  users: db.prepare('DELETE FROM users').run().changes,
  recoveryCodes: db.prepare('DELETE FROM recovery_codes').run().changes,
  sessions: db.prepare('DELETE FROM sessions').run().changes,
  setupTokens: db.prepare('DELETE FROM setup_tokens').run().changes,
  // Forget the encryption-key canary so a NEW ENCRYPTION_KEY is accepted on the next start
  // (libs/keyCheck.js). Secrets saved under an old key must be re-entered.
  keyCheck: db.prepare("DELETE FROM settings WHERE key = 'encryptionKeyCheck'").run().changes,
}));

console.log(
  `Removed ${counts.users} user(s), ${counts.recoveryCodes} recovery code(s), ${counts.sessions} session(s), ${counts.setupTokens} setup token(s).`,
);

logEvent({ type: 'setup', level: 'warn', message: 'Admin account reset from the command line', data: counts });

const token = issueSetupToken();
printSetupBanner(token);
console.log('Open /setup in the browser to create the admin again. Restarting the server issues a fresh token.');
db.close();
