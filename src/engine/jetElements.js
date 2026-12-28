// src/engine/jetElements.js — what a jet race adds above the road (Stage 4): boost rings and aerial hazards, the
// heights at which the road's own obstacle rows reach a jet, and the per-step tests for all three.
//
// The elements of a track are planned from its seed and its frames (planJetElements). They are not part of the
// TrackDef: a car race never builds them and the catalog fixture does not cover them. A plane is one arc position that
// holds either one aerial hazard or one ring. Hazard planes keep the race's reaction spacing from each other and from
// the active obstacle rows of the road; rings keep clear of both. The planner uses exact arithmetic only (+ - * /,
// floor, min, max), so a plan is the same on every JavaScript engine.

import { RACE_EVENTS, JET_DIMENSIONS, AERIAL_KINDS } from '../contracts.js';
import { mulberry32, hash32, clamp } from './prng.js';
import { blockedIntervals, nextRowAfter, rowAfter, MIN_SPACING, O } from './obstacles.js';
import { giveBoost } from './carPhysics.js';
import { addFlow } from './flowEnergy.js';
import { planGates, validateGates, initGate } from './jetGates.js';
import { TUNING } from './tuning.js';

const J = TUNING.jet, FL = TUNING.flow, EV = RACE_EVENTS;
const TAU = 2 * Math.PI;

export const JE = Object.freeze({
  STREAM: 0x4A455453,
  // rings
  RING_RADIUS: 5.5,              // m: the drawn ring
  RING_PASS: 4.6,                // m: the jet's centre must pass within this of the ring's centre
  RING_REACH_MIN: 1.5,           // m: no ring where the soft corridor is less than RING_RADIUS + this to a side
  RING_CHARGE: 15, RING_BOOST: Object.freeze({ power: 0.15, time: 1.0 }), W_RING: 0.6,
  RING_Y: Object.freeze([8, 38]), RING_SPACING: Object.freeze([230, 330]), RING_CLEAR: 70, RING_HEADROOM: 7,
  RING_GATE: 110,                // m to a gate of the route: a ring is a detour the jet comes back from
  RING_STEP_U: 0.45, RING_STEP_Y: 11, RING_U_MAX: 0.6, RING_TURN_K: 1 / 300,
  RING_DENSE_CHUNK: 'inverted_sky_rings', RING_DENSE_SPACING: Object.freeze([110, 150]),   // the chunk that is a ring run
  // aerial hazards
  CLEAR_AFTER_START: 260, CLEAR_BEFORE_START: 150, MAX_K: 1 / 140,
  TIER_SPACING: Object.freeze([620, 500, 400, 320]),   // metres between hazard planes of the air, by tier
  TIER_KIND_W: Object.freeze([                         // weights of AERIAL_KINDS by tier
    [3, 2, 1, 0], [2.5, 2, 1.5, 0.6], [2, 2, 2, 1.2], [1.5, 2, 2.2, 1.8],
  ]),
  NET_CUTS: Object.freeze([15, 19, 23]),               // sky_net: blocks everything above this height
  CURTAIN_HALF: 0.3,                                   // drone_curtain: half-width as a share of the corridor half-width
  CURTAIN_AT: 0.62,                                    // its centre, for lane -1 and 1
  BLOCK_HALF_U: 0.34, BLOCK_HALF_Y: 8, BLOCK_Y: Object.freeze([13, 25, 37]),
  SHUTTER_MID: 25, SHUTTER_AMP: 14, SHUTTER_HALF: 4.5, SHUTTER_FREQ: 0.3,
  DEBRIS_CHUNK: 'orbital_debris_field', DEBRIS_KIND_W: Object.freeze([0, 1, 3, 0]),        // the chunk whose hazards stand at the race's reaction spacing
  MIN_WINDOW: Object.freeze([10, 7]),                  // fairness: a free window at least this wide and this tall, always
  HIT_HALF: 1.5,                                       // half-width a jet is tested with against a hazard (forgiving)
  NEAR: 2.2,                                           // a pass within this of a hazard is a near miss
});

// ------------------------------------------------------------------------------------------------ shapes
/**
 * The blocked box of one aerial hazard at race time `time`, for a corridor of soft half-width xs: writes
 * [x0, x1, y0, y1] into out and returns the number of boxes (always 1).
 */
