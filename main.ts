// PNG squeeze entry: lossless re-encode of 1280x720 screenshots.
// Approach (all deterministic, no clock, no network, Node built-ins only):
//  1. Decode input PNG to RGBA.
//  2. Reduce colour type, in this order: grey (type 0) / grey+alpha (type 4)
//     first (they keep smooth values), then palette (type 3, only for
//     non-grey images with <=256 unique RGBA colours), then RGB (type 2)
//     for opaque images, else RGBA (type 6).
//  3. Filters: try each of the 5 fixed filters on the whole image, deflate
//     each at zlib level 9 and keep the smallest by actual compressed size.
//     (A per-row MSAD heuristic was measured to be worse than a fixed filter
//     on every practice image, so it is not used.) Then try the Z_FILTERED
//     strategy on the winner and keep the smaller.
//  4. Write a minimal PNG: IHDR, PLTE (type 3 only), tRNS (type 3 with
//     alpha), IDAT (one zlib stream), IEND.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, deflateSync, constants as zc } from 'node:zlib';

// ---------------------------------------------------------------- CRC32
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// ---------------------------------------------------------------- PNG decode (to RGBA, 8-bit, non-interlaced)
function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let plte = null;
  let trns = null;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      plte = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error('unsupported PNG (bitDepth/interlace)');
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!channels) throw new Error('unsupported colour type ' + colorType);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rgba = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  let cur = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = row[x];
      if (f === 1) v = (v + a) & 255;
      else if (f === 2) v = (v + b) & 255;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (f === 4) v = (v + paeth(a, b, c)) & 255;
      cur[x] = v;
    }
    const dst = rgba.subarray(y * width * 4, (y + 1) * width * 4);
    for (let px = 0; px < width; px++) {
      if (colorType === 0) {
        const v = cur[px];
        dst[px * 4] = v; dst[px * 4 + 1] = v; dst[px * 4 + 2] = v; dst[px * 4 + 3] = 255;
      } else if (colorType === 2) {
        dst[px * 4] = cur[px * 3];
        dst[px * 4 + 1] = cur[px * 3 + 1];
        dst[px * 4 + 2] = cur[px * 3 + 2];
        dst[px * 4 + 3] = 255;
      } else if (colorType === 3) {
        const idx = cur[px];
        dst[px * 4] = plte[idx * 3];
        dst[px * 4 + 1] = plte[idx * 3 + 1];
        dst[px * 4 + 2] = plte[idx * 3 + 2];
        dst[px * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
      } else if (colorType === 4) {
        const v = cur[px * 2];
        dst[px * 4] = v; dst[px * 4 + 1] = v; dst[px * 4 + 2] = v;
        dst[px * 4 + 3] = cur[px * 2 + 1];
      } else {
        dst[px * 4] = cur[px * 4];
        dst[px * 4 + 1] = cur[px * 4 + 1];
        dst[px * 4 + 2] = cur[px * 4 + 2];
        dst[px * 4 + 3] = cur[px * 4 + 3];
      }
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return { width, height, rgba };
}

// ---------------------------------------------------------------- Filtering
// Filter every row of `rows` (pre-filter bytes, bpp bytes per pixel) with the
// single fixed filter `f`, writing into `out` (height * (stride + 1) bytes).
function filterFixed(rows, width, height, bpp, f, out) {
  const stride = width * bpp;
  const prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const row = rows.subarray(y * stride, (y + 1) * stride);
    const o = y * (stride + 1);
    out[o] = f;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v;
      if (f === 0) v = row[x];
      else if (f === 1) v = (row[x] - a) & 255;
      else if (f === 2) v = (row[x] - b) & 255;
      else if (f === 3) v = (row[x] - ((a + b) >> 1)) & 255;
      else v = (row[x] - paeth(a, b, c)) & 255;
      out[o + 1 + x] = v;
    }
    prev.set(row);
  }
}

// ---------------------------------------------------------------- Encode one image
function encodePng(width, height, rgba) {
  const n = width * height;
  // --- analysis
  const counts = new Map();
  let allGrey = true;
  let allOpaque = true;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
    if (r !== g || g !== b) allGrey = false;
    if (a !== 255) allOpaque = false;
    const key = (r << 24) | (g << 16) | (b << 8) | a;
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  // --- choose colour type. Grey first: its values stay smooth, which a
  // palette's frequency-sorted indices would destroy. Palette only for
  // non-grey images with few colours.
  let colorType, bpp, plte = null, trns = null;
  let rows;
  if (allGrey && allOpaque) {
    colorType = 0;
    bpp = 1;
    rows = Buffer.alloc(height * width);
    for (let i = 0; i < n; i++) rows[i] = rgba[i * 4];
  } else if (allGrey) {
    colorType = 4;
    bpp = 2;
    rows = Buffer.alloc(height * width * 2);
    for (let i = 0; i < n; i++) {
      rows[i * 2] = rgba[i * 4];
      rows[i * 2 + 1] = rgba[i * 4 + 3];
    }
  } else if (counts.size <= 256) {
    const entries = [...counts.entries()].sort((x, y) => y[1] - x[1] || (x[0] - y[0]));
    const indexOf = new Map();
    plte = Buffer.alloc(entries.length * 3);
    const alphas = [];
    let maxTrns = -1;
    for (let k = 0; k < entries.length; k++) {
      const key = entries[k][0];
      indexOf.set(key, k);
      plte[k * 3] = (key >>> 24) & 255;
      plte[k * 3 + 1] = (key >>> 16) & 255;
      plte[k * 3 + 2] = (key >>> 8) & 255;
      const a = key & 255;
      alphas.push(a);
      if (a !== 255) maxTrns = k;
    }
    if (maxTrns >= 0) trns = Buffer.from(alphas.slice(0, maxTrns + 1));
    colorType = 3;
    bpp = 1;
    rows = Buffer.alloc(height * width);
    for (let i = 0; i < n; i++) {
      const key = (rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3];
      rows[i] = indexOf.get(key);
    }
  } else if (allOpaque) {
    colorType = 2;
    bpp = 3;
    rows = Buffer.alloc(height * width * 3);
    for (let i = 0; i < n; i++) {
      rows[i * 3] = rgba[i * 4];
      rows[i * 3 + 1] = rgba[i * 4 + 1];
      rows[i * 3 + 2] = rgba[i * 4 + 2];
    }
  } else {
    colorType = 6;
    bpp = 4;
    rows = rgba;
  }

  // --- try all 5 fixed filters, keep the smallest by actual deflate size
  const stride = width * bpp;
  const filtered = Buffer.alloc(height * (stride + 1));
  const bestFiltered = Buffer.alloc(height * (stride + 1));
  let bestIdat = null;
  for (let f = 0; f <= 4; f++) {
    filterFixed(rows, width, height, bpp, f, filtered);
    const d = deflateSync(filtered, { level: 9, memLevel: 9 });
    if (bestIdat === null || d.length < bestIdat.length) {
      bestIdat = d;
      bestFiltered.set(filtered);
    }
  }
  // Z_FILTERED strategy on the winner
  const dFilt = deflateSync(bestFiltered, { level: 9, memLevel: 9, strategy: zc.Z_FILTERED });
  const idat = dFilt.length < bestIdat.length ? dFilt : bestIdat;

  // --- assemble PNG
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (plte) parts.push(chunk('PLTE', plte));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', idat));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const { width, height, rgba } = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encodePng(width, height, rgba));
}
