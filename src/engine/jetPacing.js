// src/engine/jetPacing.js — what a jet race puts in the air, and when: the pacing of gates, hazards and rings.
//
//   planJetElements(track, rows, jt, F)              -> { gates, hazards, rings, rows, planes, cursor, gateCursor }. Pure
//   validateJetElements(track, jt, el, F)            -> the rules a plan breaks (empty when it is fair)
//   routeAt(leg, s, out)                             the route between two gates: out.x, out.y at arc position s
//
// The route comes first (jetGates.js), then the lap is read as legs, from gate to gate, four to six seconds each, and each
// leg does one thing: a DODGE (a hazard, on harder tiers two, most of them standing on the route itself), a LINE of rings
// that starts at one gate and leads into the next, or a REST. The road's own rows give way to all of it: a row stays where
// the route passes over it. Before this every kind was scattered over the lap on its own: rings led nowhere, 6 obstacles
// in 10 of the air and 9 in 10 of the road stood where nobody flew, and the hardest jet courses had the fewest.
//
// Exact arithmetic only (+ - * /, floor, min, max), so a plan is the same on every JavaScript engine. F is the race's
// spacing floor (1.35 s of the design speed): every distance along the lap grows with it.
import { JET_DIMENSIONS, AERIAL_KINDS } from '../contracts.js';
import { mulberry32, hash32, clamp } from './prng.js';
import { MIN_SPACING, O } from './obstacles.js';
import { JE, aerialBox } from './jetElements.js';
import { GATE, planGates, validateGates } from './jetGates.js';
import { TUNING } from './tuning.js';

const J = TUNING.jet, HALF_Y = JET_DIMENSIONS.halfHeight;
const tierOf = (track) => clamp(track.recipe ? track.recipe.tier : 1, 0, 3);

export const PACE = Object.freeze({
  LEG_MAX: 900, LEG: 500,                              // m: a stretch without room for a gate is read as legs of about LEG
  // by tier
  DODGE: Object.freeze([0.45, 0.55, 0.65, 0.8]),       // the share of the legs with something to dodge
  ON_ROUTE: Object.freeze([0.65, 0.8, 0.9, 1]),        // ... and of the hazards that stand on the route, not beside it
  DOUBLE: Object.freeze([0, 0.15, 0.35, 0.6]),         // ... and of the dodges with a second hazard, where the leg is long enough
  RINGS: Object.freeze([3, 3, 4, 4]),                  // rings in a line
  SWING: Object.freeze([2, 4, 7, 9]),                  // m a line swings out to the side on its way
  REST: Object.freeze([3, 4, 5, 6]),                   // every so many legs without a dodge: nothing at all
  CREDIT: 1.6,                                         // legs that cannot hold a hazard are made up for later, this many at most
  RING_STEP: 82, RING_AFTER: 110,                      // m from ring to ring, at least; the first after a gate
  // the reach rule of a dodge: from the middle of the gate before it to the free side of the hazard and on to the middle of
  // the next gate, at V (faster than a jet flies without a boost), with a moment to react before it and a shorter one after
  V: 125, REACT: 0.5, REACT_BACK: 0.25, MARGIN: 1.5,
});

const cycOf = (L) => (a, b) => { const d = Math.abs(a - b) % L; return Math.min(d, L - d); };

// ------------------------------------------------------------------------------------------------ the legs
/** The legs of a lap: { s0, x0, y0, s1, x1, y1 }; s1 may pass the finish line. */
export function legsOf(gates, L, q = 1) {
  if (!gates.length) return [];
  const legs = [];
  gates.forEach((g, k) => {
    const n = gates[(k + 1) % gates.length], s1 = n.s > g.s ? n.s : n.s + L, D = s1 - g.s, parts = D > q * PACE.LEG_MAX ? Math.round(D / (q * PACE.LEG)) : 1;
    const whole = { s0: g.s, x0: g.x, y0: g.y, s1, x1: n.x, y1: n.y }, a = { x: g.x, y: g.y }, b = { x: 0, y: 0 };
    for (let p = 0; p < parts; p++) {
      const e = g.s + (D * (p + 1)) / parts;
      if (p + 1 < parts) routeAt(whole, e, b); else { b.x = n.x; b.y = n.y; }
      legs.push({ s0: g.s + (D * p) / parts, x0: a.x, y0: a.y, s1: e, x1: b.x, y1: b.y });
      a.x = b.x; a.y = b.y;
    }
  });
  return legs;
}

