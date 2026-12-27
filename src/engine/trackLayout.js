// src/engine/trackLayout.js — circuit layouts of GRAMMAR_VERSION 2 and 3: a folded plan with hairpins, esses and crossings.
//
// GENERATOR FILE: exact arithmetic only (dmath.js, Math.sqrt and the exact Math helpers), random values drawn in the
// order written, fixed iteration counts. The grammar of version 1 (trackGrammar.js) walks 65 % of a lap and closes it with
// one arc, so every lap is a loop. Version 2 starts from a closed plan instead:
//   1. growCells       a tree of grid cells; its outline is a closed, folded circuit
//   2. twist           two facing sides swap ends: the lap crosses itself there
//   3. skeleton        uneven columns and rows, jitter and shear turn the outline into a polygon; esses break long sides
//   4. turnsOf         every corner of the polygon becomes a turn; two close ones of the same sense become a hairpin
//   5. fillPlan        set pieces of the chunk library go on the long sides, then the turns grow into the room left
//   6. runPlan         the turtle walks the plan and emits control points, chunk instances and the lead-in
//   7. raise           hills, the height the set pieces lost or won, and the clearance of every crossing
// `planLayout` tries many skeletons per attempt and keeps the best-scoring one.
//
// Version 3 is version 2 with two more set pieces, the vertical loop and the spiral ramp, and with higher hills (TL3).
// Whatever only it does is behind `v3`, draws from streams of its own or after everything version 2 draws, so a
// version 2 recipe still builds bit for bit what it always built.
import { Vector3 } from 'three';
import { layoutVersion } from '../contracts.js';
import { mulberry32, hash32, uniform as U, randInt, weightedIndex, clamp, smoothstep as smooth } from './prng.js';
import { dsin, dcos, datan2, dhypot, dwrapPi, PI, TAU, DEG } from './dmath.js';
import { dirOf, newState, runPrimitive } from './turtle.js';
import { BUILD, SOCK, adjacency, CAPS, SIGNATURE, sigFamily, TIER_W, THEME_MUL, TIER_WIDTH } from './chunkLibrary.js';

const V3 = Vector3;
const abs = Math.abs, max = Math.max, min = Math.min;

export const TL = Object.freeze({
  STREAM_PLAN: 0x504C4E32, STREAM_FILL: 0x46494C32, STREAM_RAISE: 0x52414932,
  PLANS: [48, 60, 84, 100], FREE_PLANS: 14,      // skeletons tried per attempt, by tier; the last ones may have any number of crossings
  CELLS: [[5, 6], [6, 7], [7, 9], [8, 11]],     // grid cells by tier: the outline has 2n + 2 sides before straight ones join
  SPAN: [3, 4, 4, 5],                            // widest grid, in cells
  LINE: [0.55, 1.5],                             // width of a grid column or row, in units
  TWISTS: [[0.55, 0.45, 0, 0], [0.25, 0.55, 0.20, 0], [0.12, 0.48, 0.32, 0.08], [0.08, 0.40, 0.37, 0.15]],   // crossings by tier
  KEEP: 0.3,                                     // share of the points on a straight side that stay, as bends
  // the hand of a theme: jitter and shear of the grid (square city blocks, or slanted and flowing), the weight of tight,
  // medium and fast corners, and how often one corner is laid out as a long sweeper before anything else takes the room
  FLOW: {
    cyber_grid: { jitter: 0.10, shear: 0.10, mix: [1.2, 1, 0.8], sweeper: 0.35 },
    astral_vortex: { jitter: 0.20, shear: 0.55, mix: [0.9, 1, 1.2], sweeper: 0.7 },
    solar_ruins: { jitter: 0.17, shear: 0.32, mix: [1, 1.1, 0.9], sweeper: 0.5 },
    arctic_overdrive: { jitter: 0.22, shear: 0.45, mix: [0.7, 1, 1.6], sweeper: 0.85 },
  },
  ESSES: [0.25, 0.45, 0.65, 0.8], ESS_MIN: 480,  // chance of a weave on a long side, by tier; its shortest side in metres
  LENGTH: [[3500, 4300], [4200, 5200], [4900, 6000], [5500, 6800]],   // lap length by tier (m): slower laps than version 1, so shorter ones
  LAP: [1.06, 1.16],                             // perimeter of the polygon over the wanted lap
  EASE: 0.28,                                    // share of a turn that ramps its curvature up, and again down
  R_MIN: 54, TURN_MIN: 80,                       // tightest radius; shortest turn (m), so gentle bends are wide
  HAIRPIN: [140 * DEG, 205 * DEG], HAIRPIN_R: [54, 105],
  THETA_MIN: 9 * DEG, THETA_MAX: 148 * DEG,
  // wanted radius by character: tight, medium, fast; and the mix by tier
  RADII: [[58, 85], [90, 150], [170, 320]], MIX: [[0.25, 0.4, 0.35], [0.35, 0.4, 0.25], [0.45, 0.35, 0.2], [0.5, 0.35, 0.15]],
  SLACK: 16,                                     // shortest straight between two turns
  LEAD: [150, 210], START: 220,                  // lead-in before the line, straight after it
  PIECE_GAP: 24, STRAIGHT_MIN: 100,              // room beside a set piece; shorter straights belong to the turn beside them
  SIG_MIN: [2, 3, 3, 3],                         // kinds of signature pieces a lap must have
  PIECES: [3, 4, 5, 6], STEEP_TWICE: 0.4,        // set pieces by tier; share of circuits with both a dive and a climb
  // set pieces against the weights of chunkLibrary.js: long ones fit few sides, so they weigh more
  PIECE_W: { zero_g_launch_ramp: 3, mobius_half_flip: 3, gauntlet_weave: 3.5, narrow_abyss_bridge: 1.6, corkscrew_360_cw: 1.2, corkscrew_360_ccw: 1.2, vertical_dive_drop: 0.4, upward_spire_climb: 0.33, wave_undulation: 2, overdrive_recharge_strip: 1.4 },
  RARE: { zero_g_launch_ramp: 1, mobius_half_flip: 1, gauntlet_weave: 0.8, narrow_abyss_bridge: 0.8, split_fork_lateral: 0.7, wave_undulation: 0.5 },   // worth to a plan of the pieces that seldom fit
  CORNERS: [[9, 13], [11, 16], [13, 19], [15, 22]],
  CROSS_ANGLE: 38 * DEG, CROSS_CLEAR: 60,        // crossing angle; metres between a crossing and the nearest turn
  GAP: 40, GAP_DY: 24,                           // edge to edge between two stretches, unless one is this far above the other
  CROSS_DY: 30, BUMP: 360, HILLS: [7, 11, 15, 18], RAISE_PASSES: 10,
  CP: [11, 20], INT_DS: 2,
});

