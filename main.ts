// PNG squeeze entry v2: lossless re-encode of 1280x720 screenshots.
// Improvements over v1 (698,117):
//  1. More forms: palette by count AND by luminance; transparent-key forms
//     (type 0/2 + tRNS) for images whose only non-opaque pixels share one
//     fully-transparent value; grey form kept for grey images.
//  2. More filter choices per form: fixed 0/1/2/3/4, per-row minimum-sum,
//     per-row fewest-distinct-pairs, and per-row brute force (each filter
//     trial compressed by zlib level 4 with the preceding 32 KiB as
//     dictionary, smallest kept).
//  3. Screening at zlib level 6, final deflate of the winner at level 9
//     (plus a Z_FILTERED retry), so more choices can be weighed in budget.
//  4. Optimal deflate (zopfli-style DP parsing) on the winner's stream,
//     best of zlib-9 / Z_FILTERED / optimal kept per image.
// All deterministic, no clock, no network, Node built-ins only.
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
  data.copy ? data.copy(out, 8) : out.set(data, 8);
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
// Filter one row: cur/prev are sample rows, bpp bytes per pixel.
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
  } else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    if (prev === null) out.set(cur);
    else for (let i = 0; i < n; i++) out[i] = cur[i] - prev[i];
  } else if (type === 3) {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      out[i] = cur[i] - ((a + b) >> 1);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      out[i] = cur[i] - paeth(a, b, c);
    }
  }
}

function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

function pairsCost(row, seen, stamp) {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) {
      seen[pair] = stamp;
      n++;
    }
  }
  return n;
}

// Build the filtered stream for `samples` (height rows of width*bpp) under
// `choice`: a fixed filter 0..4, or 'minsum' / 'pairs' / 'brute' per row.
const BRUTE_CONTEXT = 32768;
function buildFiltered(samples, width, height, bpp, choice, out) {
  const stride = width * bpp;
  if (typeof choice === 'number') {
    for (let y = 0; y < height; y++) {
      const at = y * (stride + 1);
      out[at] = choice;
      filterRow(choice, samples.subarray(y * stride, (y + 1) * stride),
        y === 0 ? null : samples.subarray((y - 1) * stride, y * stride),
        bpp, out.subarray(at + 1, at + 1 + stride));
    }
    return out;
  }
  const trial = [];
  for (let t = 0; t < 5; t++) {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    trial.push(row);
  }
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost;
      if (choice === 'minsum') cost = signedSum(trial[t].subarray(1));
      else if (choice === 'pairs') cost = pairsCost(trial[t].subarray(1), seen, ++stamp);
      else {
        const before = out.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
        cost = before.length === 0
          ? deflateSync(trial[t], { level: 4, memLevel: 9 }).length
          : deflateSync(trial[t], { level: 4, memLevel: 9, dictionary: before }).length;
      }
      if (cost < best) {
        best = cost;
        type = t;
      }
    }
    out.set(trial[type], at);
  }
  return out;
}

// ---------------------------------------------------------------- Forms
function analyse(rgba) {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
    if (a !== 255) opaque = false;
    if (r !== g || g !== b) grey = false;
    if (!many) {
      const key = (r << 24) | (g << 16) | (b << 8) | a;
      const k = counts.get(key);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(key, 1);
      } else counts.set(key, k + 1);
    }
  }
  const colours = many ? null : [...counts.entries()].map(([key, count]) => ({
    r: (key >>> 24) & 255, g: (key >>> 16) & 255, b: (key >>> 8) & 255, a: key & 255,
    word: key, count,
  }));
  return { opaque, grey, colours };
}

// The one fully-transparent value the image may key by tRNS instead of an
// alpha channel: every pixel opaque or that exact value at alpha 0, and no
// opaque pixel of the same value. Null when there is none.
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

function paletteForm(rgba, colours, order) {
  const lum = (c) => 299 * c.r + 587 * c.g + 114 * c.b;
  const entries = [...colours].sort((x, y) => {
    const ta = x.a === 255 ? 1 : 0;
    const tb = y.a === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') return lum(x) - lum(y) || (x.word - y.word);
    return y.count - x.count || (x.word - y.word);
  });
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r;
    plte[i * 3 + 1] = c.g;
    plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
  const n = rgba.length >>> 2;
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const key = (rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3];
    indices[i] = index.get(key);
  }
  return { plte, trns, indices };
}