/** The route at arc position s of a leg: from one end to the other, leaving and arriving straight. */
export function routeAt(leg, s, out) {
  const u = clamp((s - leg.s0) / (leg.s1 - leg.s0), 0, 1), e = u * u * (3 - 2 * u);
  out.x = leg.x0 + (leg.x1 - leg.x0) * e; out.y = leg.y0 + (leg.y1 - leg.y0) * e;
  return out;
}

// ------------------------------------------------------------------------------------------------ dodges
const box = [0, 0, 0, 0], P = { x: 0, y: 0 };
/** The box a jet's centre has to stay out of, with MARGIN to spare. A shutter is taken where it stands in the way most. */
function shut(def, xs, y) {
  aerialBox(def, xs, 0, box);
  if (def.kind === 'shutter') { const c = clamp(y, JE.SHUTTER_MID - JE.SHUTTER_AMP, JE.SHUTTER_MID + JE.SHUTTER_AMP); box[2] = c - JE.SHUTTER_HALF; box[3] = c + JE.SHUTTER_HALF; }
  const mx = JE.HIT_HALF + PACE.MARGIN, my = HALF_Y + PACE.MARGIN;
  box[0] -= mx; box[1] += mx; box[2] -= my; box[3] += my;
}
/**
 * The shortest way round a hazard for a jet that comes from (xa, ya) with ta seconds and goes on to (xb, yb) with tb, near
 * the route at (x, y): the free point, or null when none is within reach on both sides.
 */
export function wayRound(def, xs, yh, x, y, xa, ya, ta, xb, yb, tb) {
  shut(def, xs, y);
  if (x <= box[0] || x >= box[1] || y <= box[2] || y >= box[3]) return { x, y, free: true };
  let best = null, least = Infinity;
  for (let k = 0; k < 4; k++) {
    const fx = k === 0 ? box[0] : k === 1 ? box[1] : x, fy = k === 2 ? box[2] : k === 3 ? box[3] : y;
    if (k < 2 ? Math.abs(fx) > xs - 1 : fy < 4 || fy > yh - 2) continue;
    if (Math.abs(fx - xa) > GATE.REACH_X * ta || Math.abs(xb - fx) > GATE.REACH_X * tb || Math.abs(fy - ya) > GATE.REACH_Y * ta || Math.abs(yb - fy) > GATE.REACH_Y * tb) continue;
    const t = Math.max(Math.abs(fx - x) / GATE.REACH_X, Math.abs(fy - y) / GATE.REACH_Y);
    if (t < least) { least = t; best = { x: fx, y: fy, free: false }; }
  }
  return best;
}
const before = (d) => Math.max(0, d / PACE.V - PACE.REACT), after = (d) => Math.max(0, d / PACE.V - PACE.REACT_BACK);

/** The forms a hazard of `kind` can take, the one nearest to the route first. */
function forms(kind, x, y, xs) {
  const near = (list, d) => list.slice().sort((a, b) => d(a) - d(b)), at = (l) => l * JE.CURTAIN_AT * xs;
  if (kind === 'sky_net') return JE.NET_CUTS.slice().reverse().map((cut) => ({ kind, lane: 0, y: cut }));
  if (kind === 'drone_curtain') return near([-1, 0, 1], (l) => Math.abs(x - at(l))).map((lane) => ({ kind, lane, y: 0 }));
  if (kind === 'debris_block') return near([-1, 0, 1].flatMap((lane) => JE.BLOCK_Y.map((h) => ({ kind, lane, y: h }))), (f) => Math.abs(x - at(f.lane)) + Math.abs(y - f.y));
  return [{ kind, lane: 0, y: 0 }];
}