/** What version 3 adds or sets anew. */
export const TL3 = Object.freeze({
  STREAM_SPREAD: 0x53505233,
  // what a lap has of the new pieces, by weight: a loop, a spiral, or both. They are placed before anything else, the loop
  // first, because it needs 450 m of a side
  WANT: [[['vertical_loop'], 0.42], [['spiral_ramp'], 0.25], [['vertical_loop', 'spiral_ramp'], 0.33]],
  PIECES: [4, 5, 6, 7], JUMP_W: 2.5,             // set pieces by tier; a jump weighs this much more, or loops would crowd it out
  HILLS: [13, 18, 22, 26],                       // twice as high as version 2 on the lower tiers
  LONGER: 900,                                   // metres of road a loop and a spiral together can add to TL.LENGTH
  HOLD: 90,                                      // metres in which the hills fade out before a loop or a spiral, and in after it
  LOOP_WIDTH: 1.2, LOOP_GAP: 2, LOOP_SKIP: 120,  // a loop passes beside itself with this many metres free on a road this much wider (roadOptions.js); points nearer than LOOP_SKIP along the road do not count
});
const WIDE = new Set(['vertical_loop', 'spiral_ramp']);   // the pieces that leave the line of their side

// ------------------------------------------------------------------ 1. cells
function growCells(rng, n, span) {
  const has = new Set(['0,0']), cells = [[0, 0]]; let x0 = 0, x1 = 0, y0 = 0, y1 = 0;
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1], at = (x, y) => (has.has(`${x},${y}`) ? 1 : 0);
  for (let guard = 0; guard < 400 && cells.length < n; guard++) {
    const c = cells[randInt(rng, cells.length)], d = randInt(rng, 4), x = c[0] + DX[d], y = c[1] + DY[d];
    if (at(x, y) || max(x1, x) - min(x0, x) >= span || max(y1, y) - min(y0, y) >= span) continue;
    if (at(x + 1, y) + at(x - 1, y) + at(x, y + 1) + at(x, y - 1) !== 1) continue;       // a tree: no ring, no block
    // a diagonal cell must hang on the same neighbour, or the outline would touch itself in a point
    let ok = true;
    for (const [i, j] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) if (at(x + i, y + j) && !at(x + i, y) && !at(x, y + j)) ok = false;
    if (!ok) continue;
    has.add(`${x},${y}`); cells.push([x, y]); x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y);
  }
  return cells.length < n ? null : cells.map(([x, y]) => [x - x0, y - y0]);
}
/** The outline as lattice points, in walking order. */
function outline(cells) {
  const has = new Set(cells.map((c) => `${c[0]},${c[1]}`)), next = new Map(), at = (x, y) => has.has(`${x},${y}`);
  for (const [x, y] of cells) {
    if (!at(x, y - 1)) next.set(`${x},${y}`, [x + 1, y]);
    if (!at(x + 1, y)) next.set(`${x + 1},${y}`, [x + 1, y + 1]);
    if (!at(x, y + 1)) next.set(`${x + 1},${y + 1}`, [x, y + 1]);
    if (!at(x - 1, y)) next.set(`${x},${y + 1}`, [x, y]);
  }
  const start = next.values().next().value, out = []; let p = start;
  do { out.push(p); p = next.get(`${p[0]},${p[1]}`); } while (p && (p[0] !== start[0] || p[1] !== start[1]) && out.length < 200);
  return out;
}

// ------------------------------------------------------------------ 2. twists
/** Swaps the ends of two facing unit sides a-b and c-d of a cell: a-c and b-d are its diagonals and cross. */
function twist(rng, pts, used, big) {
  const n = pts.length, list = [];
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const a = pts[i], b = pts[i + 1], c = pts[j], d = pts[(j + 1) % n];
    const ux = b[0] - a[0], uy = b[1] - a[1], wx = d[0] - a[0], wy = d[1] - a[1];
    if (abs(ux) + abs(uy) !== 1 || abs(wx) + abs(wy) !== 1 || ux * wx + uy * wy !== 0) continue;
    if (c[0] !== b[0] + wx || c[1] !== b[1] + wy) continue;
    const cx = min(a[0], b[0], c[0], d[0]), cy = min(a[1], b[1], c[1], d[1]);
    if (used.some((q) => abs(q[0] - cx) + abs(q[1] - cy) < 2) || !big(cx, cy)) continue;
    if (j - i < 3 || n - (j - i) < 3) continue;
    list.push([i, j, cx, cy]);
  }
  if (!list.length) return pts;
  const [i, j, cx, cy] = list[randInt(rng, list.length)];
  used.push([cx, cy]);
  return [...pts.slice(0, i + 1), ...pts.slice(i + 1, j + 1).reverse(), ...pts.slice(j + 1)];
}