const FILTERS_CHANNELS = [0, 1, 2, 4, 'minsum', 'pairs', 'brute'];
const FILTERS_PALETTE_COUNT = [0];
const FILTERS_PALETTE_LUM = [0, 'minsum', 'brute'];

function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    for (const [order, filters] of [
      ['count', FILTERS_PALETTE_COUNT],
      ['luminance', FILTERS_PALETTE_LUM],
    ]) {
      const p = paletteForm(rgba, colours, order);
      forms.push({ colourType: 3, bpp: 1, samples: p.indices, plte: p.plte, trns: p.trns, filters });
    }
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct;
  let trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns, filters: FILTERS_CHANNELS });
  return forms;
}

// ---------------------------------------------------------------- Optimal deflate (zopfli-style)
// DP optimal LZ77 parsing + hash chains + dynamic Huffman, written from
// the public algorithm. Single dynamic block (or fixed if smaller).
// Verified: beats zlib level 9 on all 8 practice images; deterministic.
// Prototype: zopfli-style optimal-parsing deflate (single dynamic block).
// Written from the public algorithm (optimal parsing DP + LZ77 hash chains
// + dynamic Huffman with zlib-style overflow fix). Reconstructed 2026-11-29
// after a VM restart wiped /tmp; kept in the v2 repo dir so it survives.

// ---- deflate tables (RFC 1951) ----
const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEN_EXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DIST_EXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
function lenSym(len) { // length symbol 257..285 for match length len (3..258)
  let lo = 0, hi = 28;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (LEN_BASE[mid] <= len) lo = mid; else hi = mid - 1; }
  return 257 + lo;
}
function distSym(d) {
  let lo = 0, hi = 29;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (DIST_BASE[mid] <= d) lo = mid; else hi = mid - 1; }
  return lo;
}
const FIXED_LITLEN = new Uint8Array(288);
for (let i = 0; i < 288; i++) FIXED_LITLEN[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;

// ---- Huffman lengths: tree, capped by frequency rescaling ----
// Build a Huffman tree; if its longest code exceeds maxBits, halve the
// frequencies (min 1) and rebuild. A tree built this way always has Kraft
// sum exactly 1, so the result is always a valid prefix code. The old
// count-based overflow repair could oversubscribe the code (Kraft 1.000244
// on i006 -> zlib "invalid literal/lengths set"), so it is not used.
function huffTreeLengths(freq) {
  const n = freq.length;
  const len = new Uint8Array(n);
  let nz = 0, onlySym = -1;
  for (let i = 0; i < n; i++) if (freq[i] > 0) { nz++; onlySym = i; }
  if (nz === 0) return len;
  if (nz === 1) { len[onlySym] = 1; return len; }
  // Build Huffman tree with a simple binary heap of nodes.
  const heap = [];
  const push = (node) => { heap.push(node); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p].f <= heap[i].f) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2*i+1, r = l+1; let m = i; if (l < heap.length && heap[l].f < heap[m].f) m = l; if (r < heap.length && heap[r].f < heap[m].f) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  for (let i = 0; i < n; i++) if (freq[i] > 0) push({ f: freq[i], sym: i, left: null, right: null });
  // Keep at least 2 leaves.
  while (heap.length < 2) push({ f: 0, sym: -1, left: null, right: null });
  while (heap.length > 1) { const a = pop(), b = pop(); push({ f: a.f + b.f, sym: -1, left: a, right: b }); }
  const walk = (node, d) => { if (node.sym >= 0) { len[node.sym] = d; return; } walk(node.left, d + 1); walk(node.right, d + 1); };
  walk(heap[0], 0);
  return len;
}

function huffLengths(freq, maxBits) {
  let f = freq;
  for (let attempt = 0; attempt < 40; attempt++) {
    const len = huffTreeLengths(f);
    let max = 0;
    for (let i = 0; i < len.length; i++) if (len[i] > max) max = len[i];
    if (max <= maxBits) return len;
    const f2 = new Uint32Array(f.length);
    for (let i = 0; i < f.length; i++) f2[i] = f[i] > 0 ? Math.max(1, (f[i] + 1) >> 1) : 0;
    f = f2;
  }
  // Fallback: uniform frequencies give a shallow, valid tree.
  const fu = new Uint32Array(freq.length);
  for (let i = 0; i < freq.length; i++) fu[i] = freq[i] > 0 ? 1 : 0;
  return huffTreeLengths(fu);
}

