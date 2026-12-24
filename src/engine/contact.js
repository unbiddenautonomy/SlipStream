// src/engine/contact.js — do two bodies on the road touch, where, and from which side? Pure shape mathematics.
//
// Every body is a box in track coordinates (s along the road, x to the right), turned by its visible heading; a standing
// obstacle may have cut corners (the turret's island). `touch` is swept: the face two bodies meet at is the one they
// were still apart along a step earlier and closed last, so neither the speed nor the phase of the fixed step decides
// whether a car met the front or the side of something. Nothing here knows a rule of the game: impact.js answers a touch
// with an obstacle. Nothing allocates after createBody and createTouch, and a mirrored scene gives a mirrored answer.

import { clamp } from './prng.js';

/** A box: centre (s, x), half-length hl along its heading, half-width hw across it, and where it was a step earlier. */
export const createBody = () => ({
  s: 0, x: 0, cos: 1, sin: 0, hl: 0, hw: 0,      // now; heading (cos, sin) in (s, x)
  s0: 0, x0: 0, cos0: 1, sin0: 0,                // a step earlier
  cutL: 0, cutW: 0,                              // corners cut off: this much of the half-length and of the half-width
});
/** What `touch` writes: the unit normal (ns, nx) out of `b` toward `a`, the depth along it, the point (s, x), `share`, `swept`. */
export const createTouch = () => ({ ns: 0, nx: 0, depth: 0, s: 0, x: 0, share: 0, swept: false });

/** Half-extent of a box of heading (cos, sin) along the unit axis (ns, nx). */
function extent(b, cos, sin, ns, nx) {
  const l = Math.abs(cos * ns + sin * nx), w = Math.abs(cos * nx - sin * ns);
  if (b.cutL === 0) return b.hl * l + b.hw * w;
  return Math.max(b.hl * l + (b.hw - b.cutW) * w, (b.hl - b.cutL) * l + b.hw * w);
}

/** The body of a car from its public pose: heading = path + slip. */
export function poseBody(b, racer, aux) {
  const h = aux.psiV + racer.yawSlip;
  b.s = aux.s; b.x = racer.x; b.cos = Math.cos(h); b.sin = Math.sin(h);
}
/** The step is over: the next one sweeps from here. */
export function keepBody(b) { b.s0 = b.s; b.x0 = b.x; b.cos0 = b.cos; b.sin0 = b.sin; }

let bestT = 0, bestNs = 0, bestNx = 0, bestDepth = 0, bestSwept = false;
/** One candidate axis: false when the bodies are apart along it, else it competes for the face they met at. */
function axis(a, b, ns, nx) {
  const d = (a.s - b.s) * ns + (a.x - b.x) * nx, d0 = (a.s0 - b.s0) * ns + (a.x0 - b.x0) * nx;
  const r = extent(a, a.cos, a.sin, ns, nx) + extent(b, b.cos, b.sin, ns, nx);
  const gap0 = Math.abs(d0) - extent(a, a.cos0, a.sin0, ns, nx) - extent(b, b.cos0, b.sin0, ns, nx);
  const swept = gap0 >= -TOUCHING;               // apart along this axis a step ago (or resting against it)
  const sign = (swept ? d0 : d) < 0 ? -1 : 1, depth = r - sign * d;
  if (depth <= APART) return false;
  // the axis closed last is the face they met at; with no axis apart before, or with two they rested against, the shortest way out
  const gap = Math.max(gap0, 0), t = swept ? gap / (gap + depth) : 0;
  if (bestDepth === 0 || (swept !== bestSwept ? swept : Math.abs(t - bestT) > TIE ? t > bestT : depth < bestDepth - APART)) { bestT = t; bestNs = sign * ns; bestNx = sign * nx; bestDepth = depth; bestSwept = swept; }
  return true;
}
const APART = 1e-7;                              // m: bodies just moved clear of each other; the rounding of that move is no touch
const TIE = 1e-6;                                // two faces closed at the same moment of the step
const TOUCHING = 0.02;                           // m: two bodies this deep in each other a step ago were resting on each other