// ------------------------------------------------------------------ 3. skeleton
const cross2 = (ax, ay, bx, by) => ax * by - ay * bx;
/** A closed polygon in metres: [{ x, y, ess }] (y is world z). */
function skeleton(recipe, rng, twists) {
  const { tier, themeId } = recipe, { jitter: jit, shear } = TL.FLOW[themeId];
  const cells = growCells(rng, TL.CELLS[tier][0] + randInt(rng, TL.CELLS[tier][1] - TL.CELLS[tier][0] + 1), TL.SPAN[tier]);
  if (!cells) return null;
  const line = () => { const o = []; for (let i = 0; i <= 8; i++) o.push(U(rng, TL.LINE[0], TL.LINE[1])); return o; };
  const wx = line(), wy = line();
  let pts = outline(cells); const used = [], want = twists < 0 ? weightedIndex(rng, TL.TWISTS[tier]) : twists;
  for (let k = 0; k < want; k++) pts = twist(rng, pts, used, (x, y) => min(wx[x], wy[y]) > 0.72);
  if (used.length < want) return null;
  const sum = (w, k) => { let s = 0; for (let i = 0; i < k; i++) s += w[i]; return s; };
  const n = pts.length, keep = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
    const flat = cross2(b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]) === 0;
    if (!flat || rng() < TL.KEEP) keep.push(b);
  }
  const k1 = U(rng, -shear, shear), k2 = U(rng, -shear, shear) * 0.5, mirror = rng() < 0.5 ? -1 : 1;
  let poly = keep.map(([gx, gy]) => {
    const jx = jit * min(gx ? wx[gx - 1] : 9, wx[gx]), jy = jit * min(gy ? wy[gy - 1] : 9, wy[gy]);
    const x = sum(wx, gx) + U(rng, -jx, jx), y = sum(wy, gy) + U(rng, -jy, jy);
    return { x: mirror * (x + k1 * y), y: y + k2 * x, ess: false };
  });
  if (rng() < 0.5) poly.reverse();
  let per = 0; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; per += dhypot(b.x - a.x, b.y - a.y); }
  const scale = U(rng, TL.LENGTH[tier][0], TL.LENGTH[tier][1]) * U(rng, TL.LAP[0], TL.LAP[1]) / per;
  for (const p of poly) { p.x *= scale; p.y *= scale; }
  // esses on one long side that crosses nothing
  if (rng() < TL.ESSES[tier]) {
    const m = poly.length, long = [];
    for (let i = 0; i < m; i++) {
      const a = poly[i], b = poly[(i + 1) % m]; if (dhypot(b.x - a.x, b.y - a.y) < TL.ESS_MIN) continue;
      let free = true; for (let j = 0; j < m && free; j++) if (j !== i && hit(a, b, poly[j], poly[(j + 1) % m])) free = false;
      if (free) long.push(i);
    }
    if (long.length) {
      const i = long[randInt(rng, long.length)], a = poly[i], b = poly[(i + 1) % m], L = dhypot(b.x - a.x, b.y - a.y);
      const nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L, cnt = L > 700 ? 4 : 3, side = rng() < 0.5 ? 1 : -1, gap = U(rng, 105, 135), off = gap * U(rng, 0.22, 0.34), add = [];
      const s0 = (L - gap * (cnt - 1)) * U(rng, 0.42, 0.58);
      for (let k = 0; k < cnt; k++) { const s = (s0 + gap * k) / L, o = off * side * (k % 2 ? -1 : 1); add.push({ x: a.x + (b.x - a.x) * s + nx * o, y: a.y + (b.y - a.y) * s + ny * o, ess: true }); }
      poly = [...poly.slice(0, i + 1), ...add, ...poly.slice(i + 1)];
    }
  }
  return poly;
}
/** Do segments a-b and c-d cross in their interiors? Returns { u, v } along each, or null. */
function hit(a, b, c, d) {
  const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y, den = cross2(rx, ry, sx, sy);
  if (abs(den) < 1e-9) return null;
  const u = cross2(c.x - a.x, c.y - a.y, sx, sy) / den, v = cross2(c.x - a.x, c.y - a.y, rx, ry) / den;
  return u > 1e-6 && u < 1 - 1e-6 && v > 1e-6 && v < 1 - 1e-6 ? { u, v } : null;
}

// ------------------------------------------------------------------ 4. turns
/** Share of the turn done at u in [0, 1]: curvature ramps up over EASE, holds, ramps down over EASE. */
export function turnEase(u) {
  const f = TL.EASE;
  if (u < f) return u * u / (2 * f * (1 - f));
  if (u > 1 - f) return 1 - (1 - u) * (1 - u) / (2 * f * (1 - f));
  return (u - f / 2) / (1 - f);
}
const turnLength = (theta, R) => abs(theta) * R / (1 - TL.EASE);
/** Displacement of a turn of radius 1, in the frame of its entry (forward, right), and how far forward its middle reaches. */
function turnShape(theta) {
  const n = 64, len = turnLength(theta, 1) / n; let fx = 0, fy = 0, mid = 0;
  for (let i = 0; i < n; i++) { const a = theta * turnEase((i + 0.5) / n); fx += dcos(a) * len; fy += dsin(a) * len; if (i === n / 2 - 1) mid = fx; }
  return { fx, fy, mid };
}
/** Corners of the polygon as turns, and the sides between them. Null when two corners do not fit. */
function turnsOf(poly) {
  // drop corners that hardly turn (their neighbours' sides then join)
  let P = poly;
  for (let pass = 0; pass < 3; pass++) {
    const m = P.length;
    P = P.filter((p, i) => { const a = P[(i + m - 1) % m], b = P[(i + 1) % m]; return abs(angle(a, p, b)) >= TL.THETA_MIN; });
  }
  const m = P.length; if (m < 6) return null;
  const th = P.map((p, i) => angle(P[(i + m - 1) % m], p, P[(i + 1) % m]));
  const unit = (a, b) => { const l = dhypot(b.x - a.x, b.y - a.y); return { x: (b.x - a.x) / l, y: (b.y - a.y) / l }; };
  // hairpins: pairs of corners of the same sense that turn the lap around, close together
  const turns = [], taken = new Uint8Array(m);
  const pair = (i) => {
    const j = (i + 1) % m, theta = th[i] + th[j]; if (taken[i] || taken[j] || th[i] * th[j] <= 0 || abs(theta) < TL.HAIRPIN[0] || abs(theta) > TL.HAIRPIN[1]) return null;
    if (min(abs(th[i]), abs(th[j])) < 38 * DEG) return null;
    const A = P[i], B = P[j], d1 = unit(P[(i + m - 1) % m], A), d2 = unit(B, P[(j + 1) % m]), sh = turnShape(theta);
    const cx = d1.x * sh.fx - d1.y * sh.fy, cy = d1.y * sh.fx + d1.x * sh.fy, den = cross2(cx, cy, d2.x, d2.y); if (abs(den) < 0.2) return null;
    let R = 0, x = 0;
    for (let it = 0; it < 6; it++) { R = cross2(B.x - A.x + x * d1.x, B.y - A.y + x * d1.y, d2.x, d2.y) / den; x = R * sh.mid; }
    R = cross2(B.x - A.x + x * d1.x, B.y - A.y + x * d1.y, d2.x, d2.y) / den;
    if (!(R >= TL.HAIRPIN_R[0] && R <= TL.HAIRPIN_R[1])) return null;
    const y = (A.x - x * d1.x + R * cx - B.x) * d2.x + (A.y - x * d1.y + R * cy - B.y) * d2.y;
    return { kind: 'hairpin', theta, R, rMin: R, unit: 0, in: x, out: y, A, B, i, n: 2 };
  };
  for (let i = 0; i < m; i++) { const h = pair(i); if (h) { taken[i] = 1; taken[(i + 1) % m] = 1; turns.push(h); } }
  for (let i = 0; i < m; i++) if (!taken[i]) {
    const theta = th[i]; if (abs(theta) > TL.THETA_MAX) return null;
    const sh = turnShape(theta), unitT = dhypot(sh.fx, sh.fy) / (2 * dcos(theta / 2)), rMin = max(TL.R_MIN, TL.TURN_MIN * (1 - TL.EASE) / abs(theta));
    turns.push({ kind: P[i].ess ? 'ess' : 'corner', theta, R: rMin, rMin, unit: unitT, in: unitT * rMin, out: unitT * rMin, A: P[i], B: P[i], i, n: 1 });
  }
  turns.sort((a, b) => a.i - b.i);
  const sides = turns.map((a, k) => { const b = turns[(k + 1) % turns.length], len = dhypot(b.A.x - a.B.x, b.A.y - a.B.y); return { a, b, len, crossings: [], pieces: [], used: 0, start: false }; });
  for (const s of sides) if (room(s) < TL.SLACK) return null;
  return { turns, sides };
}
/** Signed turn (right positive with y = world z, heading -z) at b on the way a-b-c. */
function angle(a, b, c) { return dwrapPi(datan2(c.x - b.x, -(c.y - b.y)) - datan2(b.x - a.x, -(b.y - a.y))); }
/** Metres of a side that no turn and no set piece uses. */
const room = (s) => s.len - s.a.out - s.b.in - s.used;

