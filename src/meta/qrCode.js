// src/meta/qrCode.js — a QR code for a share link (hardening pass, Part 1). ISO/IEC 18004 model 2: byte mode, error
// correction L or M, versions 1 to 40, the mask picked by the standard's penalty score. No dependency and no DOM:
// text in, a square of modules out; `drawQr` paints one on any 2D context it is handed.
//
//   const qr = qrEncode('https://example.org/#c=...');      // { version, size, ecl, mask, modules } or null (too long)
//   qr.modules[y * qr.size + x] === 1                       // a dark module
//   drawQr(ctx, qr, { scale: 4 });                          // black on white with the 4-module quiet zone
//
// Checked against two independent programs for every version at both levels (scripts/tests/qr.test.mjs holds the
// fixtures those runs produced; section 11 of the hardening prompt has the method).

export const QR = Object.freeze({
  QUIET: 4,                 // modules of white around the code: scanners need it
  MIN_SCALE: 3,             // screen pixels per module below which phones stop reading a code off a monitor
  LINK_VERSION_MAX: 25,     // a share link is offered as a QR code up to this version: 117 modules, 1273 bytes at L
  ECL: Object.freeze(['L', 'M']),
});

// per version 1 ... 40 (index 0 unused): error correction codewords per block, and number of blocks
const ECC = Object.freeze({
  L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
});
const BLOCKS = Object.freeze({
  L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
});
const FORMAT = Object.freeze({ L: 1, M: 0 });

/** Modules that carry data or error correction in version v (everything but the function patterns). */
function rawModules(v) {
  let r = (16 * v + 128) * v + 64;
  if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; }
  return r;
}
const dataCodewords = (v, ecl) => Math.floor(rawModules(v) / 8) - ECC[ecl][v] * BLOCKS[ecl][v];
/** Bytes of text a version holds in byte mode at a level. */
export function qrCapacity(version, ecl = 'L') {
  if (!(version >= 1 && version <= 40) || !ECC[ecl]) return 0;
  return Math.floor((dataCodewords(version, ecl) * 8 - 4 - (version < 10 ? 8 : 16)) / 8);
}
/** The smallest version that holds `byteLength` bytes at a level, or 0 when none does. */
export function qrVersionFor(byteLength, ecl = 'L', minVersion = 1, maxVersion = 40) {
  for (let v = Math.max(1, minVersion); v <= Math.min(40, maxVersion); v++) if (qrCapacity(v, ecl) >= byteLength) return v;
  return 0;
}
/** UTF-8 bytes of a string (a share link is plain ASCII; anything else is still encoded correctly). */
export function utf8(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) { const d = text.charCodeAt(i + 1); if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; } }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ Reed-Solomon
/** Product in GF(2^8) modulo x^8 + x^4 + x^3 + x^2 + 1 (0x11D). */
function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; }
  return z;
}
/** The generator polynomial of `degree` error correction codewords, highest power first, without its leading 1. */
function rsDivisor(degree) {
  const r = new Array(degree).fill(0); r[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) { r[j] = gfMul(r[j], root); if (j + 1 < degree) r[j] ^= r[j + 1]; }
    root = gfMul(root, 2);
  }
  return r;
}
function rsRemainder(data, divisor) {
  const r = new Array(divisor.length).fill(0);
  for (const b of data) { const f = b ^ r.shift(); r.push(0); for (let i = 0; i < divisor.length; i++) r[i] ^= gfMul(divisor[i], f); }
  return r;
}