function canonicalCodes(lengths) {
  const n = lengths.length;
  const bl = new Uint16Array(16);
  for (let i = 0; i < n; i++) bl[lengths[i]]++;
  bl[0] = 0;
  const next = new Uint16Array(16);
  let code = 0;
  for (let bits = 1; bits < 16; bits++) { code = (code + bl[bits - 1]) << 1; next[bits] = code; }
  const codes = new Uint16Array(n);
  for (let i = 0; i < n; i++) if (lengths[i] !== 0) codes[i] = next[lengths[i]]++;
  return codes;
}

// ---- bit writer (LSB-first packing; Huffman codes emitted MSB-first) ----
class BitWriter {
  constructor() { this.bytes = []; this.acc = 0; this.nbits = 0; }
  writeBits(value, count) { // value's low `count` bits, LSB first
    this.acc |= (value & ((1 << count) - 1)) << this.nbits;
    this.nbits += count;
    while (this.nbits >= 8) { this.bytes.push(this.acc & 0xff); this.acc >>>= 8; this.nbits -= 8; }
  }
  writeCode(code, len) { // Huffman code: emit MSB first
    for (let i = len - 1; i >= 0; i--) this.writeBits((code >> i) & 1, 1);
  }
  finish() { if (this.nbits > 0) this.bytes.push(this.acc & 0xff); return Uint8Array.from(this.bytes); }
}

function adler32(data) {
  let a = 1, b = 0;
  const MOD = 65521;
  for (let i = 0; i < data.length; i++) { a = (a + data[i]) % MOD; b = (b + a) % MOD; }
  return ((b << 16) | a) >>> 0;
}

// ---- optimal parse ----
// Greedy + lazy LZ77 parse (zlib-style): longest match, one literal when the
// next position matches longer. Used to seed the optimal parser's cost model
// with realistic Huffman lengths (warm start beats fixed costs).
function greedyParse(data, chainLimit) {
  const n = data.length;
  const HASH_SIZE = 1 << 15, MASK = HASH_SIZE - 1;
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(n);
  const hashAt = (i) => (Math.imul((data[i] << 16) | (data[i+1] << 8) | data[i+2], 2654435761) >>> 17) & MASK;
  const longestAt = (i) => {
    if (i + 3 > n) return { len: 0, dist: 0 };
    const h = hashAt(i);
    let bestLen = 0, bestDist = 0;
    let cand = head[h], chain = 0;
    const maxL = Math.min(258, n - i);
    while (cand >= 0 && chain < chainLimit) {
      const dist = i - cand;
      if (dist > 32768) break;
      if (data[cand] === data[i]) {
        let L = 0;
        while (L < maxL && data[cand + L] === data[i + L]) L++;
        if (L > bestLen) { bestLen = L; bestDist = dist; if (L >= 258) break; }
      }
      cand = prev[cand]; chain++;
    }
    return { len: bestLen, dist: bestDist };
  };
  const insert = (j) => { if (j + 2 < n) { const h = hashAt(j); prev[j] = head[h]; head[h] = j; } };
  const seq = [];
  let i = 0;
  while (i < n) {
    const m = longestAt(i);
    if (m.len >= 3) {
      insert(i);
      const m2 = longestAt(i + 1);
      if (m2.len > m.len) { seq.push({ lit: data[i] }); i++; continue; }
      seq.push({ len: m.len, dist: m.dist });
      for (let k = 1; k < m.len; k++) insert(i + k);
      i += m.len;
    } else { seq.push({ lit: data[i] }); insert(i); i++; }
  }
  return seq;
}

