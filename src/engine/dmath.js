// src/engine/dmath.js — deterministic transcendental functions (port of the Stage 1 reference).
//
// IEEE 754 fixes the result of + - * / and sqrt to the last bit, and ECMAScript requires exactly those semantics.
// Math.sin, cos, tan, asin, acos, atan, atan2, exp, log, pow, hypot and the ** operator are "implementation-approximated":
// engines may, and do, differ in the last bit. Everything here is built from the exact operations only, in a fixed order,
// so every conforming JavaScript engine returns the same bits. The track generator calls these and never the Math versions.
//
// Port this file character for character: the same constants, the same nesting of parentheses, no "simplification".
// Accuracy is about 1 ulp, which is all the generator needs.

export const PI = 3.141592653589793;       // the double nearest to pi (identical to Math.PI)
export const TAU = 6.283185307179586;      // 2 * PI
export const HALF_PI = 1.5707963267948966; // PI / 2
export const DEG = PI / 180;

const TWO_OVER_PI = 0.6366197723675814;
const PIO2_HI = 1.5707963267341256;        // the leading 33 bits of pi/2, so k * PIO2_HI is exact for |k| < 2^20
const PIO2_LO = 6.077100506506192e-11;     // pi/2 - PIO2_HI
const LN2_HI = 0.6931471803691238;         // the leading 32 bits of ln 2
const LN2_LO = 1.9082149292705877e-10;     // ln 2 - LN2_HI
const INV_LN2 = 1.4426950408889634;
const SQRT2 = 1.4142135623730951, SQRT1_2 = 0.7071067811865476;

// Taylor coefficients, written as exact integer quotients (one correctly rounded division each).
const S1 = -1 / 6, S2 = 1 / 120, S3 = -1 / 5040, S4 = 1 / 362880, S5 = -1 / 39916800, S6 = 1 / 6227020800, S7 = -1 / 1307674368000, S8 = 1 / 355687428096000;
const C1 = -1 / 2, C2 = 1 / 24, C3 = -1 / 720, C4 = 1 / 40320, C5 = -1 / 3628800, C6 = 1 / 479001600, C7 = -1 / 87178291200, C8 = 1 / 20922789888000;
const A1 = -1 / 3, A2 = 1 / 5, A3 = -1 / 7, A4 = 1 / 9, A5 = -1 / 11, A6 = 1 / 13, A7 = -1 / 15, A8 = 1 / 17;
const E2 = 1 / 2, E3 = 1 / 6, E4 = 1 / 24, E5 = 1 / 120, E6 = 1 / 720, E7 = 1 / 5040, E8 = 1 / 40320, E9 = 1 / 362880, E10 = 1 / 3628800, E11 = 1 / 39916800, E12 = 1 / 479001600, E13 = 1 / 6227020800;
const L1 = 1 / 3, L2 = 1 / 5, L3 = 1 / 7, L4 = 1 / 9, L5 = 1 / 11, L6 = 1 / 13, L7 = 1 / 15, L8 = 1 / 17, L9 = 1 / 19, L10 = 1 / 21;

/** sin on [-pi/4, pi/4]. */
function sinK(r) { const z = r * r; return r + r * (z * (S1 + z * (S2 + z * (S3 + z * (S4 + z * (S5 + z * (S6 + z * (S7 + z * S8)))))))); }
/** cos on [-pi/4, pi/4]. */
function cosK(r) { const z = r * r; return 1 + z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * (C6 + z * (C7 + z * C8))))))); }

/** sin(x) for finite |x| < 1e6 (the generator stays below 100). */
export function dsin(x) {
  if (!(x > -1e6 && x < 1e6)) return NaN;
  const k = Math.round(x * TWO_OVER_PI);
  const r = (x - k * PIO2_HI) - k * PIO2_LO;
  const q = ((k % 4) + 4) % 4;
  return q === 0 ? sinK(r) : q === 1 ? cosK(r) : q === 2 ? -sinK(r) : -cosK(r);
}

