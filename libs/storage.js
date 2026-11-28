// Is the data folder going to survive a redeploy?
//
// CronDNS keeps everything (admin account, 2FA secret, jobs, keys, backups) in
// DATA_DIR. If that folder is not a real mount from the host, or is a folder a
// deploy tool recreates on every deploy, a redeploy starts from an empty
// database and the setup screen (deploy token, account, 2FA) appears again.
// We can't see the host side from inside the container, but we can tell:
//   - whether DATA_DIR is a mount point at all (Linux /proc/self/mountinfo);
//   - whether the database already existed when this process started.
import fs from 'node:fs';
import path from 'node:path';

/** Mount points from /proc/self/mountinfo (field 5), with octal escapes decoded. */
function mountPoints() {
  try {
    return fs
      .readFileSync('/proc/self/mountinfo', 'utf8')
      .split('\n')
      .map((l) => l.split(' ')[4])
      .filter(Boolean)
      .map((p) => p.replace(/\\(\d{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8))));
  } catch {
    return null; // not Linux / not available
  }
}

/**
 * @param {object} o
 * @param {string} o.dataDir
 * @param {boolean} o.inDocker
 * @param {boolean} o.dbExisted  database file existed before this start
 * @returns {{ dataDir, mounted: boolean|null, persistent: boolean|null, dbExisted, warning: string|null }}
 */
export function storageStatus({ dataDir, inDocker, dbExisted }) {
  const mounts = mountPoints();
  const dir = path.resolve(dataDir);
  const mounted = mounts ? mounts.includes(dir) : null;
  let persistent = null;
  let warning = null;
  if (inDocker && mounted === false) {
    persistent = false;
    warning =
      `${dir} is not mounted from the host, so all data (admin account, 2FA, jobs, keys) is lost when the container is recreated. ` +
      'Mount a host folder at /data, for example HOST_DATA_DIR=/opt/crondns-data in .env.';
  } else if (inDocker && mounted) {
    persistent = true;
  }
  return { dataDir: dir, mounted, persistent, dbExisted: !!dbExisted, warning };
}
