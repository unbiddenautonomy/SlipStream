// src/meta/shareCodec.js — a track and, optionally, a ghost lap packed into the URL hash `#c=<code>` (Stage 5 prompt
// section 6.5). Pure: no DOM, no storage, no three.js. A code is a bit stream in base64url.
//
//   bits  field
//   4     version: the generator the track needs (contracts.layoutVersion), 1 to 3
//   1     vehicle (0 car, 1 jet)
//   1     catalog (1: the track is one of the 150, named by its index)        -> 8 bits index
//         otherwise: 2 theme, 2 tier, 32 seed, 1 has chunks -> 5 count (1..24), count x 5 chunk index
//   1     has ghost
//         ghost: 1 rate (0: 10 Hz, 1: 5 Hz), 21 lap time in ms, 11 frame count n (2..2047),
//                frame 0 raw: 16 t, 16 x, 16 y, 8 roll;
//                then blocks of up to 16 frames; per block and field (t, x, y, roll): 4 bits width w, then one w-bit
//                zigzag value per frame. x, y, roll hold the change from the frame before; t holds the change of the change.
//   16    checksum (FNV-1a of every byte before it, folded to 16 bits), byte aligned
//
// A frame is the brief's { t: uint16, x: int16, y: int16, roll: int8 }: t in 1/65535 of a lap, x and y in centimetres,
// roll in 1/256 of a turn. decodeShare never throws and never returns a value it has not checked: a code is untrusted.
import { CHUNK_IDS, GRAMMAR_VERSION, JET_CHUNK_IDS, THEME_IDS, layoutVersion, validateTrackRecipe } from '../contracts.js';
import { fnv1a } from '../engine/prng.js';
import { GHOST_HZ, GHOST_FIELDS, readSample, flagsRoll, decodeSamples, encodeSamples } from '../engine/ghost.js';

export const SHARE = Object.freeze({
  VERSION: GRAMMAR_VERSION, PREFIX: 'c=', MAX_CHARS: 12000, SOFT_CHARS: 2000,     // longer than SOFT_CHARS at 10 Hz: the ghost is sent at 5 Hz
  RATE_HZ: Object.freeze([10, 5]), BLOCK: 16, MAX_FRAMES: 2047, MAX_LAP_MS: (1 << 21) - 1, MAX_CHUNKS: 24,
});
const ALL_CHUNKS = Object.freeze([...CHUNK_IDS, ...JET_CHUNK_IDS]);
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_AT = new Map([...B64].map((c, i) => [c, i]));
const TWO_PI = Math.PI * 2;

// ------------------------------------------------------------------------------------------------ bits
function writer() {
  const bytes = []; let acc = 0, n = 0;
  return {
    put(value, bits) { for (let k = bits - 1; k >= 0; k--) { acc = (acc << 1) | ((value >>> k) & 1); if (++n === 8) { bytes.push(acc); acc = 0; n = 0; } } },
    align() { while (n !== 0) this.put(0, 1); },
    bytes,
  };
}
function reader(bytes) {
  let pos = 0;
  return {
    get(bits) { let v = 0; for (let k = 0; k < bits; k++) { const b = bytes[pos >> 3]; if (b === undefined) throw new Error('short'); v = (v * 2) + ((b >> (7 - (pos & 7))) & 1); pos++; } return v; },
    align() { pos = (pos + 7) & ~7; },
    get byte() { return pos >> 3; },
  };
}
const toText = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 3) { const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2]; s += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]; if (b !== undefined) s += B64[((b & 15) << 2) | ((c ?? 0) >> 6)]; if (c !== undefined) s += B64[c & 63]; } return s; };
function toBytes(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 4) {
    const q = [0, 1, 2, 3].map((k) => (i + k < text.length ? B64_AT.get(text[i + k]) : -1));
    if (q[0] === undefined || q[1] === undefined || q[2] === undefined || q[3] === undefined || q[0] < 0 || q[1] < 0) return null;
    out.push((q[0] << 2) | (q[1] >> 4)); if (q[2] >= 0) out.push(((q[1] & 15) << 4) | (q[2] >> 2)); if (q[3] >= 0) out.push(((q[2] & 3) << 6) | q[3]);
  }
  return out;
}
const check16 = (bytes, n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[i]); const h = fnv1a(s); return ((h >>> 16) ^ h) & 0xffff; };
const zig = (v) => (v < 0 ? -2 * v - 1 : 2 * v), unzig = (u) => (u & 1 ? -(u + 1) / 2 : u / 2);
const widthOf = (u) => { let w = 0; while (w < 15 && u >= 2 ** w) w++; return w; };
const i16 = (v) => Math.max(-32768, Math.min(32767, Math.round(v)));
const wrap = (d, m) => d - m * Math.round(d / m);