// ------------------------------------------------------------------------------------------------ planner
/**
 * Everything a jet race adds to a track, for a race whose obstacle rows would be `rows` (prepRows) at spacing floor
 * `minSpacing`. `jt` is tk.jet (prepJet). `rows` of the result are the ones the race keeps. planes is every ring and
 * hazard as { s, i, ring, hazard } sorted by s; cursor = { rows: planes, L } is what nextRowAfter and rowAfter take. The
 * gates have a cursor of their own.
 */
export function planJetElements(track, rows, jt, minSpacing = MIN_SPACING) {
  const N = track.frames.length, L = track.length, ds = L / N, f = track.frames, F = Math.max(minSpacing, MIN_SPACING), q = Math.max(1, F / GATE.F0), tier = tierOf(track);
  const rng = mulberry32(hash32(track.recipe ? track.recipe.seed : 0, JE.STREAM)), cyc = cycOf(L);
  const idx = (s) => { const i = Math.round(s / ds) % N; return i < 0 ? i + N : i; };
  const chunkId = (i) => track.chunks[f[i].chunkIndex].chunkId;
  const pick = (w) => { let tot = 0; for (const x of w) tot += x; let u = rng() * tot; for (let k = 0; k < w.length; k++) { u -= w[k]; if (u < 0) return k; } return w.length - 1; };
  const gates = planGates(track, jt, F), legs = legsOf(gates, L, q), hazards = [], rings = [], lines = [];
  // the player's own rules (roadOptions.js): fewer or more obstacles
  const share = PACE.DODGE[tier] * (track.options ? track.options.obstacles : 1);

  /** May a hazard stand at frame i? Open, straight enough, the full corridor, and room to every other hazard and gate. */
  const holds = (i) => {
    const fr = f[i], s = i * ds;
    if (s < JE.CLEAR_AFTER_START || s > L - JE.CLEAR_BEFORE_START) return false;
    if (fr.profileType !== 'open' || fr.isGap || jt.yh[i] < J.Y_MAX - 1e-9 || jt.xs[i] < J.X_RATIO * fr.width - 1e-9 || Math.abs(fr.curveLat) > JE.MAX_K) return false;
    if (track.chunks[fr.chunkIndex].hazardFree) return false;
    for (const h of hazards) if (cyc(h.t * L, s) < F - O.TIE_EPS) return false;
    for (const g of gates) if (cyc(g.s, s) < q * GATE.CLEAR_AIR) return false;
    return true;
  };
  /** Puts a hazard into the leg, as near to arc position `want` as one may stand; returns the way round it, or null. */
  const dodge = (leg, want, on) => {
    let i = -1;
    for (let k = 0, n = Math.floor((leg.s1 - leg.s0) / (2 * ds)); k <= n && i < 0; k++) {
      if (want + k * ds < leg.s1 && holds(idx(want + k * ds))) i = idx(want + k * ds);
      else if (want - k * ds > leg.s0 && holds(idx(want - k * ds))) i = idx(want - k * ds);
    }
    if (i < 0) return null;
    let s = i * ds; if (s < leg.s0) s += L;
    routeAt(leg, s, P);
    const x = P.x, y = P.y, xs = jt.xs[i], ta = before((s - leg.s0) / q), tb = after((leg.s1 - s) / q);
    const first = pick(chunkId(i) === JE.DEBRIS_CHUNK ? JE.DEBRIS_KIND_W : JE.TIER_KIND_W[tier]), phase = Math.floor(rng() * 16) / 16;
    let spare = null;
    for (let k = 0; k < AERIAL_KINDS.length; k++) for (const form of forms(AERIAL_KINDS[(first + k) % AERIAL_KINDS.length], x, y, xs)) {
      const way = wayRound(form, xs, jt.yh[i], x, y, leg.x0, leg.y0, ta, leg.x1, leg.y1, tb);
      if (way && way.free !== on) return put(form, way);
      if (way && !spare) spare = { form, way };
    }
    return spare ? put(spare.form, spare.way) : null;
    function put(form, way) {
      const dyn = form.kind === 'shutter';
      hazards.push({ id: hazards.length, t: i / N, kind: form.kind, lane: form.lane, y: form.y, frequency: dyn ? JE.SHUTTER_FREQ : 0, phaseOffset: dyn ? phase : 0 });
      return { s0: s, x0: way.x, y0: way.y, s1: leg.s1, x1: leg.x1, y1: leg.y1 };
    }
  };
  /** May a ring stand at frame i? */
  const ringAt = (i) => f[i].profileType !== 'tunnel' && jt.yh[i] >= JE.RING_Y[0] + 2 * JE.RING_HEADROOM && jt.xs[i] - JE.RING_RADIUS >= JE.RING_REACH_MIN
    && gates.every((g) => cyc(g.s, i * ds) >= q * JE.RING_GATE) && hazards.every((h) => cyc(h.t * L, i * ds) >= JE.RING_CLEAR);
  /** Lays a line of up to n rings that ends in front of the leg's end. */
  const line = (leg, n, swing) => {
    const from = leg.s0 + q * PACE.RING_AFTER, to = leg.s1 - q * JE.RING_GATE, step = q * PACE.RING_STEP;
    const count = Math.min(n, 1 + Math.floor((to - from) / step + 1e-9)), at = [];
    for (let k = 0; k < count; k++) { const s = to - (count - 1 - k) * step, i = idx(s); if (s % L > 60 && s % L < L - 40 && ringAt(i)) at.push({ i, s }); }
    if (at.length < 2) return 0;
    const id = lines.length; lines.push(at.length);
    for (const { i, s } of at) {
      routeAt(leg, s, P);
      const u = (s - leg.s0) / (leg.s1 - leg.s0), reach = jt.xs[i] - JE.RING_RADIUS;
      rings.push({ id: 0, t: i / N, x: clamp(P.x + swing * 4 * u * (1 - u), -reach, reach), y: clamp(P.y, JE.RING_Y[0], Math.min(JE.RING_Y[1], jt.yh[i] - JE.RING_HEADROOM)), line: id });
    }
    return at.length;
  };

  let credit = rng(), calm = 0;
  for (const leg of legs) {
    const D = leg.s1 - leg.s0, u = rng(), v = rng(), w = rng(), mid = idx(leg.s0 + D / 2), debris = chunkId(mid) === JE.DEBRIS_CHUNK, dense = chunkId(mid) === JE.RING_DENSE_CHUNK;
    credit = Math.min(PACE.CREDIT, credit + share);
    if (share > 0 && (credit >= 1 || debris) && !dense && leg.s1 <= L) {        // not on the way from the grid to the first gate
      const two = debris || v < PACE.DOUBLE[tier];
      let way = dodge(leg, leg.s0 + D * (two ? 0.36 : 0.44 + 0.12 * u), rng() < PACE.ON_ROUTE[tier]);
      if (way) {
        credit -= 1;
        if (two && way.s1 - way.s0 > F + q * GATE.CLEAR_AIR) dodge(way, way.s0 + F + ds, rng() < PACE.ON_ROUTE[tier]);
        continue;
      }
    }
    const rest = calm >= PACE.REST[tier] - 1 && !dense && leg.s1 <= L;
    calm = !rest && line(leg, dense ? 99 : PACE.RINGS[tier], (w < 0.5 ? -1 : 1) * PACE.SWING[tier]) ? calm + 1 : 0;       // a leg with no room for rings was the rest
  }
  rings.sort((a, b) => a.t - b.t).forEach((r, k) => { r.id = k; });

  // the rows of the road that stay: out of the way of the gates, the hazards and the rings, and under the route
  const kept = rows.filter((r) => {
    let top = 0; for (const d of r.defs) top = Math.max(top, J.OBS_HEIGHT[d.kind]);
    const along = (l) => (r.s < l.s0 ? r.s + L : r.s), leg = legs.find((l) => along(l) < l.s1);
    if (leg && routeAt(leg, along(leg), P).y - HALF_Y - 2 < top) return false;
    return gates.every((g) => cyc(g.s, r.s) >= q * GATE.CLEAR_ROW) && hazards.every((h) => cyc(h.t * L, r.s) >= F - O.TIE_EPS)
      && rings.every((g) => cyc(g.t * L, r.s) >= JE.RING_CLEAR || g.y - JE.RING_RADIUS > top);
  });

  const planes = [];
  for (const h of hazards) { const i = Math.round(h.t * N) % N; planes.push({ s: i * ds, i, ring: null, hazard: h }); }
  for (const r of rings) { const i = Math.round(r.t * N) % N; planes.push({ s: i * ds, i, ring: r, hazard: null }); }
  planes.sort((a, b) => a.s - b.s || (a.ring ? 1 : 0) - (b.ring ? 1 : 0));
  return { rings, lines, hazards, planes, cursor: { rows: planes, L }, gates, gateCursor: { rows: gates, L }, rows: kept };
}