function deflateOptimal(data, opts = {}) {
  const n = data.length;
  const chainLimit = opts.chainLimit ?? 32;
  const iterations = opts.iterations ?? 2;
  const maxDist = 32768;
  const HASH_BITS = 15, HASH_SIZE = 1 << HASH_BITS, HASH_MASK = HASH_SIZE - 1;
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(n);
  const hashAt = (i) => (Math.imul((data[i] << 16) | (data[i+1] << 8) | data[i+2], 2654435761) >>> (32 - HASH_BITS)) & HASH_MASK;

  // Cost tables, rebuilt per iteration from current litlen/dist lengths.
  let litLen = FIXED_LITLEN; // Uint8Array(288)
  let distLen = new Uint8Array(30).fill(5);
  // Warm start: Huffman lengths from a greedy parse are far closer to the
  // final table than fixed costs, so the DP optimises the right objective.
  if (opts.greedySeed !== false) {
    const gseq = greedyParse(data, opts.greedyChain ?? 256);
    const gfl = new Uint32Array(288), gfd = new Uint32Array(30);
    for (const s of gseq) {
      if (s.lit !== undefined) gfl[s.lit]++;
      else { gfl[lenSym(s.len)]++; gfd[distSym(s.dist)]++; }
    }
    gfl[256] = 1;
    const gll = huffLengths(gfl, 15);
    const gdl = huffLengths(gfd, 15);
    for (let s = 0; s < 288; s++) if (gll[s] === 0) gll[s] = FIXED_LITLEN[s];
    for (let s = 0; s < 30; s++) if (gdl[s] === 0) gdl[s] = 5;
    litLen = gll; distLen = gdl;
  }
  // Precompute per-length and per-distance bit costs.
  let lenCost = new Float64Array(259); // index by match length
  let distCost = new Float64Array(maxDist + 1);
  const rebuildCosts = () => {
    for (let L = 3; L <= 258; L++) { const s = lenSym(L); lenCost[L] = litLen[s] + LEN_EXT[s - 257]; }
    for (let d = 1; d <= maxDist; d++) { const s = distSym(d); distCost[d] = distLen[s] + DIST_EXT[s]; }
  };
  rebuildCosts();

  const costs = new Float64Array(n + 1);
  const choiceLen = new Uint16Array(n + 1); // 0 = literal, else match length
  const choiceDist = new Int32Array(n + 1);
  const sublen = new Int32Array(259); // best (smallest) dist per match length
  let lastCovered = 2; // sublen[3..lastCovered] may hold stale values

  const SPARSE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];

  let lz = null; // parsed sequence {syms: [], ...} rebuilt each iteration
  for (let iter = 0; iter < iterations; iter++) {
    costs.fill(Infinity);
    costs[0] = 0;
    head.fill(-1);
    let prevMatchLen = 0, prevMatchDist = 0;
    for (let i = 0; i < n; i++) {
      const base = costs[i];
      if (base === Infinity) { prevMatchLen = 0; continue; }
      // literal
      const lc = base + litLen[data[i]];
      if (lc < costs[i + 1]) { costs[i + 1] = lc; choiceLen[i + 1] = 0; }
      if (i + 3 > n) { prevMatchLen = 0; continue; }
      // --- find matches at i, tracking smallest distance per length ---
      // Only entries 3..lastCovered may be stale; a full 259-wide fill
      // per position was a major hidden cost (700M writes on big streams).
      for (let k = 3; k <= lastCovered; k++) sublen[k] = -1;
      let coveredMax = 2; // sublen[k] is set for 3..coveredMax
      let bestLen = 0, bestDist = 0;
      const h = hashAt(i);
      if (opts.simpleFinder) {
        // Brute-force finder: every chain candidate fully compared, no
        // `need` pruning, no cached-run shortcut (diagnostic mode).
        const noteCand = (L, d) => {
          if (L > coveredMax) {
            for (let k = coveredMax + 1; k <= L; k++) sublen[k] = d;
            coveredMax = L;
          }
        };
        let cand = head[h];
        let chain = 0;
        while (cand >= 0 && chain < chainLimit) {
          const dist = i - cand;
          if (dist > maxDist) break;
          if (data[cand] === data[i]) {
            let L = 0;
            const maxL = Math.min(258, n - i);
            while (L < maxL && data[cand + L] === data[i + L]) L++;
            if (L >= 3) noteCand(L, dist);
            if (L > bestLen) { bestLen = L; bestDist = dist; }
          }
          cand = prev[cand];
          chain++;
        }
      } else {
      // Chain candidates arrive in increasing distance order, so the first
      // candidate reaching a length owns that length's distance. The cached
      // run candidate is merged afterwards (its distance may be larger than
      // the chain's, so it must not claim lengths first).
      const noteCand = (L, d) => {
        if (L > coveredMax) {
          for (let k = coveredMax + 1; k <= L; k++) sublen[k] = d;
          coveredMax = L;
        }
      };
      let cacheLen = 0, cacheDist = 0;
      if (prevMatchLen > 1) {
        const d = prevMatchDist;
        let L = prevMatchLen - 1;
        const maxL = Math.min(258, n - i);
        while (L < maxL && data[i + L] === data[i - d + L]) L++;
        cacheLen = L; cacheDist = d;
      }
      // NOTE: the walk must always run, even when the cached match is already
      // 258 long: the cached distance may be large (e.g. previous row) while a
      // chain candidate offers the same length at distance 1. Skipping the
      // walk hid those cheap distances and cost ~10 bits per long match.
      {
        let cand = head[h];
        let chain = 0;
        while (cand >= 0 && chain < chainLimit) {
          const dist = i - cand;
          if (dist > maxDist) break;
          // A candidate matters only if it can beat bestLen or extend the
          // lengths covered so far; the byte at min(bestLen, coveredMax) is
          // the necessary check for either (prefix is verified below).
          const need = bestLen < coveredMax ? bestLen : coveredMax;
          if (need < 258 && data[cand + need] === data[i + need]) {
            let L = 0;
            const maxL = Math.min(258, n - i);
            while (L < maxL && data[cand + L] === data[i + L]) L++;
            if (L >= 3) noteCand(L, dist);
            if (L > bestLen) { bestLen = L; bestDist = dist; if (L >= 258) break; }
          }
          cand = prev[cand];
          chain++;
        }
      }
      // Merge the cached run candidate.
      if (cacheLen >= 3) {
        for (let k = 3; k <= cacheLen; k++) {
          if (sublen[k] === -1 || cacheDist < sublen[k]) sublen[k] = cacheDist;
        }
        if (cacheLen > coveredMax) coveredMax = cacheLen;
        if (cacheLen > bestLen) { bestLen = cacheLen; bestDist = cacheDist; }
      }
      }
      lastCovered = coveredMax;
      // insert i into chain
      prev[i] = head[h]; head[h] = i;
      prevMatchLen = bestLen; prevMatchDist = bestDist;
      if (coveredMax < 3) continue;
      const maxL = Math.min(coveredMax, n - i);
      // Evaluate candidate lengths 3..maxL. The sparse set (only lengths
      // that change the length symbol, plus the max) is much faster and
      // loses little, because within a length-symbol interval the cost is
      // the same except for extra bits.
      if (opts.sparseLengths) {
        for (const L of SPARSE) {
          if (L > maxL) break;
          const c = base + lenCost[L] + distCost[sublen[L]];
          const j = i + L;
          if (c < costs[j]) { costs[j] = c; choiceLen[j] = L; choiceDist[j] = sublen[L]; }
        }
        if (maxL > 3 && !SPARSE.includes(maxL)) {
          const c = base + lenCost[maxL] + distCost[sublen[maxL]];
          const j = i + maxL;
          if (c < costs[j]) { costs[j] = c; choiceLen[j] = maxL; choiceDist[j] = sublen[maxL]; }
        }
      } else {
        for (let L = 3; L <= maxL; L++) {
          const c = base + lenCost[L] + distCost[sublen[L]];
          const j = i + L;
          if (c < costs[j]) { costs[j] = c; choiceLen[j] = L; choiceDist[j] = sublen[L]; }
        }
      }
    }
    // walk back to build LZ sequence + frequencies
    const freqLit = new Uint32Array(288);
    const freqDist = new Uint32Array(30);
    const seq = []; // {lit} or {len, dist}
    let j = n;
    while (j > 0) {
      const L = choiceLen[j];
      if (L === 0) { const b = data[j - 1]; freqLit[b]++; seq.push({ lit: b }); j -= 1; }
      else { const d = choiceDist[j]; const s = lenSym(L); freqLit[s]++; freqDist[distSym(d)]++; seq.push({ len: L, dist: d }); j -= L; }
    }
    seq.reverse();
    lz = seq;
    if (iter === iterations - 1) break;
    // rebuild cost model from this parse's dynamic lengths; symbols the
    // previous parse never used have length 0 there, which would make the
    // DP think they are free -- floor them at their fixed-Huffman cost.
    const ll = huffLengths(freqLit, 15);
    const dl = huffLengths(freqDist, 15);
    for (let s = 0; s < 288; s++) if (ll[s] === 0) ll[s] = FIXED_LITLEN[s];
    for (let s = 0; s < 30; s++) if (dl[s] === 0) dl[s] = 5;
    litLen = ll; distLen = dl;
    rebuildCosts();
  }
  if (opts.stats) { opts.stats.lz = lz; opts.stats.dpBits = costs[n]; }
  return deflateFromSeq(data, lz, opts.stats);
}

