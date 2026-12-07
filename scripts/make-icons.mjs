// Generates assets/icon.png (256x256, app + installer icon) and assets/tray.png (32x32)
// from the logo geometry in assets/logo.svg: a hexagon, a clock face and ticks with the
// cyan→violet gradient. Pure Node (supersampled distance fields + zlib), no image libs.
//   node scripts/make-icons.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');

// Shapes in the logo's 64x64 space: [kind, args, strokeWidth]
const hex = [[32, 4], [56, 18], [56, 46], [32, 60], [8, 46], [8, 18], [32, 4]];
const shapes = [
  ...hex.slice(0, -1).map((p, i) => ['seg', [...p, ...hex[i + 1]], 2.8]),
  ['circle', [32, 32, 14], 2.4],
  ['seg', [32, 22, 32, 32], 2.6],
  ['seg', [32, 32, 39, 36], 2.6],
  ['seg', [18, 32, 12, 32], 2],
  ['seg', [52, 32, 46, 32], 2],
  ['seg', [32, 18, 32, 12], 2],
  ['seg', [32, 52, 32, 46], 2],
];

function segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function covered(x, y, grow) {
  for (const [kind, a, w] of shapes) {
    const d = kind === 'seg' ? segDist(x, y, ...a) : Math.abs(Math.hypot(x - a[0], y - a[1]) - a[2]);
    if (d <= (w + grow) / 2) return true;
  }
  return false;
}

function render(size, { background, grow }) {
  const S = 4; // samples per axis
  const k = 64 / size;
  const buf = Buffer.alloc(size * size * 4);
  const radius = size * 0.2;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let fg = 0;
      let bg = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const ux = px + (sx + 0.5) / S;
          const uy = py + (sy + 0.5) / S;
          if (covered(ux * k, uy * k, grow)) fg++;
          if (background) {
            // rounded square
            const cx = Math.min(Math.max(ux, radius), size - radius);
            const cy = Math.min(Math.max(uy, radius), size - radius);
            if (Math.hypot(ux - cx, uy - cy) <= radius) bg++;
          }
        }
      }
      const n = S * S;
      const f = fg / n;
      const b = bg / n;
      const t = (px + py) / (2 * size); // gradient cyan → violet
      const gr = [0 + (139 - 0) * t, 229 + (92 - 229) * t, 255 + (246 - 255) * t];
      const bgc = [10, 14, 23];
      // composite: foreground over (background or transparent)
      const outA = f + b * (1 - f);
      const i = (py * size + px) * 4;
      if (outA > 0) {
        for (let c = 0; c < 3; c++) {
          buf[i + c] = Math.round((gr[c] * f + bgc[c] * b * (1 - f)) / outA);
        }
      }
      buf[i + 3] = Math.round(outA * 255);
    }
  }
  return buf;
}

// ---- minimal PNG encoder
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'icon.png'), png(256, render(256, { background: true, grow: 0.6 })));
// Tray icons are tiny: no background, bolder strokes so it stays readable at 16-32 px.
fs.writeFileSync(path.join(OUT, 'tray.png'), png(32, render(32, { background: false, grow: 2.4 })));
console.log('wrote assets/icon.png and assets/tray.png');