export function aerialBox(def, xs, time, out) {
  switch (def.kind) {
    case 'sky_net': out[0] = -Infinity; out[1] = Infinity; out[2] = def.y; out[3] = Infinity; return 1;
    case 'drone_curtain': { const c = def.lane * JE.CURTAIN_AT * xs, h = JE.CURTAIN_HALF * xs; out[0] = c - h; out[1] = c + h; out[2] = -Infinity; out[3] = Infinity; return 1; }
    case 'debris_block': { const c = def.lane * JE.CURTAIN_AT * xs, h = JE.BLOCK_HALF_U * xs; out[0] = c - h; out[1] = c + h; out[2] = def.y - JE.BLOCK_HALF_Y; out[3] = def.y + JE.BLOCK_HALF_Y; return 1; }
    case 'shutter': { const c = JE.SHUTTER_MID + JE.SHUTTER_AMP * Math.sin(TAU * (def.frequency * time + def.phaseOffset)); out[0] = -Infinity; out[1] = Infinity; out[2] = c - JE.SHUTTER_HALF; out[3] = c + JE.SHUTTER_HALF; return 1; }
    default: return 0;
  }
}

// ------------------------------------------------------------------------------------------------ planner
/**
 * Rings and aerial hazards of a track for a race whose obstacle rows are `rows` (tk.rows) at spacing floor
 * `minSpacing`. `jt` is tk.jet (prepJet). Returns { rings, hazards, planes, cursor, gates, gateCursor }: planes is every
 * ring and hazard as { s, i, ring, hazard } sorted by s; cursor = { rows: planes, L } is what nextRowAfter and rowAfter
 * take. The gates of the route (jetGates.js) have a cursor of their own.
 */
export function planJetElements(track, rows, jt, minSpacing = MIN_SPACING) {
  const N = track.frames.length, L = track.length, ds = L / N, f = track.frames;
  const F = Math.max(minSpacing, MIN_SPACING), tier = clamp(track.recipe ? track.recipe.tier : 1, 0, 3);
  const rng = mulberry32(hash32(track.recipe ? track.recipe.seed : 0, JE.STREAM));
  const cyc = (a, b) => { const d = Math.abs(a - b) % L; return Math.min(d, L - d); };
  const full = (i) => jt.yh[i] >= J.Y_MAX - 1e-9 && jt.xs[i] >= J.X_RATIO * f[i].width - 1e-9;
  const pick = (w) => { let tot = 0; for (const x of w) tot += x; let u = rng() * tot; for (let k = 0; k < w.length; k++) { u -= w[k]; if (u < 0) return k; } return w.length - 1; };

  // aerial hazards: one pass along the lap, a plane wherever the spacing and the eligibility allow
  const hazards = [], hazardS = rows.map((r) => r.s);
  const spacing = Math.max(JE.TIER_SPACING[tier], F);
  let last = -Infinity;
  for (let i = 0; i < N; i++) {
    const s = i * ds, fr = f[i];
    if (s < JE.CLEAR_AFTER_START || s > L - JE.CLEAR_BEFORE_START) continue;
    if (fr.profileType !== 'open' || fr.isGap || !full(i) || Math.abs(fr.curveLat) > JE.MAX_K) continue;
    if (track.chunks[fr.chunkIndex].hazardFree) continue;
    const debris = track.chunks[fr.chunkIndex].chunkId === JE.DEBRIS_CHUNK;
    if (s - last < (debris ? F : spacing)) continue;
    let ok = true; for (const hs of hazardS) if (cyc(hs, s) < F - O.TIE_EPS) { ok = false; break; }
    if (!ok) continue;
    const kind = AERIAL_KINDS[pick(debris ? JE.DEBRIS_KIND_W : JE.TIER_KIND_W[tier])];
    const def = { id: hazards.length, t: i / N, kind, lane: 0, y: 0, frequency: 0, phaseOffset: 0 };
    if (kind === 'sky_net') def.y = JE.NET_CUTS[Math.min(2, Math.floor(rng() * 3))];
    else if (kind === 'drone_curtain') def.lane = Math.min(2, Math.floor(rng() * 3)) - 1;
    else if (kind === 'debris_block') { def.lane = Math.min(2, Math.floor(rng() * 3)) - 1; def.y = JE.BLOCK_Y[Math.min(2, Math.floor(rng() * 3))]; }
    else { def.frequency = JE.SHUTTER_FREQ; def.phaseOffset = Math.floor(rng() * 16) / 16; }
    hazards.push(def); hazardS.push(s); last = s;
  }

  const gates = planGates(track, jt, rows, hazards, F);

  // rings: a chain that wanders through the corridor, clear of every hazard plane and every gate
  const rings = [];
  let sNext = 180 + rng() * 80, u = 0, y = 14;
  while (sNext < L - 60) {
    const i = Math.min(N - 1, Math.round(sNext / ds)), s = i * ds, fr = f[i];
    const reach = jt.xs[i] - JE.RING_RADIUS;     // a ring stays whole inside the soft corridor
    let ok = fr.profileType !== 'tunnel' && jt.yh[i] >= JE.RING_Y[0] + 2 * JE.RING_HEADROOM && reach >= JE.RING_REACH_MIN;
    if (ok) for (const hs of hazardS) if (cyc(hs, s) < JE.RING_CLEAR) { ok = false; break; }
    if (ok) for (const g of gates) if (cyc(g.s, s) < JE.RING_GATE) { ok = false; break; }
    if (!ok) { sNext += 40; continue; }
    u = clamp(u + (rng() * 2 - 1) * JE.RING_STEP_U, -JE.RING_U_MAX, JE.RING_U_MAX);
    y = clamp(y + (rng() * 2 - 1) * JE.RING_STEP_Y, JE.RING_Y[0], Math.min(JE.RING_Y[1], jt.yh[i] - JE.RING_HEADROOM));
    // in a turn a ring sits on the inside half of the corridor, where the racing line is
    const turn = fr.curveLat > JE.RING_TURN_K ? 1 : fr.curveLat < -JE.RING_TURN_K ? -1 : 0;
    rings.push({ id: rings.length, t: i / N, x: clamp((turn !== 0 ? turn * Math.abs(u) : u) * jt.xs[i], -reach, reach), y });
    const gapR = track.chunks[fr.chunkIndex].chunkId === JE.RING_DENSE_CHUNK ? JE.RING_DENSE_SPACING : JE.RING_SPACING;
    sNext = s + gapR[0] + rng() * (gapR[1] - gapR[0]);
  }

  const planes = [];
  for (const h of hazards) { const i = Math.round(h.t * N) % N; planes.push({ s: i * ds, i, ring: null, hazard: h }); }
  for (const r of rings) { const i = Math.round(r.t * N) % N; planes.push({ s: i * ds, i, ring: r, hazard: null }); }
  planes.sort((a, b) => a.s - b.s || (a.ring ? 1 : 0) - (b.ring ? 1 : 0));
  return { rings, hazards, planes, cursor: { rows: planes, L }, gates, gateCursor: { rows: gates, L } };
}