function deflateFromSeq(data, lz, statsOut) {
  // Encode an LZ77 sequence with dynamic Huffman (or fixed if smaller).
  const freqLit = new Uint32Array(288);
  const freqDist = new Uint32Array(30);
  for (const s of lz) {
    if (s.lit !== undefined) freqLit[s.lit]++;
    else { freqLit[lenSym(s.len)]++; freqDist[distSym(s.dist)]++; }
  }
  freqLit[256] = 1; // end of block
  const dynLitLen = huffLengths(freqLit, 15);
  const dynDistLen = huffLengths(freqDist, 15);
  // dynamic header cost estimate vs fixed: just build both and keep smaller.
  const encode = (useDyn) => {
    const w = new BitWriter();
    w.writeBits(1, 1); // BFINAL
    w.writeBits(useDyn ? 2 : 1, 2); // BTYPE: 2 dynamic, 1 fixed
    let ll2, dl2, lc2, dc2;
    if (useDyn) {
      ll2 = dynLitLen; dl2 = dynDistLen;
      // trim trailing zeros
      let hlit = 286; while (hlit > 257 && ll2[hlit - 1] === 0) hlit--;
      let hdist = 30; while (hdist > 1 && dl2[hdist - 1] === 0) hdist--;
      // code-length code over the combined lengths
      const combined = new Uint8Array(hlit + hdist);
      combined.set(ll2.subarray(0, hlit), 0);
      combined.set(dl2.subarray(0, hdist), hlit);
      const clFreq = new Uint32Array(19);
      // RLE-encode combined into (sym, extra) tokens
      const tokens = [];
      let k = 0;
      while (k < combined.length) {
        const v = combined[k];
        let run = 1;
        while (k + run < combined.length && combined[k + run] === v) run++;
        if (v === 0) {
          let r = run;
          while (r >= 11) { const take = Math.min(r, 138); tokens.push({ s: 18, e: take - 11, eb: 7 }); clFreq[18]++; r -= take; }
          if (r >= 3) { tokens.push({ s: 17, e: r - 3, eb: 3 }); clFreq[17]++; r = 0; }
          while (r > 0) { tokens.push({ s: 0, e: 0, eb: 0 }); clFreq[0]++; r--; }
        } else {
          tokens.push({ s: v, e: 0, eb: 0 }); clFreq[v]++;
          let r = run - 1;
          while (r >= 3) { const take = Math.min(r, 6); tokens.push({ s: 16, e: take - 3, eb: 2 }); clFreq[16]++; r -= take; }
          while (r > 0) { tokens.push({ s: v, e: 0, eb: 0 }); clFreq[v]++; r--; }
        }
        k += run;
      }
      const clLen = huffLengths(clFreq, 7);
      const clCode = canonicalCodes(clLen);
      const ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
      let hclen = 19; while (hclen > 4 && clLen[ORDER[hclen - 1]] === 0) hclen--;
      w.writeBits(hlit - 257, 5);
      w.writeBits(hdist - 1, 5);
      w.writeBits(hclen - 4, 4);
      for (let t = 0; t < hclen; t++) w.writeBits(clLen[ORDER[t]], 3);
      for (const tk of tokens) { w.writeCode(clCode[tk.s], clLen[tk.s]); if (tk.eb) w.writeBits(tk.e, tk.eb); }
      lc2 = canonicalCodes(ll2); dc2 = canonicalCodes(dl2);
    } else {
      lc2 = canonicalCodes(FIXED_LITLEN);
      dc2 = canonicalCodes(new Uint8Array(30).fill(5));
      ll2 = FIXED_LITLEN; dl2 = new Uint8Array(30).fill(5);
    }
    if (useDyn) encode.headerBitsDyn = w.bytes.length * 8 + w.nbits;
    for (const s of lz) {
      if (s.lit !== undefined) w.writeCode(lc2[s.lit], ll2[s.lit]);
      else {
        const ls = lenSym(s.len);
        w.writeCode(lc2[ls], ll2[ls]);
        if (LEN_EXT[ls - 257]) w.writeBits(s.len - LEN_BASE[ls - 257], LEN_EXT[ls - 257]);
        const ds = distSym(s.dist);
        w.writeCode(dc2[ds], dl2[ds]);
        if (DIST_EXT[ds]) w.writeBits(s.dist - DIST_BASE[ds], DIST_EXT[ds]);
      }
    }
    w.writeCode(lc2[256], ll2[256]);
    return w.finish();
  };
  const dyn = encode(true);
  const fix = encode(false);
  if (statsOut) {
    let nLit = 0, nMatch = 0, matched = 0, maxL = 0;
    for (const s of lz) { if (s.lit !== undefined) nLit++; else { nMatch++; matched += s.len; if (s.len > maxL) maxL = s.len; } }
    statsOut.nLit = nLit; statsOut.nMatch = nMatch; statsOut.matched = matched; statsOut.maxL = maxL;
    statsOut.dynLen = dyn.length; statsOut.fixLen = fix.length;
    statsOut.litLenTop = [...freqLit.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([s, f]) => [s, f, dynLitLen[s]]);
    statsOut.distLenTop = [...freqDist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([s, f]) => [s, f, dynDistLen[s]]);
    let db = 0;
    for (const s of lz) {
      if (s.lit !== undefined) db += dynLitLen[s.lit];
      else {
        const ls = lenSym(s.len);
        db += dynLitLen[ls] + LEN_EXT[ls - 257];
        const ds = distSym(s.dist);
        db += dynDistLen[ds] + DIST_EXT[ds];
      }
    }
    db += dynLitLen[256];
    statsOut.dataBits = db;
  }
  const body = dyn.length <= fix.length ? dyn : fix;
  const out = new Uint8Array(2 + body.length + 4);
  out[0] = 0x78; out[1] = 0xda;
  out.set(body, 2);
  const ad = adler32(data);
  out[2 + body.length] = (ad >>> 24) & 255;
  out[2 + body.length + 1] = (ad >>> 16) & 255;
  out[2 + body.length + 2] = (ad >>> 8) & 255;
  out[2 + body.length + 3] = ad & 255;
  return Buffer.from(out);
}