/** Where sides cross. Null when a crossing is too flat, too near a turn, or a side crosses twice close together. */
function crossingsOf(plan) {
  const { sides } = plan, n = sides.length; let count = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const p = sides[i], q = sides[j], h = hit(p.a.B, p.b.A, q.a.B, q.b.A); if (!h) continue;
    const ux = (p.b.A.x - p.a.B.x) / p.len, uy = (p.b.A.y - p.a.B.y) / p.len, vx = (q.b.A.x - q.a.B.x) / q.len, vy = (q.b.A.y - q.a.B.y) / q.len;
    if (abs(cross2(ux, uy, vx, vy)) < dsin(TL.CROSS_ANGLE)) return null;
    const at = [[p, h.u * p.len], [q, h.v * q.len]];
    for (const [s, d] of at) { if (d < s.a.out + TL.CROSS_CLEAR || d > s.len - s.b.in - TL.CROSS_CLEAR) return null; s.crossings.push(d); }
    count++;
  }
  return { count };
}

// ------------------------------------------------------------------ 5. set pieces and radii
const TURN_ID = (t) => (t.halfpipe ? 'halfpipe_canyon' : t.kind === 'hairpin' ? 'hairpin_banked' : t.kind === 'ess' ? 's_chicane' : t.theta > 0 ? 'sweeping_bank_right' : 'sweeping_bank_left');
const STEEP = [24 * DEG, 30 * DEG, 36 * DEG, 41 * DEG];
const plain = (prims) => prims.map((p) => (p.turn ? { ...p, turn: 0, bank: 0 } : p));    // a side of the polygon is straight
/** One variant of every set piece: { id, parts: [[chunkId, prims]…], flat (metres in plan), dy }. */
function pieceBook(rng, tier, v3) {
  const c = { dir: 1, tier, tight: 1, width: TIER_WIDTH[tier] }, a = STEEP[tier];
  const drop = (s) => [{ len: 110, dPitch: s * a * U(rng, 0.9, 1.1) }, { len: U(rng, 20, 60) }, { len: 140 }];
  const slope = (s) => { const p = drop(s); p[2].dPitch = -p[0].dPitch; return p; };
  const book = [
    ['corkscrew_360_cw', [['corkscrew_360_cw', BUILD.corkscrew_360_cw(rng)]]],
    ['corkscrew_360_ccw', [['corkscrew_360_ccw', BUILD.corkscrew_360_ccw(rng)]]],
    ['mobius_half_flip', [['mobius_half_flip', BUILD.mobius_half_flip(rng, c)], ['inverted_ceiling_tunnel', [{ len: U(rng, 220, 320), profile: 'tunnel' }]], ['mobius_half_flip', BUILD.mobius_half_flip(rng, c)]]],
    ['split_fork_lateral', [['split_fork_lateral', plain(BUILD.split_fork_lateral(rng, c))]]],
    ['split_fork_vertical', [['split_fork_vertical', BUILD.split_fork_vertical(rng, c)]]],
    ['zero_g_launch_ramp', [['zero_g_launch_ramp', BUILD.zero_g_launch_ramp()], ['wide_landing_deck', BUILD.wide_landing_deck()]]],
    ['vertical_dive_drop', [['vertical_dive_drop', slope(-1)]]],
    ['upward_spire_climb', [['upward_spire_climb', slope(1)]]],
    ['wave_undulation', [['wave_undulation', BUILD.wave_undulation()]]],
    ['overdrive_recharge_strip', [['overdrive_recharge_strip', BUILD.overdrive_recharge_strip(rng)]]],
    ['narrow_abyss_bridge', [['narrow_abyss_bridge', plain(BUILD.narrow_abyss_bridge(rng, c))]]],
    ['gauntlet_weave', [['gauntlet_weave', BUILD.gauntlet_weave()]]],
  ];
  if (v3) for (const id of WIDE) book.push([id, [[id, BUILD[id](rng, c)]]]);
  return book.map(([id, parts]) => {
    const st = newState(); for (const [, prims] of parts) for (const p of prims) runPiece(st, p, () => {});
    return { id, parts, flat: -st.p.z, dy: st.p.y, len: st.s };
  });
}
const runPiece = (st, p, emit) => (p.arc ? runTurn(st, p.arc, emit) : runPrimitive(st, p, emit));