// ------------------------------------------------------------------------------------------------ ghost frames
/**
 * Frames { t, x, y, roll } (integers as in the header) from a stored ghost record ({ n, data } of ghost.js, 20 Hz),
 * taking every `step`-th sample and always the last one. step 2 is 10 Hz, step 4 is 5 Hz.
 */
export function framesFromGhost(record, step = 2) {
  const samples = decodeSamples(record.data), s = { t: 0, x: 0, y: 0, heading: 0, pitch: 0, speed: 0, flags: 0 }, out = [];
  if (!samples || samples.length !== record.n * GHOST_FIELDS) return out;
  for (let k = 0; k < record.n; k += step) { if (out.length >= SHARE.MAX_FRAMES) break; readSample(samples, k, s); out.push({ t: Math.round(s.t * 65535), x: i16(s.x * 100), y: i16(s.y * 100), roll: Math.round((flagsRoll(s.flags) / TWO_PI) * 256) }); }
  if ((record.n - 1) % step !== 0 && out.length < SHARE.MAX_FRAMES) { readSample(samples, record.n - 1, s); out.push({ t: Math.round(s.t * 65535), x: i16(s.x * 100), y: i16(s.y * 100), roll: Math.round((flagsRoll(s.flags) / TWO_PI) * 256) }); }
  return out;
}
const FIELDS = ['t', 'x', 'y', 'roll'];
/** The stream value of field f of frame k: the change, wrapped where the field is cyclic; for t the change of the change. */
function deltas(frames) {
  const d = frames.map(() => [0, 0, 0, 0]);
  let dtPrev = 0;
  for (let k = 1; k < frames.length; k++) {
    const a = frames[k - 1], b = frames[k], dt = wrap(b.t - a.t, 65536);
    d[k][0] = dt - dtPrev; dtPrev = dt;
    d[k][1] = b.x - a.x; d[k][2] = b.y - a.y; d[k][3] = wrap(b.roll - a.roll, 256);
  }
  return d;
}
function putGhost(w, ghost, rate) {
  const f = ghost.frames, n = f.length;
  w.put(rate, 1); w.put(Math.min(SHARE.MAX_LAP_MS, Math.max(0, Math.round(ghost.lapTime * 1000))), 21); w.put(n, 11);
  w.put(f[0].t & 0xffff, 16); w.put(f[0].x & 0xffff, 16); w.put(f[0].y & 0xffff, 16); w.put(f[0].roll & 0xff, 8);
  const d = deltas(f);
  for (let k0 = 1; k0 < n; k0 += SHARE.BLOCK) {
    const k1 = Math.min(n, k0 + SHARE.BLOCK);
    for (let q = 0; q < 4; q++) {
      let wd = 0;
      for (let k = k0; k < k1; k++) wd = Math.max(wd, widthOf(zig(d[k][q])));
      w.put(wd, 4);
      if (wd > 0) for (let k = k0; k < k1; k++) w.put(Math.min(zig(d[k][q]), 2 ** wd - 1), wd);
    }
  }
}
function getGhost(r) {
  const rate = r.get(1), lapMs = r.get(21), n = r.get(11);
  if (n < 2 || lapMs <= 0) throw new Error('ghost');
  const s16 = (v) => (v > 32767 ? v - 65536 : v), s8 = (v) => (v > 127 ? v - 256 : v);
  const frames = [{ t: r.get(16), x: s16(r.get(16)), y: s16(r.get(16)), roll: s8(r.get(8)) }];
  let dtPrev = 0;
  for (let k0 = 1; k0 < n; k0 += SHARE.BLOCK) {
    const k1 = Math.min(n, k0 + SHARE.BLOCK), cols = [];
    for (let q = 0; q < 4; q++) { const wd = r.get(4), col = []; for (let k = k0; k < k1; k++) col.push(wd > 0 ? unzig(r.get(wd)) : 0); cols.push(col); }
    for (let k = k0; k < k1; k++) {
      const a = frames[k - 1], j = k - k0, dt = dtPrev + cols[0][j]; dtPrev = dt;
      frames.push({ t: (((a.t + dt) % 65536) + 65536) % 65536, x: i16(a.x + cols[1][j]), y: i16(a.y + cols[2][j]), roll: s8((((a.roll + cols[3][j]) % 256) + 256) % 256) });
    }
  }
  return { lapTime: lapMs / 1000, hz: SHARE.RATE_HZ[rate], frames };
}