// ------------------------------------------------------------------------------------------------ the symbol
function alignmentPositions(v) {
  if (v === 1) return [];
  const n = Math.floor(v / 7) + 2, size = v * 4 + 17;
  const step = v === 32 ? 26 : Math.ceil((size - 13) / (n * 2 - 2)) * 2;       // the table of Annex E, as a formula
  const out = [6];
  for (let pos = size - 7; out.length < n; pos -= step) out.splice(1, 0, pos);
  return out;
}
const MASKS = [
  (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/**
 * The standard's penalty score of a finished symbol (lower reads better):
 *   N1  3 for a run of five modules of one colour in a row or a column, and 1 more for each module beyond five
 *   N2  3 for each 2 x 2 block of one colour
 *   N3  40 for each 1:1:3:1:1 pattern (dark light dark dark dark light dark) in a row or a column with four light
 *       modules before it or after it; the edge of the symbol counts as light (the quiet zone lies there)
 *   N4  10 for each 5 % the share of dark modules lies away from 50 %
 */
export function qrPenalty(m, size) {
  let p = 0, dark = 0;
  const line = new Uint8Array(size);
  const light = (from, to) => { for (let i = Math.max(0, from); i < Math.min(size, to); i++) if (line[i] === 1) return false; return true; };
  for (let pass = 0; pass < 2; pass++) for (let a = 0; a < size; a++) {
    let run = 0, colour = -1;
    for (let b = 0; b < size; b++) {
      const c = pass === 0 ? m[a * size + b] : m[b * size + a];
      line[b] = c;
      if (c === colour) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else { colour = c; run = 1; }
    }
    for (let i = 0; i + 7 <= size;) {
      const hit = line[i] === 1 && line[i + 1] === 0 && line[i + 2] === 1 && line[i + 3] === 1 && line[i + 4] === 1 && line[i + 5] === 0 && line[i + 6] === 1;
      if (!hit) { i++; continue; }
      if (i === 0 || i === size - 7 || light(i - 4, i) || light(i + 7, i + 11)) { p += 40; i += 7; } else i += 4;
    }
  }
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) { const c = m[y * size + x]; if (c === m[y * size + x + 1] && c === m[(y + 1) * size + x] && c === m[(y + 1) * size + x + 1]) p += 3; }
  for (let i = 0; i < m.length; i++) dark += m[i];
  const total = size * size;
  return p + Math.floor(Math.abs(dark * 100 - total * 50) / (total * 5)) * 10;
}

/**
 * Encode `text` (a string, or an array of byte values) as a QR code.
 * @param {string|number[]} text
 * @param {{ecl?: 'L'|'M', minVersion?: number, maxVersion?: number, mask?: number}} [opts]  mask 0 ... 7 forces one; -1 picks the best
 * @returns {{version: number, size: number, ecl: string, mask: number, modules: Uint8Array}|null}  null when the text does not fit
 */
export function qrEncode(text, { ecl = 'L', minVersion = 1, maxVersion = 40, mask = -1 } = {}) {
  if (!ECC[ecl]) return null;
  const bytes = typeof text === 'string' ? utf8(text) : Array.from(text || [], (b) => b & 255);
  const v = qrVersionFor(bytes.length, ecl, minVersion, maxVersion);
  if (v === 0) return null;
  const size = v * 4 + 17, nData = dataCodewords(v, ecl);

  // 1. the bit stream: mode, length, the bytes, the terminator, padding
  const bits = [];
  const put = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(4, 4); put(bytes.length, v < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, nData * 8 - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < nData * 8; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = []; for (let i = 0; i < bits.length; i += 8) { let b = 0; for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k]; data.push(b); }

  // 2. blocks, their error correction, interleaved
  const nBlocks = BLOCKS[ecl][v], eccLen = ECC[ecl][v], raw = Math.floor(rawModules(v) / 8);
  const nShort = nBlocks - (raw % nBlocks), shortLen = Math.floor(raw / nBlocks), divisor = rsDivisor(eccLen), blocks = [];
  for (let i = 0, k = 0; i < nBlocks; i++) {
    const dat = data.slice(k, k + shortLen - eccLen + (i < nShort ? 0 : 1)); k += dat.length;
    const ecc = rsRemainder(dat, divisor);
    if (i < nShort) dat.push(0);                                            // a placeholder, skipped below
    blocks.push(dat.concat(ecc));
  }
  const all = [];
  for (let i = 0; i < blocks[0].length; i++) for (let j = 0; j < nBlocks; j++) if (i !== shortLen - eccLen || j >= nShort) all.push(blocks[j][i]);

  // 3. function patterns
  const m = new Uint8Array(size * size), fn = new Uint8Array(size * size);
  const set = (x, y, dark) => { m[y * size + x] = dark ? 1 : 0; fn[y * size + x] = 1; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy;
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
    }
  };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  const ap = alignmentPositions(v), n = ap.length;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;     // the finder corners
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ap[i] + dx, ap[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  const format = (k) => {
    const d = (FORMAT[ecl] << 3) | k; let rem = d;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const b = ((d << 10) | rem) ^ 0x5412, bit = (i) => ((b >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);                                                 // the dark module
  };
  format(0);                                                                // reserves the format area
  if (v >= 7) {
    let rem = v; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const b = (v << 12) | rem;
    for (let i = 0; i < 18; i++) { const dark = ((b >>> i) & 1) === 1, a = size - 11 + (i % 3), c = Math.floor(i / 3); set(a, c, dark); set(c, a, dark); }
  }

  // 4. the codewords, in the zigzag from the bottom right
  let k = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - vert : vert;
      if (fn[y * size + x] === 0 && k < all.length * 8) { m[y * size + x] = (all[k >>> 3] >>> (7 - (k & 7))) & 1; k++; }
    }
  }

  // 5. the mask: the forced one, or the one with the lowest penalty
  const apply = (id) => { const f = MASKS[id]; for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (fn[y * size + x] === 0 && f(x, y)) m[y * size + x] ^= 1; };
  let best = mask >= 0 && mask <= 7 ? Math.floor(mask) : -1;
  if (best < 0) {
    let low = Infinity;
    for (let id = 0; id < 8; id++) { apply(id); format(id); const p = qrPenalty(m, size); if (p < low) { low = p; best = id; } apply(id); }
  }
  apply(best); format(best);
  return { version: v, size, ecl, mask: best, modules: m };
}

/** The largest whole number of pixels per module that fits the code and its quiet zone into `pixels`, or 0. */
export function qrScale(qr, pixels, quiet = QR.QUIET) { return Math.floor(pixels / (qr.size + 2 * quiet)); }

/**
 * Paint a code on a 2D context: a light square of (size + 2 quiet) x scale pixels at (x, y), the dark modules on it.
 * Whole-pixel modules only (scale is floored, at least 1), so no module edge is blurred. Returns the side in pixels.
 */
export function drawQr(ctx, qr, { x = 0, y = 0, scale = 4, quiet = QR.QUIET, dark = '#000000', light = '#ffffff' } = {}) {
  const s = Math.max(1, Math.floor(scale)), side = (qr.size + 2 * quiet) * s;
  ctx.fillStyle = light; ctx.fillRect(x, y, side, side);
  ctx.fillStyle = dark;
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r * qr.size + c] !== 1) continue;
      let e = c + 1; while (e < qr.size && qr.modules[r * qr.size + e] === 1) e++;        // one rectangle per run
      ctx.fillRect(x + (quiet + c) * s, y + (quiet + r) * s, (e - c) * s, s);
      c = e - 1;
    }
  }
  return side;
}