/** The part of the touched edge of box `b` on the tangent (-nx, ns), as seen along the outward direction (ns, nx): [lo, hi]. */
const SPAN = [0, 0], SPAN_B = [0, 0];
const CRUSH = 0.35;                              // m: an edge that recedes less than this over its length still bears
function edgeSpan(b, ns, nx, out) {
  const l = b.cos * ns + b.sin * nx, w = b.cos * nx - b.sin * ns;      // the direction in the box's own axes
  const sl = l < 0 ? -1 : 1, sw = w < 0 ? -1 : 1;
  const ps = b.s + b.cos * b.hl * sl - b.sin * b.hw * sw, px = b.x + b.sin * b.hl * sl + b.cos * b.hw * sw;   // the corner that reaches furthest
  const end = Math.abs(l) >= Math.abs(w);                              // an end (nose or tail) or a side of the box
  const len = end ? 2 * b.hw : 2 * b.hl, fall = (end ? Math.abs(w) : Math.abs(l)) * len;
  const run = len * Math.min(1, CRUSH / Math.max(fall, 1e-9));
  const es = end ? b.sin * sw : -b.cos * sl, ex = end ? -b.cos * sw : -b.sin * sl;       // along that edge, away from the corner
  const t0 = -nx * ps + ns * px, t1 = t0 + run * (-nx * es + ns * ex);
  // a flat edge bears over its whole length whichever corner was picked
  if (fall < 1e-9) { const m = (t0 + t1) / 2; out[0] = m - len / 2; out[1] = m + len / 2; } else { out[0] = Math.min(t0, t1); out[1] = Math.max(t0, t1); }
}

/**
 * Whether `a` and `b` overlap now; if so writes the touch into `out`: the face they met at (a normal pointing at `a`), how
 * far to move `a` along it to be clear, the point, and `share`, the width in metres that lies in front of each other
 * across the normal (0 for corner to corner), and whether they were apart a step earlier (`swept`). A cut-cornered `b` must stand along the road (cos 1).
 */
export function touch(a, b, out) {
  bestDepth = 0;
  if (!axis(a, b, b.cos, b.sin) || !axis(a, b, -b.sin, b.cos)) return false;
  if (!(a.cos === b.cos && a.sin === b.sin) && (!axis(a, b, a.cos, a.sin) || !axis(a, b, -a.sin, a.cos))) return false;
  if (b.cutL > 0) {
    const k = 1 / Math.hypot(b.cutL, b.cutW), ns = b.cutW * k, nx = b.cutL * k;
    if (!axis(a, b, ns, nx) || !axis(a, b, ns, -nx)) return false;
  }
  const ns = bestNs, nx = bestNx;
  out.ns = ns; out.nx = nx; out.depth = bestDepth; out.swept = bestSwept;
  const ts = -nx, tx = ns;
  const wa = extent(a, a.cos, a.sin, ts, tx), wb = extent(b, b.cos, b.sin, ts, tx);
  out.share = clamp(wa + wb - Math.abs((a.s - b.s) * ts + (a.x - b.x) * tx), 0, 2 * Math.min(wa, wb));
  edgeSpan(a, -ns, -nx, SPAN); SPAN[0] = -SPAN[0]; SPAN[1] = -SPAN[1];                    // both spans on b's tangent
  edgeSpan(b, ns, nx, SPAN_B);
  const lo = Math.max(Math.min(SPAN[0], SPAN[1]), SPAN_B[0]), hi = Math.min(Math.max(SPAN[0], SPAN[1]), SPAN_B[1]);
  const along = (lo + hi) / 2, face = a.s * ns + a.x * nx - extent(a, a.cos, a.sin, ns, nx) + bestDepth / 2;
  out.s = face * ns + along * ts; out.x = face * nx + along * tx;
  return true;
}
