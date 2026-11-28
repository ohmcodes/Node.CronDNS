// System metrics for the dashboard (see `metrics` shape in docs/API.md).
//
// In Docker:
//   container -> cgroup v2 files under /sys/fs/cgroup (v1 fallback) + /proc/net/dev
//   host      -> the host's /proc and /sys bind-mounted at HOST_PROC / HOST_SYS
//                (read-only). Without those mounts we fall back to what the
//                container can see (os module / systeminformation).
// Outside Docker: container = null, host comes from systeminformation.
//
// CPU and network figures are rates, so each collector keeps the previous
// sample and reports the delta since the last call.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import si from 'systeminformation';
import { config } from '../libs/config.js';

const read = (p) => {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round1 = (n) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------- docker detection

export function detectDocker() {
  if (fs.existsSync('/.dockerenv')) return true;
  const cg = read('/proc/1/cgroup') || '';
  if (/docker|containerd|kubepods|libpod/.test(cg)) return true;
  const mi = read('/proc/self/mountinfo') || '';
  return /\/docker\/containers\//.test(mi);
}

export const inDocker = process.platform === 'linux' && detectDocker();

// ---------------------------------------------------------------- parsers (exported for tests)

/** Sum rx/tx bytes across non-loopback interfaces from /proc/net/dev text. */
export function parseNetDev(text) {
  let rx = 0;
  let tx = 0;
  for (const line of String(text || '').split('\n').slice(2)) {
    const [iface, rest] = line.split(':');
    if (!rest) continue;
    const name = iface.trim();
    if (name === 'lo') continue;
    const f = rest.trim().split(/\s+/);
    rx += num(f[0]);
    tx += num(f[8]);
  }
  return { rx, tx };
}

/** Aggregate "cpu" line of /proc/stat -> { idle, total } jiffies. */
export function parseProcStat(text) {
  const line = String(text || '').split('\n').find((l) => l.startsWith('cpu '));
  if (!line) return null;
  const f = line.trim().split(/\s+/).slice(1).map(num);
  const idle = f[3] + (f[4] || 0); // idle + iowait
  const total = f.slice(0, 8).reduce((a, b) => a + b, 0); // exclude guest (already in user)
  const cores = String(text).split('\n').filter((l) => /^cpu\d+ /.test(l)).length;
  return { idle, total, cores };
}

export function parseMeminfo(text) {
  const m = {};
  for (const line of String(text || '').split('\n')) {
    const match = /^(\w+):\s+(\d+)/.exec(line);
    if (match) m[match[1]] = num(match[2]) * 1024;
  }
  const total = m.MemTotal || 0;
  const avail = m.MemAvailable ?? m.MemFree ?? 0;
  return { memTotal: total, memUsed: Math.max(0, total - avail), swapTotal: m.SwapTotal || 0, swapUsed: Math.max(0, (m.SwapTotal || 0) - (m.SwapFree || 0)) };
}

// ---------------------------------------------------------------- rate helper

function rate(prevRef, key, value, nowMs) {
  const prev = prevRef[key];
  prevRef[key] = { value, at: nowMs };
  if (!prev || nowMs <= prev.at || value < prev.value) return 0;
  return (value - prev.value) / ((nowMs - prev.at) / 1000);
}

const prev = {};

// ---------------------------------------------------------------- container (cgroup)

const CG = '/sys/fs/cgroup';

function cgroupCpuLimitCores() {
  const max = read(path.join(CG, 'cpu.max'));
  if (max) {
    const [quota, period] = max.trim().split(/\s+/);
    if (quota !== 'max' && num(period) > 0) return num(quota) / num(period);
  }
  return os.availableParallelism();
}

function containerStats(nowMs) {
  // cgroup v2
  const cpuStat = read(path.join(CG, 'cpu.stat'));
  let usageUsec = null;
  let memUsed = null;
  let memLimit = null;
  let pids = null;
  if (cpuStat) {
    const m = /usage_usec\s+(\d+)/.exec(cpuStat);
    usageUsec = m ? num(m[1]) : null;
    memUsed = num(read(path.join(CG, 'memory.current')));
    const mm = (read(path.join(CG, 'memory.max')) || '').trim();
    memLimit = mm && mm !== 'max' ? num(mm) : os.totalmem();
    pids = num(read(path.join(CG, 'pids.current')));
  } else {
    // cgroup v1 fallback
    const ns = read(path.join(CG, 'cpuacct/cpuacct.usage'));
    usageUsec = ns ? num(ns) / 1000 : null;
    memUsed = num(read(path.join(CG, 'memory/memory.usage_in_bytes')));
    const lim = num(read(path.join(CG, 'memory/memory.limit_in_bytes')));
    memLimit = lim > 0 && lim < 2 ** 60 ? lim : os.totalmem();
    pids = num(read(path.join(CG, 'pids/pids.current')));
  }
  // Percent of the CPU the container is allowed to use (quota or all cores).
  const usedCoresPerSec = usageUsec === null ? 0 : rate(prev, 'cgCpu', usageUsec, nowMs) / 1e6;
  const cpuPct = round1(Math.min(100, (usedCoresPerSec / cgroupCpuLimitCores()) * 100));
  const net = parseNetDev(read('/proc/net/dev'));
  return {
    cpuPct,
    memUsed,
    memLimit,
    netRxSec: Math.round(rate(prev, 'cgRx', net.rx, nowMs)),
    netTxSec: Math.round(rate(prev, 'cgTx', net.tx, nowMs)),
    pids,
  };
}

// ---------------------------------------------------------------- host

// Pseudo / virtual filesystems that are never a "disk".
const PSEUDO_FS = /^(tmpfs|devtmpfs|overlay|squashfs|shm|efivarfs|sysfs|proc|cgroup2?|devpts|mqueue|nsfs|tracefs|debugfs|securityfs|pstore|bpf|fusectl|configfs|autofs|binfmt_misc|hugetlbfs)$/i;
// Docker bind-mounts single files (/etc/hosts, /etc/hostname, /etc/resolv.conf)
// and we mount the host's /proc and /sys under /host: none of those are disks.
const NOT_A_DISK_MOUNT = /^\/(etc|proc|sys|dev|run|host)(\/|$)/;

/**
 * Real disks only, one entry per filesystem. Several mounts of the same device
 * (e.g. /data plus Docker's /etc/hosts bind mounts) collapse into one, keeping
 * the shortest mount path.
 */
export function realDisks(list) {
  const byDevice = new Map();
  for (const d of list || []) {
    if (!(d.size > 0) || PSEUDO_FS.test(d.type || '') || NOT_A_DISK_MOUNT.test(d.mount || '')) continue;
    const key = d.fs || `${d.size}:${d.used}`;
    const prev = byDevice.get(key);
    if (!prev || d.mount.length < prev.mount.length) byDevice.set(key, d);
  }
  return [...byDevice.values()].map((d) => ({ mount: d.mount, used: d.used, size: d.size }));
}

// Disks and OS info change slowly; cache to keep the 2s tick cheap.
let diskCache = { at: 0, value: [] };
async function disks() {
  if (Date.now() - diskCache.at < 30000) return diskCache.value;
  try {
    const list = await si.fsSize();
    const value = realDisks(list);
    // In a container every fs may be overlay; show the root at least.
    if (!value.length) {
      const root = list.find((d) => d.mount === '/');
      if (root) value.push({ mount: '/', used: root.used, size: root.size });
    }
    diskCache = { at: Date.now(), value };
  } catch {
    diskCache = { at: Date.now(), value: diskCache.value };
  }
  return diskCache.value;
}

let osName = null;
async function osLabel() {
  if (osName) return osName;
  const release = read(path.join(config.hostProc, 'sys/kernel/osrelease'));
  if (inDocker && release) {
    osName = `Linux ${release.trim()}`;
  } else {
    try {
      const o = await si.osInfo();
      osName = `${o.distro || o.platform} ${o.release || ''}`.trim();
    } catch {
      osName = `${os.type()} ${os.release()}`;
    }
  }
  return osName;
}

function hostFromProc(nowMs) {
  const hp = config.hostProc;
  const stat = parseProcStat(read(path.join(hp, 'stat')));
  if (!stat) return null;
  const prevCpu = prev.hostCpu;
  prev.hostCpu = stat;
  let cpuPct = 0;
  if (prevCpu && stat.total > prevCpu.total) {
    cpuPct = round1((1 - (stat.idle - prevCpu.idle) / (stat.total - prevCpu.total)) * 100);
  }
  const mem = parseMeminfo(read(path.join(hp, 'meminfo')));
  const load = (read(path.join(hp, 'loadavg')) || '0 0 0').trim().split(/\s+/).slice(0, 3).map(num);
  const uptimeSec = Math.round(num((read(path.join(hp, 'uptime')) || '0').split(/\s+/)[0]));
  // <HOST_PROC>/net/dev resolves via /proc/self -> this container's netns;
  // PID 1's view (host init) gives the host's interfaces. Fall back if unreadable.
  const net = parseNetDev(read(path.join(hp, '1/net/dev')) ?? read(path.join(hp, 'net/dev')));
  return {
    cpuPct,
    cores: stat.cores || os.availableParallelism(),
    load,
    ...mem,
    netRxSec: Math.round(rate(prev, 'hostRx', net.rx, nowMs)),
    netTxSec: Math.round(rate(prev, 'hostTx', net.tx, nowMs)),
    uptimeSec,
  };
}

async function hostFromSi(nowMs) {
  const [load, mem, nets] = await Promise.all([
    si.currentLoad().catch(() => null),
    si.mem().catch(() => null),
    si.networkStats('*').catch(() => []),
  ]);
  let rx = 0;
  let tx = 0;
  for (const n of nets || []) {
    if (/^lo/i.test(n.iface || '') || /loopback/i.test(n.iface || '')) continue;
    rx += num(n.rx_bytes);
    tx += num(n.tx_bytes);
  }
  return {
    cpuPct: round1(load?.currentLoad ?? 0),
    cores: os.availableParallelism(),
    load: os.loadavg().map(round1),
    memUsed: mem ? mem.total - mem.available : os.totalmem() - os.freemem(),
    memTotal: mem?.total ?? os.totalmem(),
    swapUsed: mem?.swapused ?? 0,
    swapTotal: mem?.swaptotal ?? 0,
    netRxSec: Math.round(rate(prev, 'hostRx', rx, nowMs)),
    netTxSec: Math.round(rate(prev, 'hostTx', tx, nowMs)),
    uptimeSec: Math.round(os.uptime()),
  };
}

export async function collectMetrics() {
  const nowMs = Date.now();
  const base = (inDocker && hostFromProc(nowMs)) || (await hostFromSi(nowMs));
  const host = {
    ...base,
    disks: await disks(),
    hostname: os.hostname(),
    os: await osLabel(),
  };
  return {
    at: new Date(nowMs).toISOString(),
    inDocker,
    container: inDocker ? containerStats(nowMs) : null,
    host,
  };
}