function fillPlan(recipe, rng, plan) {
  const { tier, themeId } = recipe, { sides, turns } = plan, W = TIER_WIDTH[tier], v3 = layoutVersion(recipe) === 3;
  // the start: a side that crosses nothing, with room for the lead-in and the start straight
  const lead = U(rng, TL.LEAD[0], TL.LEAD[1]), starts = sides.filter((s) => !s.crossings.length && room(s) >= lead + TL.START + TL.SLACK);
  if (!starts.length) return null;
  const start = starts[randInt(rng, starts.length)]; start.start = true; start.lead = lead; start.used = lead + TL.START;
  // one long sweeper, before the set pieces take the room
  if (rng() < TL.FLOW[themeId].sweeper) {
    let best = -1, bestR = 130;
    turns.forEach((t, i) => {
      const sa = sides[(i + sides.length - 1) % sides.length], sb = sides[i]; if (t.kind !== 'corner' || abs(t.theta) < 45 * DEG || sa.crossings.length || sb.crossings.length) return;
      const R = min(TL.RADII[2][1], t.R + (min(room(sa), room(sb)) - TL.SLACK) / t.unit); if (R > bestR) { bestR = R; best = i; }
    });
    if (best >= 0) { const t = turns[best]; t.R = max(t.R, bestR * U(rng, 0.8, 1)); t.in = t.out = t.unit * t.R; t.sweeper = true; }
  }
  const book = pieceBook(rng, tier, v3), counts = {}, sig = new Set(), mul = THEME_MUL[themeId] || {};
  const target = (v3 ? TL3 : TL).PIECES[tier] + randInt(rng, 2), steepMax = rng() < TL.STEEP_TWICE ? 2 : 1; let placed = 0, steep = 0;
  for (let k = 0; k < target; k++) {
    const list = [], w = [];
    for (const s of sides) {
      if (s.crossings.length || s.pieces.length > 1) continue;
      for (const p of book) {
        if (k < plan.want.length ? p.id !== plan.want[k] : WIDE.has(p.id)) continue;
        if ((counts[p.id] || 0) >= (p.id === 'mobius_half_flip' ? 1 : CAPS[p.id])) continue;
        if (p.id === 'overdrive_recharge_strip' && s.start) continue;
        if (!WIDE.has(p.id) && (p.dy > 20 || p.dy < -20)) { if (steep >= steepMax) continue; }
        const before = s.pieces.length ? s.pieces[s.pieces.length - 1].p.parts : null, first = p.parts[0][0], last = p.parts[p.parts.length - 1][0];
        const inId = before ? before[before.length - 1][0] : s.start ? 'straight_sprint' : TURN_ID(s.a), outId = TURN_ID(s.b);
        const pre = adjacency(inId, first) ? TL.PIECE_GAP : TL.STRAIGHT_MIN + 10, post = adjacency(last, outId) ? TL.PIECE_GAP : TL.STRAIGHT_MIN + 10;
        if (SOCK[inId][1] !== SOCK[first][0]) continue;
        const need = p.flat + pre + post; if (room(s) - TL.SLACK < need) continue;
        const fresh = SIGNATURE.has(p.id) && !sig.has(sigFamily(p.id));
        list.push([s, p, pre, post, need]);
        w.push(TIER_W[p.id][tier] * (mul[p.id] || 1) * (TL.PIECE_W[p.id] || 1) * (v3 && p.id === 'zero_g_launch_ramp' ? TL3.JUMP_W : 1) * (fresh ? 3 : 1) * (s.pieces.length ? 0.4 : 1));
      }
    }
    let tot = 0; for (const x of w) tot += x; if (!(tot > 0)) { if (k < plan.want.length) return null; break; }
    const [s, p, pre, post, need] = list[weightedIndex(rng, w)];
    s.pieces.push({ p, pre, post }); s.used += need; placed++; if (!WIDE.has(p.id) && (p.dy > 20 || p.dy < -20)) steep++;
    counts[p.id] = (counts[p.id] || 0) + 1; if (SIGNATURE.has(p.id)) sig.add(sigFamily(p.id));
  }
  // radii: every turn asks for one of three characters and grows into the room its two sides have left
  const order = turns.map((_, i) => i); for (let i = order.length - 1; i > 0; i--) { const j = randInt(rng, i + 1), t = order[i]; order[i] = order[j]; order[j] = t; }
  for (const i of order) {
    const t = turns[i], c = weightedIndex(rng, TL.MIX[tier].map((x, k) => x * TL.FLOW[themeId].mix[k])), want = U(rng, TL.RADII[c][0], TL.RADII[c][1]);
    if (t.kind === 'hairpin' || t.sweeper) continue;
    const sa = sides[(i + sides.length - 1) % sides.length], sb = sides[i];
    let R = t.R + (min(room(sa), room(sb)) - TL.SLACK) / t.unit;
    for (const s of [sa, sb]) for (const d of s.crossings) { const far = s === sb ? d : s.len - d; R = min(R, (far - TL.CROSS_CLEAR) / t.unit); }
    t.R = max(t.R, min(R, t.kind === 'ess' ? clamp(want, 75, 140) : max(want, t.rMin))); t.in = t.out = t.unit * t.R;
  }
  const fits = (i) => {
    const p = sides[(i + sides.length - 1) % sides.length].pieces, q = sides[i].pieces, a = p.length ? p[p.length - 1].p.parts : null;
    return (!a || adjacency(a[a.length - 1][0], 'halfpipe_canyon')) && (!q.length || adjacency('halfpipe_canyon', q[0].p.parts[0][0]));
  };
  const canyon = turns.filter((t, i) => t.kind === 'corner' && t.R >= 120 && turnLength(t.theta, t.R) >= 240 && abs(t.theta) <= 110 * DEG && fits(i));
  if (canyon.length && rng() < clamp(0.25 * TIER_W.halfpipe_canyon[tier] * (mul.halfpipe_canyon || 1), 0, 0.75)) { canyon[randInt(rng, canyon.length)].halfpipe = true; sig.add('halfpipe_canyon'); placed++; }
  if (sig.size < TL.SIG_MIN[tier]) return null;
  let L = 0; for (const t of turns) L += turnLength(t.theta, t.R); for (const s of sides) L += room(s) + s.used;
  if (L < TL.LENGTH[tier][0] * 0.92 || L > min(TL.LENGTH[tier][1] * 1.06, 7900)) return null;
  plan.length = L; plan.placed = placed; plan.rare = 0; for (const id in TL.RARE) if (counts[id]) plan.rare += TL.RARE[id]; plan.target = target; plan.width = W; plan.v3 = v3;
  if (v3) {
    for (const s of sides) for (const { p } of s.pieces) if (WIDE.has(p.id)) plan.length += p.len - p.flat;
    if (plan.length > 7900) return null;
  }
  return plan;
}

