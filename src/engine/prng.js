// src/engine/prng.js — deterministic, allocation-free PRNG and hash helpers (port of the Stage 1 reference).
// Golden vectors: scripts/tests/prng.test.mjs.

/** Mulberry32. Returns a function that yields floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed | 0;
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a over the little-endian bytes of each 32-bit integer argument. Returns uint32. */
export function hash32(...ints) {
  let h = 0x811c9dc5;
  for (const n of ints) for (let k = 0; k < 4; k++) { h ^= (n >>> (8 * k)) & 0xff; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** Incremental form of hash32: fold one more integer into a running hash. Start from 0x811c9dc5. */
export function hashStep(h, n) {
  for (let k = 0; k < 4; k++) { h ^= (n >>> (8 * k)) & 0xff; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** FNV-1a over the UTF-16 code units of a string (low byte only; inputs are ASCII). Returns uint32. */
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i) & 0xff; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export const uniform = (rng, a, b) => a + (b - a) * rng();
export const randInt = (rng, n) => Math.min(n - 1, Math.floor(rng() * n));
export const pick = (rng, arr) => arr[randInt(rng, arr.length)];

/** Weighted pick. `weights[i] >= 0`. Consumes exactly one rng() call. Returns the index. */
export function weightedIndex(rng, weights) {
  let total = 0; for (const w of weights) total += w;
  let x = rng() * total;
  for (let i = 0; i < weights.length; i++) { x -= weights[i]; if (x <= 0) return i; }
  return weights.length - 1;
}

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (u) => u * u * (3 - 2 * u);
export const smootherstep = (u) => u * u * u * (u * (u * 6 - 15) + 10);
