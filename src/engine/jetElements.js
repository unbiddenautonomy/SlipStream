// src/engine/jetElements.js — what a jet race adds above the road (Stage 4): boost rings and aerial hazards, the
// heights at which the road's own obstacle rows reach a jet, and the per-step tests for all three.
//
// The elements of a track are planned from its seed and its frames (jetPacing.js, planJetElements). They are not part of
// the TrackDef: a car race never builds them and the catalog fixture does not cover them. A plane is one arc position that
// holds either one aerial hazard or one ring.

import { RACE_EVENTS, JET_DIMENSIONS } from '../contracts.js';
import { blockedIntervals, nextRowAfter, rowAfter } from './obstacles.js';
import { giveBoost } from './carPhysics.js';
import { addFlow } from './flowEnergy.js';
import { initGate } from './jetGates.js';
import { TUNING } from './tuning.js';

const J = TUNING.jet, FL = TUNING.flow, EV = RACE_EVENTS;
const TAU = 2 * Math.PI;

export const JE = Object.freeze({
  STREAM: 0x4A455453,
  // rings
  RING_RADIUS: 6.2,              // m: the drawn ring
  RING_PASS: 5.2,                // m: the jet's centre must pass within this of the ring's centre
  RING_REACH_MIN: 1.5,           // m: no ring where the soft corridor is less than RING_RADIUS + this to a side
  RING_CHARGE: 8, RING_BOOST: Object.freeze({ power: 0.15, time: 1.0 }), W_RING: 0.4,
  LINE_CHARGE: 10, W_LINE: 1,    // on top, for the last ring of a line of which none was missed
  RING_Y: Object.freeze([8, 38]), RING_HEADROOM: 7,
  RING_CLEAR: 70, RING_GATE: 110,                      // m to a hazard; to a gate of the route
  RING_DENSE_CHUNK: 'inverted_sky_rings',              // the chunk that is a ring run
  // aerial hazards
  CLEAR_AFTER_START: 260, CLEAR_BEFORE_START: 150, MAX_K: 1 / 140,
  TIER_KIND_W: Object.freeze([                         // weights of AERIAL_KINDS by tier
    [3, 2, 1, 0], [2.5, 2, 1.5, 0.6], [2, 2, 2, 1.2], [1.5, 2, 2.2, 1.8],
  ]),
  NET_CUTS: Object.freeze([15, 19, 23]),               // sky_net: blocks everything above this height
  CURTAIN_HALF: 0.3,                                   // drone_curtain: half-width as a share of the corridor half-width
  CURTAIN_AT: 0.62,                                    // its centre, for lane -1 and 1
  BLOCK_HALF_U: 0.34, BLOCK_HALF_Y: 8, BLOCK_Y: Object.freeze([13, 25, 37]),
  SHUTTER_MID: 25, SHUTTER_AMP: 14, SHUTTER_HALF: 4.5, SHUTTER_FREQ: 0.3,
  DEBRIS_CHUNK: 'orbital_debris_field', DEBRIS_KIND_W: Object.freeze([0, 1, 3, 0]),        // the chunk with a dodge on every leg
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
          // the whole line, one after the other: the last ring is worth more
          j.lineN = p.ring.line === j.line ? j.lineN + 1 : 1; j.line = p.ring.line;
          const whole = j.lineN === el.lines[p.ring.line];
          if (whole) { c.capacitor = Math.min(a.spec.capacitorMax, c.capacitor + JE.LINE_CHARGE); j.line = -1; }
          addFlow(c, a, env, JE.W_RING + (whole ? JE.W_LINE : 0));
          env.emit(EV.RING, id, p.ring.id, whole ? 'line' : '', -1);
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