/**
 * Problems of a plan (empty when it is fair): every hazard plane at least minSpacing from every other hazard plane and
 * from every active row of the road, a free window of MIN_WINDOW at 64 moments of every hazard's cycle, every ring
 * inside the corridor between RING_Y and clear of the hazard planes and the gates, and the rules of the gates.
 */
export function validateJetElements(track, rows, jt, el, minSpacing = MIN_SPACING) {
  const problems = validateGates(track, jt, rows, el.hazards, Math.max(minSpacing, MIN_SPACING), el.gates), L = track.length, N = track.frames.length, ds = L / N, F = Math.max(minSpacing, MIN_SPACING), box = [0, 0, 0, 0];
  const cyc = (a, b) => { const d = Math.abs(a - b) % L; return Math.min(d, L - d); };
  const hs = el.planes.filter((p) => p.hazard).map((p) => p.s);
  for (let a = 0; a < hs.length; a++) {
    for (let b = a + 1; b < hs.length; b++) if (cyc(hs[a], hs[b]) < F - O.TIE_EPS) problems.push(`hazard planes at ${hs[a].toFixed(0)} and ${hs[b].toFixed(0)} are closer than ${F.toFixed(0)} m`);
    for (const r of rows) if (cyc(hs[a], r.s) < F - O.TIE_EPS) problems.push(`hazard plane at ${hs[a].toFixed(0)} is closer than ${F.toFixed(0)} m to the row at ${r.s.toFixed(0)}`);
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
      if (Math.abs(r.x) + JE.RING_RADIUS > jt.xs[p.i] || r.y < JE.RING_Y[0] || r.y > JE.RING_Y[1] || r.y + JE.RING_RADIUS > jt.yh[p.i]) problems.push(`ring ${r.id} is outside the corridor`);
      for (const s of hs) if (cyc(s, p.s) < JE.RING_CLEAR - ds) problems.push(`ring ${r.id} is within ${JE.RING_CLEAR} m of a hazard plane`);
      for (const g of el.gates) if (cyc(g.s, p.s) < JE.RING_GATE - ds) problems.push(`ring ${r.id} is within ${JE.RING_GATE} m of a gate`);
    }
  }
  return problems;
}

// ------------------------------------------------------------------------------------------------ the step
const iv = [0, 0, 0, 0], box = [0, 0, 0, 0];
const HALF_Y = JET_DIMENSIONS.halfHeight;

