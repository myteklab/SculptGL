// Draws the stamp textures in resources/alpha (spec 337 C6). Run: node tools/make-stamps.cjs
// White pushes the surface out, black leaves it. The brush lays the whole picture down on
// each dab, scaled to the brush size.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 256;

function png(gray) {
  const raw = Buffer.alloc((S + 1) * S);
  for (let y = 0; y < S; y++) {
    raw[y * (S + 1)] = 0;
    for (let x = 0; x < S; x++) raw[y * (S + 1) + 1 + x] = gray[y * S + x];
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const clamp = (v) => Math.max(0, Math.min(1, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const fract = (v) => v - Math.floor(v);

// Value noise, wrapping every `period` cells.
function hash(x, y) { const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return fract(h); }
function noise(x, y, period) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const w = (v) => ((v % period) + period) % period;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(w(xi), w(yi)), b = hash(w(xi + 1), w(yi)), c = hash(w(xi), w(yi + 1)), d = hash(w(xi + 1), w(yi + 1));
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

const patterns = {
  scales(x, y) {
    // Few, big scales: a brush dab spreads the picture over a few hundred vertices, and five
    // to a row blurred into pebbles on clay.
    const n = 3, h = 1 / n, R = 0.62 * h;
    let out = 0;
    // Bottom row first, so each higher row lies over the one below and only its lower rim
    // shows: a U with a groove under it. Each scale rises toward that rim.
    for (let r = 2 * n + 1; r >= -2; r--) {
      const off = (r & 1) ? h / 2 : 0, cy = r * h / 2;
      for (let c = -1; c <= n + 1; c++) {
        const dx = x - (c * h + off), dy = y - cy, d = Math.sqrt(dx * dx + dy * dy) / R;
        // A plate rising from where it tucks under the row above to a cliff at its rim.
        if (d < 1) out = (0.05 + 0.95 * smooth(-0.35 * R, 0.85 * R, dy)) * smooth(1, 0.93, d);
      }
    }
    return out;
  },
  bricks(x, y) {
    const rows = 8, cols = 4, row = Math.floor(y * rows);
    const fx = fract(x * cols + ((row & 1) ? 0.5 : 0)), fy = fract(y * rows);
    const ex = Math.min(fx, 1 - fx) / cols, ey = Math.min(fy, 1 - fy) / rows;
    return smooth(0.006, 0.02, Math.min(ex, ey)) * (0.85 + 0.15 * noise(x * 32, y * 32, 32));
  },
  weave(x, y) {
    const n = 8, cx = Math.floor(x * n), cy = Math.floor(y * n), fx = fract(x * n), fy = fract(y * n);
    const across = ((cx + cy) & 1) === 0;
    const a = across ? fy : fx, b = across ? fx : fy;
    return Math.pow(Math.sin(Math.PI * a), 0.6) * (0.55 + 0.45 * Math.sin(Math.PI * b));
  },
  stitches(x, y) {
    // Three seams of slanted stitches, each over a thin groove.
    let out = 0;
    for (const ry of [1 / 6, 0.5, 5 / 6]) {
      const fx = fract(x * 7) - 0.5, dy = (y - ry) * 7;
      const ax = 0.36, ay = -0.2, t = Math.max(-1, Math.min(1, (fx * ax + dy * ay) / (ax * ax + ay * ay)));
      const d = Math.hypot(fx - ax * t, dy - ay * t) / 7;
      out = Math.max(out, 1 - smooth(0.008, 0.02, d), 0.3 * (1 - smooth(0.002, 0.008, Math.abs(y - ry))));
    }
    return out;
  },
  rivets(x, y) {
    // Two plate seams, a row of round heads along each.
    let out = 0;
    for (const ry of [0.25, 0.75]) {
      const fx = fract(x * 6) - 0.5, d = Math.hypot(fx / 6, y - ry) / 0.045;
      out = Math.max(out, d < 1 ? Math.sqrt(1 - d * d) : 0, 0.25 * (1 - smooth(0.004, 0.01, Math.abs(y - ry - 0.07))));
    }
    return out;
  },
  'wood grain'(x, y) {
    // Growth rings seen from the side of a plank: wide arcs around a center far below, warped.
    const warp = 0.08 * noise(x * 3, y * 6, 3) + 0.02 * noise(x * 20, y * 40, 20);
    const d = Math.hypot(x - 0.35, y + 1.2) + warp;
    const v = fract(d * 14);
    return 0.15 + 0.85 * smooth(0.0, 0.15, v) * (1 - smooth(0.5, 1.0, v));
  },
  stone(x, y) {
    const n = 5;
    let d1 = 9, d2 = 9;
    for (let cy = -1; cy <= n; cy++) {
      for (let cx = -1; cx <= n; cx++) {
        const wx = ((cx % n) + n) % n, wy = ((cy % n) + n) % n;
        const px = (cx + 0.15 + 0.7 * hash(wx, wy)) / n, py = (cy + 0.15 + 0.7 * hash(wy + 7, wx + 3)) / n;
        const d = Math.hypot(x - px, y - py);
        if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
      }
    }
    const edge = smooth(0.006, 0.03, d2 - d1);
    return edge * (0.6 + 0.4 * smooth(0, 0.12, d2 - d1)) * (0.85 + 0.15 * noise(x * 24, y * 24, 24));
  },
  dots(x, y) {
    const n = 8, d = Math.hypot(fract(x * n) - 0.5, fract(y * n) - 0.5);
    return 1 - smooth(0.16, 0.26, d);
  },
  'hex grid'(x, y) {
    // Raised walls between hexagons, 6 across. Centers sit on rows 0.866 apart, odd rows shifted half.
    const sx = x * 6, sy = y * 6;
    const r0 = Math.round(sy / 0.8660254);
    let edge = 9;
    for (let rr = r0 - 1; rr <= r0 + 1; rr++) {
      const shift = (rr & 1) ? 0.5 : 0, q0 = Math.round(sx - shift);
      for (let q = q0 - 1; q <= q0 + 1; q++) {
        const dx = Math.abs(sx - (q + shift)), dy = Math.abs(sy - rr * 0.8660254);
        edge = Math.min(edge, Math.max(dx, 0.5 * dx + 0.8660254 * dy));
      }
    }
    return smooth(0.42, 0.48, edge);
  },
  bark(x, y) {
    const warp = noise(x * 6, y * 3, 6) * 2 + noise(x * 24, y * 12, 24) * 0.5;
    const ridge = 0.5 + 0.5 * Math.sin((x * 10 + warp) * Math.PI * 2);
    const crack = smooth(0.0, 0.08, Math.abs(noise(x * 8, y * 2, 8) - 0.5));
    return clamp(Math.pow(ridge, 1.5) * (0.4 + 0.6 * crack));
  }
};

const dir = path.join(__dirname, '..', 'resources', 'alpha');
const names = [];
for (const [name, fn] of Object.entries(patterns)) {
  const g = new Uint8Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) g[y * S + x] = Math.round(255 * clamp(fn((x + 0.5) / S, (y + 0.5) / S)));
  const file = 'stamp-' + name.replace(/ /g, '-') + '.png';
  fs.writeFileSync(path.join(dir, file), png(g));
  names.push(file);
}
console.log(names.join('\n'));