/** How good a plan is: corners in the wanted band, both hands used, a mix of radii, crossings, set pieces, no long empty side. */
function scorePlan(plan, tier) {
  let corners = 0, left = 0, right = 0, tight = 0, mid = 0, fast = 0, pins = 0, long = 0;
  for (const t of plan.turns) {
    const a = abs(t.theta); if (t.theta > 0) right += a; else left += a;
    if (a < 25 * DEG) continue;
    corners++; if (t.kind === 'hairpin') pins++;
    if (t.R < 88) tight++; else if (t.R < 160) mid++; else fast++;
  }
  for (const s of plan.sides) long = max(long, room(s) - 420);
  const [lo, hi] = TL.CORNERS[tier], off = corners < lo ? lo - corners : corners > hi ? corners - hi : 0;
  const both = min(1, min(left, right) / (left + right) / 0.36);
  const spread = min(1, tight / 3) + min(1, mid / 3) + min(1, fast / 2);
  return -1.5 * off + 4 * both + 1.2 * spread + 1.5 * min(1, pins / (tier === 0 ? 1 : 2)) + 2.5 * min(1, plan.placed / plan.target) + min(1.8, plan.rare) - max(0, long) / 120;
}

/** Does the plan keep GAP metres from edge to edge, but for the crossings? Sampled along sides and turns. */
function planClear(plan) {
  const pts = [], step = 22;
  let s = 0;
  for (let k = 0; k < plan.turns.length; k++) {
    const t = plan.turns[k], side = plan.sides[k], prev = plan.sides[(k + plan.sides.length - 1) % plan.sides.length];
    const d1x = (prev.b.A.x - prev.a.B.x) / prev.len, d1y = (prev.b.A.y - prev.a.B.y) / prev.len, len = turnLength(t.theta, t.R), n = max(2, Math.round(len / step));
    let x = t.A.x - t.in * d1x, y = t.A.y - t.in * d1y; const m = 8;
    for (let i = 0; i < n; i++) {
      pts.push([x, y, s + len * i / n, k + 0.5]);
      for (let j = 0; j < m; j++) { const a = t.theta * turnEase((i + (j + 0.5) / m) / n), c = dcos(a) * len / n / m, q = dsin(a) * len / n / m; x += d1x * c - d1y * q; y += d1y * c + d1x * q; }
    }
    s += len;
    const dx = (side.b.A.x - side.a.B.x) / side.len, dy = (side.b.A.y - side.a.B.y) / side.len, run = side.len - side.a.out - side.b.in, c = max(1, Math.round(run / step));
    for (let i = 0; i < c; i++) pts.push([side.a.B.x + dx * (side.a.out + run * i / c), side.a.B.y + dy * (side.a.out + run * i / c), s + run * i / c, k]);
    s += run;
  }
  const need = TL.GAP + plan.width * 1.1, L = s, sides = plan.sides;
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    const a = pts[i], b = pts[j], ds = min(b[2] - a[2], L - (b[2] - a[2])); if (ds < 230) continue;
    const dx = a[0] - b[0], dy = a[1] - b[1]; if (dx * dx + dy * dy >= need * need) continue;
    const p = sides[a[3]], q = sides[b[3]];
    if (p && q && hit(p.a.B, p.b.A, q.a.B, q.b.A)) continue;
    return false;
  }
  return !plan.v3 || wideClear(plan, pts, L, need);
}
/**
 * Version 3: the same for the pieces that leave the line of their side. A spiral goes round to the side that has the room;
 * its `theta` is set here. `pts` are the points of planClear: [x, y, metres along the lap, side or side + 0.5 for a turn].
 */
function wideClear(plan, pts, L, need) {
  const { sides } = plan, all = pts.slice();
  for (let k = 0; k < sides.length; k++) {
    const side = sides[k], dx = (side.b.A.x - side.a.B.x) / side.len, dy = (side.b.A.y - side.a.B.y) / side.len, first = pts.find((q) => q[3] === k);
    let at = side.spread.lead + side.spread.run;
    side.pieces.forEach(({ p }, j) => {
      at += side.spread.gaps[j]; const from = at; at += p.flat;
      if (!WIDE.has(p.id) || !all.length) return;
      const arc = p.parts[0][1][0].arc, extra = p.len - p.flat;
      for (let turned = 0; turned < (arc ? 2 : 1); turned++) {
        if (turned) arc.theta = -arc.theta;
        const st = newState(), mine = [];
        for (const prim of p.parts[0][1]) runPiece(st, prim, (cp) => { const f = side.a.out + from - cp.pos.z, r = cp.pos.x; mine.push([side.a.B.x + dx * f - dy * r, side.a.B.y + dy * f + dx * r, first[2] + from + st.s, k]); });
        const free = mine.every((a) => all.every((b) => {
          if (b[3] === k) return true;                                   // its own side: the piece itself keeps clear
          const sb = b[2] > first[2] + from ? b[2] + extra : b[2], ds = abs(sb - a[2]); if (min(ds, L + extra - ds) < 230) return true;
          const x = a[0] - b[0], y = a[1] - b[1]; return x * x + y * y >= need * need;
        }));
        if (free) { all.push(...mine); return; }
      }
      all.length = 0;
    });
  }
  return all.length > 0;
}