/**
 * Problems of a plan (empty when it is fair): every hazard plane at least minSpacing from every other hazard plane and
 * from every row of the road that stays, a free window of MIN_WINDOW at 64 moments of every hazard's cycle, every ring
 * inside the corridor between RING_Y and clear of the hazard planes and the gates, and the rules of the gates.
 */
export function validateJetElements(track, jt, el, minSpacing = MIN_SPACING) {
  const F = Math.max(minSpacing, MIN_SPACING), problems = validateGates(track, jt, el.rows, el.hazards, F, el.gates), L = track.length, N = track.frames.length, ds = L / N, cyc = cycOf(L);
  const hs = el.planes.filter((p) => p.hazard).map((p) => p.s);
  for (let a = 0; a < hs.length; a++) {
    for (let b = a + 1; b < hs.length; b++) if (cyc(hs[a], hs[b]) < F - O.TIE_EPS) problems.push(`hazard planes at ${hs[a].toFixed(0)} and ${hs[b].toFixed(0)} are closer than ${F.toFixed(0)} m`);
    for (const r of el.rows) if (cyc(hs[a], r.s) < F - O.TIE_EPS) problems.push(`hazard plane at ${hs[a].toFixed(0)} is closer than ${F.toFixed(0)} m to the row at ${r.s.toFixed(0)}`);
  }
  for (const p of el.planes) {
    if (p.hazard) {
      const xs = jt.xs[p.i], yh = jt.yh[p.i], dyn = p.hazard.frequency > 0;
      for (let k = 0; k < (dyn ? 64 : 1); k++) {
        aerialBox(p.hazard, xs, dyn ? k / (64 * p.hazard.frequency) : 0, box);
        const wx = Math.max(box[0] + xs, xs - box[1], 0), wy = Math.max(box[2] - J.Y_MIN, yh - box[3], 0);
        const fullX = box[0] <= -xs && box[1] >= xs, fullY = box[2] <= J.Y_MIN && box[3] >= yh;
        const ok = fullX ? wy >= JE.MIN_WINDOW[1] : fullY ? wx >= JE.MIN_WINDOW[0] : (wx >= JE.MIN_WINDOW[0] || wy >= JE.MIN_WINDOW[1]);
        if (!ok) { problems.push(`hazard ${p.hazard.id} (${p.hazard.kind}) leaves no window`); break; }
      }
    } else {
      const r = p.ring;
      if (Math.abs(r.x) + JE.RING_RADIUS > jt.xs[p.i] + 1e-9 || r.y < JE.RING_Y[0] || r.y > JE.RING_Y[1] || r.y + JE.RING_RADIUS > jt.yh[p.i]) problems.push(`ring ${r.id} is outside the corridor`);
      for (const s of hs) if (cyc(s, p.s) < JE.RING_CLEAR - ds) problems.push(`ring ${r.id} is within ${JE.RING_CLEAR} m of a hazard plane`);
      for (const g of el.gates) if (cyc(g.s, p.s) < JE.RING_GATE - ds) problems.push(`ring ${r.id} is within ${JE.RING_GATE} m of a gate`);
    }
  }
  return problems;
}