// ---------------------------------------------------------------- Encode one image
const SCREEN = { level: 6, memLevel: 8 };

function encodePng(width, height, rgba) {
  const forms = formsOf(rgba);
  let best = null;
  let spare = null;
  for (const form of forms) {
    const size = height * (width * form.bpp + 1);
    const chunks = (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);
    for (const choice of form.filters) {
      const data = buildFiltered(form.samples, width, height, form.bpp, choice,
        spare !== null && spare.length === size ? spare : new Uint8Array(size));
      spare = null;
      const z = deflateSync(data, SCREEN);
      const bytes = z.length + chunks;
      if (best === null || bytes < best.bytes) {
        if (best !== null) spare = best.data;
        best = { form, choice, data, bytes, screenBytes: z.length };
      } else {
        spare = data;
      }
    }
  }
  // Final deflate of the winner: level 9, a Z_FILTERED retry, and the
  // optimal parser. Take the smallest of the three.
  // The optimal parser is only worth its time when zlib leaves real room:
  // on extremely redundant streams (zlib already < 2% of the raw size) it
  // gains almost nothing, so skip it there. Big streams use a shorter
  // chain (the walk dominates the time there). This keeps the 8-image
  // total comfortably inside the 60 s sandbox wall.
  const d9 = deflateSync(best.data, { level: 9, memLevel: 9 });
  const dF = deflateSync(best.data, { level: 9, memLevel: 9, strategy: zc.Z_FILTERED });
  let idat = dF.length < d9.length ? dF : d9;
  if (idat.length / best.data.length >= 0.02) {
    const chain = best.data.length > 2000000 ? 32 : 128;
    const dOpt = deflateOptimal(best.data, { chainLimit: chain, iterations: 1, greedySeed: true, greedyChain: 32, sparseLengths: true });
    if (dOpt.length < idat.length) idat = dOpt;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = best.form.colourType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (best.form.plte) parts.push(chunk('PLTE', best.form.plte));
  if (best.form.trns) parts.push(chunk('tRNS', best.form.trns));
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