/** The best plan of an attempt, or null. Deterministic in (recipe.seed, tier, themeId, attempt). */
export function planLayout(recipe, attempt) {
  const list = [], N = TL.PLANS[recipe.tier], v3 = layoutVersion(recipe) === 3, want = weightedIndex(mulberry32(hash32(recipe.seed, attempt, TL.STREAM_PLAN)), TL.TWISTS[recipe.tier]);
  const wide = v3 ? TL3.WANT[weightedIndex(mulberry32(hash32(recipe.seed, attempt, TL3.STREAM_SPREAD)), TL3.WANT.map((x) => x[1]))][0] : [];
  for (let k = 0; k < N; k++) {
    const rng = mulberry32(hash32(recipe.seed, attempt, k, TL.STREAM_PLAN));
    const poly = skeleton(recipe, rng, k < N - TL.FREE_PLANS ? want : -1); if (!poly) continue;
    const plan = turnsOf(poly); if (!plan) continue;
    const x = crossingsOf(plan); if (!x) continue;
    plan.want = wide;
    if (!fillPlan(recipe, mulberry32(hash32(recipe.seed, attempt, k, TL.STREAM_FILL)), plan)) continue;
    if (plan.v3) { const r = mulberry32(hash32(recipe.seed, attempt, k, TL3.STREAM_SPREAD)); for (const s of plan.sides) s.spread = spread(s, r); }
    plan.crossings = x.count; plan.k = k; plan.score = scorePlan(plan, recipe.tier) - 4 * abs(x.count - want); list.push(plan);
  }
  list.sort((a, b) => b.score - a.score || a.k - b.k);
  for (const plan of list) if (planClear(plan)) return plan;
  return null;
}

// ------------------------------------------------------------------ 6. the walk
function runTurn(st, t, emit) {
  const len = turnLength(t.theta, t.R), n = max(4, Math.ceil(len / clamp(0.22 * t.R, TL.CP[0], TL.CP[1]))), psi0 = st.psi, w0 = st.w, d = new V3();
  const lean = (t.theta > 0 ? 1 : -1) * clamp(9 * DEG + 1150 * DEG / t.R, 0, 29 * DEG) * min(1, abs(t.theta) / (40 * DEG));
  const bulge = t.halfpipe ? 0.25 : t.kind === 'hairpin' ? 0.15 : 0, y0 = st.p.y, m = max(1, Math.ceil(len / n / TL.INT_DS));
  for (let k = 1; k <= n; k++) {
    for (let j = 0; j < m; j++) { dirOf(psi0 + t.theta * turnEase((k - 1 + (j + 0.5) / m) / n), 0, d); st.p.addScaledVector(d, len / n / m); }
    const u = k / n, e = smooth(min(1, min(u, 1 - u) / 0.34));
    st.psi = psi0 + t.theta * turnEase(u); st.s += len / n; if (t.rise) st.p.y = y0 + t.rise * smooth(u);
    emit({ pos: st.p.clone(), roll: st.roll + (t.halfpipe ? 0 : lean * e), width: w0 + bulge * e, profile: t.halfpipe ? 'halfpipe' : 'open', gap: false, rails: true, split: 0, lift: 0, psi: st.psi, phi: 0 });
  }
}
function runStraight(st, len, emit) {
  const n = max(1, Math.round(len / TL.CP[1])), d = dirOf(st.psi, 0);
  for (let k = 1; k <= n; k++) { st.p.addScaledVector(d, len / n); st.s += len / n; emit({ pos: st.p.clone(), roll: st.roll, width: st.w, profile: 'open', gap: false, rails: true, split: 0, lift: 0, psi: st.psi, phi: 0 }); }
}

/**
 * How the free metres of a side are shared out: `lead` before the start line and `run` after it (0 but on the start side),
 * then `gaps[k]` metres of straight before piece k; the last gap is what follows the last piece.
 */
function spread(s, rng) {
  const K = s.pieces.length, gaps = []; let free = room(s), lead = 0, run = 0;
  if (s.start) {
    const extra = K ? min(60, 0.25 * free) : min(80, 0.3 * free); lead = s.lead + extra; free -= extra;
    const more = K ? 0.4 * free : free; run = TL.START + more; free -= more;
  }
  if (!K) return { lead, run, gaps: [free] };
  const w = []; let tot = 0; for (let k = 0; k <= K; k++) { const x = k === 0 && s.start ? 0 : U(rng, 0.4, 1); w.push(x); tot += x; }
  for (let k = 0; k <= K; k++) gaps.push((k ? s.pieces[k - 1].post : 0) + (k < K ? s.pieces[k].pre : 0) + free * w[k] / tot);
  return { lead, run, gaps };
}

