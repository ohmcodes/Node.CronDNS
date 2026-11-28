import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realDisks } from '../functions/metrics.js';

test('realDisks drops Docker file mounts, pseudo filesystems and duplicates', () => {
  const G = 97.9e9;
  const list = [
    { fs: '/dev/sda1', type: 'ext4', mount: '/data', size: G, used: 21.1e9 },
    { fs: '/dev/sda1', type: 'ext4', mount: '/etc/resolv.conf', size: G, used: 21.1e9 },
    { fs: '/dev/sda1', type: 'ext4', mount: '/etc/hostname', size: G, used: 21.1e9 },
    { fs: '/dev/sda1', type: 'ext4', mount: '/etc/hosts', size: G, used: 21.1e9 },
    { fs: 'efivarfs', type: 'efivarfs', mount: '/host/sys/firmware/efi/efivars', size: 56e3, used: 15e3 },
    { fs: 'overlay', type: 'overlay', mount: '/', size: G, used: 21.1e9 },
    { fs: '/dev/sdb1', type: 'xfs', mount: '/mnt/backup', size: 500e9, used: 1e9 },
  ];
  assert.deepEqual(realDisks(list).map((d) => d.mount), ['/data', '/mnt/backup']);
});