/**
 * The obstacle of a road row that a body of half-width hx and half-height hy at (x, y) hits at `time`, or null; `near`
 * receives the smallest clearance. A row obstacle reaches up to OBS_HEIGHT of its kind.
 */
export function jetRowHit(row, time, x, y, hx, hy, near) {
  near.d = Infinity; near.kind = '';
  for (let d = 0; d < row.byLane.length; d++) {
    const def = row.byLane[d], top = J.OBS_HEIGHT[def.kind], m = blockedIntervals(def, row.W, time, iv);
    const over = y - hy - top;                                       // > 0: above the obstacle
    for (let k = 0; k < m; k++) {
      const lo = iv[2 * k], hi = iv[2 * k + 1];
      const side = Math.max(lo - (x + hx), x - hx - hi);             // > 0: beside it
      if (side < 0 && over < 0) return def;
      const cl = Math.max(side, over);
      if (cl < near.d) { near.d = cl; near.kind = def.kind; }
    }
  }
  return null;
}

/** True when a body of half-width hx and half-height hy at (x, y) is inside the blocked box of an aerial hazard. */
export function jetHazardHit(def, xs, time, x, y, hx, hy, near) {
  aerialBox(def, xs, time, box);
  const side = Math.max(box[0] - (x + hx), x - hx - box[1]);
  const vert = Math.max(box[2] - (y + hy), y - hy - box[3]);
  near.d = Math.max(side, vert); near.kind = def.kind;
  return side < 0 && vert < 0;
}

const NEAR = { d: Infinity, kind: '' };

/**
 * Rows of the road, aerial hazards and rings for every jet, once per step (race.js, in place of the car's row test).
 * `hit(race, racer, kind)` is combat.applyHeavyHit, handed in so that this module stays below combat.js.
 */
export function jetElementsStep(race, hit) {
  const { racers, aux, tk, env } = race, jt = tk.jet, el = race.jetElements, time = env.time, P = el.cursor;
  for (let id = 0; id < racers.length; id++) {
    const c = racers[id], a = aux[id], j = a.jet;
    if (c.respawnTimer > 0 || c.finished || c.isGhost) continue;
    // the road's rows
    if (tk.rows.length && a.s >= a.nextRowS) {
      const row = tk.rows[a.nextRowK];
      const nx = rowAfter(tk, a.nextRowK, a.nextRowS); a.nextRowK = nx.k; a.nextRowS = nx.s;
      const def = jetRowHit(row, time, c.x, c.y, JE.HIT_HALF, HALF_Y, NEAR);
      if (def) hit(race, c, def.kind, -1);
      else if (c.speed >= FL.NEAR_MISS_V_MIN && NEAR.d < JE.NEAR) { env.emit(EV.NEAR_MISS, id, Math.max(0, NEAR.d), NEAR.kind, -1); addFlow(c, a, env, FL.W_NEAR_MISS); }
    }
    // planes of the air
    while (el.planes.length && a.s >= j.nextPlaneS) {
      const p = el.planes[j.nextPlaneK];
      const nx = rowAfter(P, j.nextPlaneK, j.nextPlaneS); j.nextPlaneK = nx.k; j.nextPlaneS = nx.s;
      if (p.ring) {
        const dx = c.x - p.ring.x, dy = c.y - p.ring.y;
        if (dx * dx + dy * dy <= JE.RING_PASS * JE.RING_PASS) {
          c.capacitor = Math.min(a.spec.capacitorMax, c.capacitor + JE.RING_CHARGE);
          giveBoost(c, env, JE.RING_BOOST.power, JE.RING_BOOST.time, 'ring');
          addFlow(c, a, env, JE.W_RING);
          env.emit(EV.RING, id, p.ring.id, '', -1);
        }
      } else if (jetHazardHit(p.hazard, jt.xs[p.i], time, c.x, c.y, JE.HIT_HALF, HALF_Y, NEAR)) hit(race, c, p.hazard.kind, -1);
      else if (c.speed >= FL.NEAR_MISS_V_MIN && NEAR.d < JE.NEAR) { env.emit(EV.NEAR_MISS, id, Math.max(0, NEAR.d), NEAR.kind, -1); addFlow(c, a, env, FL.W_NEAR_MISS); }
      if (nx.k === 0 && el.planes.length === 1) break;
    }
  }
}

/** Start tracking the planes of the air for a jet at arc position aux.s (race start, respawn). */
export function initJetPlanes(race, id) {
  const a = race.aux[id], r = nextRowAfter(race.jetElements.cursor, a.s);
  a.jet.nextPlaneK = r.k; a.jet.nextPlaneS = r.s;
  initGate(race, id);
}