/** Walks a plan from the start line. Same result as the grammar's chain: { cps, inst, st, crossings }. */
export function runPlan(recipe, attempt, plan) {
  const rng = mulberry32(hash32(recipe.seed, attempt, plan.k, TL.STREAM_RAISE));
  const { sides, turns } = plan, n = sides.length, i0 = sides.findIndex((s) => s.start);
  // what every side holds, as chunk instances: { id, ops: [['s', metres] | ['t', turn] | ['p', primitive]] }
  const list = [], push = (id, ops, start) => { const it = { id, ops, start: !!start }; list.push(it); return it; };
  let carry = 0;                                  // a short straight that belongs to the turn after it
  const straight = (len, glue) => { if (len < 0.5) return; if (len >= TL.STRAIGHT_MIN && !glue) push('straight_sprint', [['s', len]]); else if (list.length && !list[list.length - 1].start) list[list.length - 1].ops.push(['s', len]); else carry += len; };
  let leadIn = 0;
  for (let q = 0; q < n; q++) {
    const s = sides[(i0 + q) % n], K = s.pieces.length, { lead, run, gaps } = s.spread || spread(s, rng), free = gaps[0];
    if (s.start) { leadIn = lead; push('straight_sprint', [['s', run]], true); }
    if (!K) { if (!s.start) { if (free >= TL.STRAIGHT_MIN) straight(free); else { list[list.length - 1].ops.push(['s', free / 2]); carry += free / 2; } } }
    else {
      for (let k = 0; k <= K; k++) {
        const len = gaps[k];
        // a recharge strip is a straight already: what lies beside it belongs to the turns
        const glue = (k > 0 && s.pieces[k - 1].p.id === 'overdrive_recharge_strip') || (k < K && s.pieces[k].p.id === 'overdrive_recharge_strip');
        if (k === K && (len < TL.STRAIGHT_MIN || glue)) carry += len; else straight(len, glue);
        if (k < K) for (const [id, prims] of s.pieces[k].p.parts) push(id, prims.map((p) => (p.arc ? ['t', p.arc] : ['p', p])));
      }
    }
    const t = s.b; const ops = carry > 0 ? [['s', carry], ['t', t]] : [['t', t]]; carry = 0;
    // a weave is one chicane, however many turns it has
    const last = list[list.length - 1]; if (t.kind === 'ess' && last.id === 's_chicane') last.ops.push(...ops); else push(TURN_ID(t), ops);
  }
  const st = newState(), cps = [{ pos: st.p.clone(), roll: 0, width: 1, profile: 'open', gap: false, rails: true, split: 0, lift: 0, psi: 0, phi: 0, s: 0, chunk: 0 }], inst = [];
  for (const it of list) {
    const idx = inst.length, s0 = st.s, emit = (cp) => { cp.chunk = idx; cp.s = st.s; cps.push(cp); };
    for (const [op, v] of it.ops) if (op === 's') runStraight(st, v, emit); else if (op === 't') runTurn(st, v, emit); else runPrimitive(st, v, emit);
    inst.push({ id: it.id, s0, s1: st.s, start: it.start });
  }
  const leadIdx = inst.length + 2;
  runStraight(st, leadIn, (cp) => { cp.chunk = leadIdx; cp.s = st.s; cps.push(cp); });
  cps.pop(); cps[0].chunk = leadIdx;              // the last point is the start line again
  // what the quadrature left open (centimetres), spread over the lap
  for (const c of cps) { c.pos.x -= st.p.x * c.s / st.s; c.pos.z -= st.p.z * c.s / st.s; }
  if (plan.v3) hillClock(cps, inst);
  const crossings = raise(cps, st, rng, recipe.tier, plan.v3);
  return { cps, inst, st, crossings, leadIn, plan };
}

// ------------------------------------------------------------------ 7. heights
/**
 * Version 3: `h` of a control point is its place on the hill profile. It runs like `s` but stands still inside a loop and a
 * spiral, so the hills neither bend a loop nor take from the room between the two decks of a spiral.
 */
function hillClock(cps, inst) {
  const hold = inst.filter((it) => WIDE.has(it.id)); let h = 0;
  for (let i = 0; i < cps.length; i++) {
    const s = cps[i].s, ds = i ? s - cps[i - 1].s : 0; let k = 1;
    for (const it of hold) if (s > it.s0 && s <= it.s1) k = 1 - smooth(min(1, min(s - it.s0, it.s1 - s) / TL3.HOLD));
    h += ds * k; cps[i].h = h;
  }
}
function raise(cps, st, rng, tier, v3) {
  const hOf = (c) => (v3 ? c.h : c.s), last = cps[cps.length - 1];
  const S = v3 ? last.h + st.s - last.s : st.s, dy = st.p.y, n = cps.length, y = new Float64Array(n), amp = (v3 ? TL3 : TL).HILLS[tier], wave = [];
  for (let k = 2; k <= 6; k++) wave.push([k, amp * U(rng, 0.35, 1) * 2.6 / (k + 0.6), U(rng, 0, TAU)]);
  for (let i = 0; i < n; i++) {
    const s = hOf(cps[i]), near = min(s, S - s), w = smooth(clamp((near - 120) / 500, 0, 1)); let h = 0;
    for (const [k, a, p] of wave) h += a * dsin(TAU * k * s / S + p);
    y[i] = cps[i].pos.y - dy * smooth(s / S) + h * w;
  }
  // crossings in plan, with the distance of each branch along the lap
  const X = [];
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const a = cps[i], b = cps[i + 1], c = cps[j], d = cps[(j + 1) % n], h = hit({ x: a.pos.x, y: a.pos.z }, { x: b.pos.x, y: b.pos.z }, { x: c.pos.x, y: c.pos.z }, { x: d.pos.x, y: d.pos.z });
    if (h) X.push({ i, j, u: h.u, v: h.v, sA: a.s + (b.s - a.s) * h.u, sB: c.s + ((j + 1 === n ? st.s : d.s) - c.s) * h.v, hA: hOf(a) + (hOf(b) - hOf(a)) * h.u, hB: hOf(c) + ((j + 1 === n ? S : hOf(d)) - hOf(c)) * h.v, over: 0 });
  }
  const at = (i, u) => y[i] + (y[(i + 1) % n] - y[i]) * u;
  const bump = (s0, h) => { for (let i = 0; i < n; i++) { let d = abs(hOf(cps[i]) - s0); d = min(d, S - d); if (d < TL.BUMP) y[i] += h * 0.5 * (1 + dcos(PI * d / TL.BUMP)); } };
  for (const x of X) x.over = at(x.i, x.u) >= at(x.j, x.v) ? 1 : -1;
  for (let pass = 0; pass < TL.RAISE_PASSES; pass++) for (const x of X) {
    const short = TL.CROSS_DY - x.over * (at(x.i, x.u) - at(x.j, x.v)); if (short <= 0) continue;
    bump(x.hA, x.over * short * 0.55); bump(x.hB, -x.over * short * 0.55);
  }
  const y0 = y[0]; for (let i = 0; i < n; i++) cps[i].pos.y = y[i] - y0;
  return X.map((x) => ({ sA: x.sA, sB: x.sB, over: x.over }));
}