// ------------------------------------------------------------------------------------------------ encode
/**
 * @param {{recipe: object, vehicle?: string, catalogIndex?: number, ghost?: {lapTime: number, frames: object[]}|null,
 *   ghost5?: {lapTime: number, frames: object[]}|null}} share   catalogIndex: 0..149 when the recipe is one of the 150
 *   (circuits first, then jet courses), else leave it out. ghost: frames at 10 Hz; ghost5: the same lap at 5 Hz, used
 *   when the 10 Hz code would be longer than SHARE.SOFT_CHARS, or always when `compact` is true.
 * @returns {string} the code (without '#c='), or '' when the recipe cannot be packed.
 */
export function encodeShare({ recipe, vehicle = 'car', catalogIndex = -1, ghost = null, ghost5 = null, compact = false }) {
  const build = (g, rate) => {
    const w = writer();
    w.put(layoutVersion(recipe), 4); w.put(vehicle === 'jet' ? 1 : 0, 1);
    if (Number.isInteger(catalogIndex) && catalogIndex >= 0 && catalogIndex < 256) { w.put(1, 1); w.put(catalogIndex, 8); } else {
      const theme = THEME_IDS.indexOf(recipe.themeId), seq = recipe.chunkSequence || [];
      if (theme < 0 || !(recipe.tier >= 0 && recipe.tier <= 3) || seq.length > SHARE.MAX_CHUNKS || seq.some((id) => !ALL_CHUNKS.includes(id))) return '';
      w.put(0, 1); w.put(theme, 2); w.put(recipe.tier, 2); w.put(recipe.seed >>> 16, 16); w.put(recipe.seed & 0xffff, 16);
      w.put(seq.length ? 1 : 0, 1);
      if (seq.length) { w.put(seq.length, 5); for (const id of seq) w.put(ALL_CHUNKS.indexOf(id), 5); }
    }
    const ok = !!g && Array.isArray(g.frames) && g.frames.length >= 2 && g.frames.length <= SHARE.MAX_FRAMES && g.lapTime > 0;
    w.put(ok ? 1 : 0, 1);
    if (ok) putGhost(w, g, rate);
    w.align();
    const c = check16(w.bytes, w.bytes.length); w.put(c >> 8, 8); w.put(c & 255, 8);
    return toText(w.bytes);
  };
  if (compact === true && ghost5) return build(ghost5, 1);         // the short copy on request: a QR code (shareQr.js)
  const full = build(ghost, 0);
  return full.length > SHARE.SOFT_CHARS && ghost5 ? build(ghost5, 1) : full;
}

// ------------------------------------------------------------------------------------------------ decode
/**
 * @param {string} text   the code, with or without a leading '#', 'c=' or '#c='
 * @param {(index: number) => object|null} [catalogAt]   the recipe of a catalog index (circuits 0..119, jet courses 120..149)
 * @returns {{ok: true, recipe: object, vehicle: 'car'|'jet', catalog: boolean, ghost: {lapTime: number, hz: number, frames: object[]}|null}
 *   | {ok: false, reason: string}}   reason: 'empty' | 'length' | 'alphabet' | 'checksum' | 'version' | 'recipe' | 'ghost' | 'short'
 */