/** cos(x) for finite |x| < 1e6. */
export function dcos(x) {
  if (!(x > -1e6 && x < 1e6)) return NaN;
  const k = Math.round(x * TWO_OVER_PI);
  const r = (x - k * PIO2_HI) - k * PIO2_LO;
  const q = ((k % 4) + 4) % 4;
  return q === 0 ? cosK(r) : q === 1 ? -sinK(r) : q === 2 ? -cosK(r) : sinK(r);
}

/** atan(x) in (-pi/2, pi/2). Three exact half-angle steps, atan(a) = 2 atan(a / (1 + sqrt(1 + a^2))), then a short series. */
export function datan(x) {
  if (x !== x) return NaN;
  const neg = x < 0;
  let a = neg ? -x : x;
  const inv = a > 1;
  if (inv) a = 1 / a;
  a = a / (1 + Math.sqrt(1 + a * a));
  a = a / (1 + Math.sqrt(1 + a * a));
  a = a / (1 + Math.sqrt(1 + a * a));
  const z = a * a;
  let r = 8 * (a + a * (z * (A1 + z * (A2 + z * (A3 + z * (A4 + z * (A5 + z * (A6 + z * (A7 + z * A8)))))))));
  if (inv) r = HALF_PI - r;
  return neg ? -r : r;
}

/** atan2(y, x) in [-pi, pi], with the conventions of Math.atan2 for finite arguments. */
export function datan2(y, x) {
  if (x !== x || y !== y) return NaN;
  if (x > 0) return datan(y / x);
  if (x < 0) return (y < 0 || (y === 0 && 1 / y < 0)) ? datan(y / x) - PI : datan(y / x) + PI;
  return y > 0 ? HALF_PI : y < 0 ? -HALF_PI : 0;
}

/** asin(x) for |x| <= 1. */
export function dasin(x) { return datan2(x, Math.sqrt((1 - x) * (1 + x))); }
/** acos(x) for |x| <= 1. */
export function dacos(x) { return datan2(Math.sqrt((1 - x) * (1 + x)), x); }

/** 2^k for an integer k, exact. */
function pow2(k) {
  let r = 1, b = k < 0 ? 0.5 : 2, n = k < 0 ? -k : k;
  while (n > 0) { if (n % 2 === 1) r *= b; b *= b; n = Math.floor(n / 2); }
  return r;
}

/** exp(x). */
export function dexp(x) {
  if (x !== x) return NaN;
  if (x > 709) return Infinity;
  if (x < -745) return 0;
  const k = Math.round(x * INV_LN2);
  const r = (x - k * LN2_HI) - k * LN2_LO;
  const p = 1 + r * (1 + r * (E2 + r * (E3 + r * (E4 + r * (E5 + r * (E6 + r * (E7 + r * (E8 + r * (E9 + r * (E10 + r * (E11 + r * (E12 + r * E13))))))))))));
  return p * pow2(k);
}

/** Natural logarithm for x > 0. */
export function dlog(x) {
  if (x !== x || x < 0) return NaN;
  if (x === 0) return -Infinity;
  if (x === Infinity) return Infinity;
  let m = x, k = 0;
  while (m >= SQRT2) { m *= 0.5; k += 1; }
  while (m < SQRT1_2) { m *= 2; k -= 1; }
  const z = (m - 1) / (m + 1), w = z * z;
  const s = 2 * (z + z * (w * (L1 + w * (L2 + w * (L3 + w * (L4 + w * (L5 + w * (L6 + w * (L7 + w * (L8 + w * (L9 + w * L10)))))))))));
  return k * LN2_HI + (k * LN2_LO + s);
}

/** sqrt(x^2 + y^2). Not overflow-safe, which the generator does not need. */
export function dhypot(x, y) { return Math.sqrt(x * x + y * y); }
/** x^(1/4) as two square roots. */
export function droot4(x) { return Math.sqrt(Math.sqrt(x)); }
/** Wrap an angle into [-pi, pi]. */
export function dwrapPi(a) { return datan2(dsin(a), dcos(a)); }