export function decodeShare(text, catalogAt = () => null) {
  try {
    if (typeof text !== 'string') return { ok: false, reason: 'empty' };
    let code = text.trim().replace(/^#/, ''); if (code.startsWith(SHARE.PREFIX)) code = code.slice(SHARE.PREFIX.length);
    if (code.length === 0) return { ok: false, reason: 'empty' };
    if (code.length > SHARE.MAX_CHARS) return { ok: false, reason: 'length' };
    const bytes = toBytes(code);
    if (!bytes) return { ok: false, reason: 'alphabet' };
    if (bytes.length < 4) return { ok: false, reason: 'short' };
    const n = bytes.length - 2;
    if (check16(bytes, n) !== ((bytes[n] << 8) | bytes[n + 1])) return { ok: false, reason: 'checksum' };
    const r = reader(bytes.slice(0, n));
    const version = r.get(4); if (version < 1 || version > SHARE.VERSION) return { ok: false, reason: 'version' };
    const vehicle = r.get(1) === 1 ? 'jet' : 'car'; let catalog = r.get(1) === 1;
    let recipe;
    if (catalog) {
      recipe = catalogAt(r.get(8));
      if (!recipe) return { ok: false, reason: 'recipe' };
      // a code from an older version means the circuit as it was then: its old layout, and the ghost that fits it
      if (version < layoutVersion(recipe)) { recipe = { ...recipe, v: version, id: `${recipe.id}-v${version}`, source: 'shared' }; catalog = false; }
    } else {
      const themeId = THEME_IDS[r.get(2)], tier = r.get(2), seed = (r.get(16) * 65536 + r.get(16)) >>> 0;
      let chunkSequence = null;
      if (r.get(1) === 1) { const count = r.get(5); if (count < 1 || count > SHARE.MAX_CHUNKS) return { ok: false, reason: 'recipe' }; chunkSequence = []; for (let k = 0; k < count; k++) { const id = ALL_CHUNKS[r.get(5)]; if (!id) return { ok: false, reason: 'recipe' }; chunkSequence.push(id); } }
      const jetCourse = !!chunkSequence && chunkSequence.some((id) => JET_CHUNK_IDS.includes(id));
      recipe = { v: version, id: `shared-${seed.toString(16).padStart(8, '0')}`, name: 'Shared track', themeId, tier, seed, chunkSequence, source: 'shared' };
      if (jetCourse) recipe.vehicle = 'jet';
      if (validateTrackRecipe(recipe).length) return { ok: false, reason: 'recipe' };
    }
    if (recipe.vehicle === 'jet' && vehicle !== 'jet') return { ok: false, reason: 'recipe' };
    let ghost = null;
    if (r.get(1) === 1) { try { ghost = getGhost(r); } catch { return { ok: false, reason: 'ghost' }; } }
    return { ok: true, recipe, vehicle, catalog, ghost };
  } catch { return { ok: false, reason: 'short' }; }
}

// ------------------------------------------------------------------------------------------------ playback
/**
 * A ghost record the game's ghost player takes ({ v, key, lapTime, hz, n, t0, data }, 20 Hz) from decoded frames. The
 * frames carry position and roll only; heading, pitch and speed are rebuilt from the path, which needs the lap length.
 */
export function ghostRecordFromShare(ghost, trackLength, vehicle = 'car', key = 'shared') {
  const f = ghost.frames, per = GHOST_HZ / ghost.hz, n = Math.min(Math.round((f.length - 1) * per) + 1, 3600), buf = new Uint16Array(n * GHOST_FIELDS);
  const u16 = (v) => Math.max(0, Math.min(65535, Math.round(v))), dtFrame = 1 / ghost.hz;
  for (let k = 0; k < n; k++) {
    const q = Math.min(f.length - 1 - 1e-9, k / per), i = Math.floor(q), g = q - i, a = f[i], b = f[i + 1];
    const dT = wrap(b.t - a.t, 65536), ds = Math.max(0.01, (dT / 65535) * trackLength), dx = (b.x - a.x) / 100, dy = (b.y - a.y) / 100;
    const jet = vehicle === 'jet', roll = ((a.roll + wrap(b.roll - a.roll, 256) * g) / 256) * TWO_PI;
    const o = k * GHOST_FIELDS;
    buf[o] = u16((((a.t + dT * g) % 65536) + 65536) % 65536 * (65535 / 65536));
    buf[o + 1] = u16((a.x + (b.x - a.x) * g) + 32768); buf[o + 2] = u16((a.y + (b.y - a.y) * g) + 32768);
    buf[o + 3] = u16(Math.atan2(dx, ds) * 10000 + 32768);
    buf[o + 4] = u16((jet ? Math.atan2(dy, Math.hypot(ds, dx)) : 0) * 10000 + 32768);
    buf[o + 5] = u16((Math.hypot(ds, dx, jet ? dy : 0) / dtFrame) * 100);
    const rb = jet ? ((Math.round((roll / TWO_PI) * 32) % 32) + 32) % 32 : 0;
    buf[o + 6] = (jet ? 1 : 0) | (1 << 8) | (rb << 11);
  }
  return { v: 1, key, lapTime: ghost.lapTime, hz: GHOST_HZ, n, t0: 0, data: encodeSamples(buf, n) };
}
