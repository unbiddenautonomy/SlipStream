// src/engine/jetAi.js — how a rival flies a jet (Stage 4).
//
// prepJetAi gives the per-race data of ai.prepAi its flight meaning (a speed profile for a banked turn, a lateral line
// inside the corridor, an altitude line). jetDrive is the flying controller: pure, no game rules, no randomness. The
// game layer of ai.js (pads, row misses, Overdrive, weapons, rubber band, stuck detection) runs around it unchanged.
// The controller allocates nothing per step.

import { JET_DIMENSIONS } from '../contracts.js';
import { clamp } from './prng.js';
import { sample, frameIdx } from './carPhysics.js';
import { blockedIntervals } from './obstacles.js';
import { deckHeight, stickFor } from './jetPhysics.js';
import { JE, aerialBox } from './jetElements.js';
import { TUNING } from './tuning.js';

const J = TUNING.jet, A = TUNING.jetAi;
const HALF_Y = JET_DIMENSIONS.halfHeight, SIN_BANK_MAX = Math.sin(J.BANK_MAX);

/**
 * The fields of a rival's AI data that differ for a jet: { vs, xl, yl, dz, br }. `lineBias` is the rival's personal
 * lateral bias in metres (ai.create); it also sets a personal altitude, so a pack spreads over the corridor.
 */
export function prepJetAi(tk, pace, spec, lineBias = 0, speedScale = 1) {
  const { N, ds } = tk, f = tk.track.frames, jt = tk.jet;
  const sm = (arr) => { const o = new Float64Array(N); for (let i = 0; i < N; i++) o[i] = (arr[(i + N - 2) % N] + 4 * arr[(i + N - 1) % N] + 6 * arr[i] + 4 * arr[(i + 1) % N] + arr[(i + 2) % N]) / 16; return o; };
  // lateral line: toward the inside of each turn, a personal bias, always inside the corridor
  let xl = new Float64Array(N);
  for (let i = 0; i < N; i++) xl[i] = clamp(tk.kL[i] * A.LINE_GAIN, -A.LINE_MAX * jt.xs[i], A.LINE_MAX * jt.xs[i]);
  xl = sm(sm(xl));
  for (let i = 0; i < N; i++) { const lim = Math.max(0, jt.xs[i] - A.WALL_MARGIN - JET_DIMENSIONS.halfSpan); xl[i] = clamp(xl[i] + A.LINE_SPREAD * lineBias, -lim, lim); }
  xl = sm(xl);
  // altitude line: cruise low over the deck, above every floor, below every ceiling
  let yl = new Float64Array(N);
  const cruise = A.CRUISE_Y + A.ALT_BIAS * Math.abs(lineBias);
  for (let i = 0; i < N; i++) {
    const floor = f[i].isGap ? J.Y_MIN : deckHeight(f[i].profileType, tk.W[i], tk.blend[i], xl[i], tk.lift[i]) + J.Y_MIN;
    yl[i] = clamp(cruise, floor + A.FLOOR_MARGIN, Math.max(floor + A.FLOOR_MARGIN, jt.yh[i] - A.CEIL_MARGIN));
  }
  yl = sm(sm(sm(yl)));
  // speed profile: what a banked turn can hold along the line, then a braking pass twice around the loop
  const vs = new Float64Array(N), vTop = spec.topSpeed * speedScale * A.V_CAP;
  for (let i = 0; i < N; i++) {
    const k = Math.abs(tk.kL[i]) / Math.max(J.SDOT_DEN_MIN, 1 - tk.kL[i] * xl[i] - tk.kV[i] * yl[i]);
    let vi = vTop;
    for (let it = 0; it < A.PROFILE_ITERS; it++) {
      const aAvail = Math.max(A.A_AVAIL_MIN, pace * (J.A_TURN * spec.lateralGrip + J.YAW_RATE * vi));
      vi = Math.min(vTop, Math.sqrt(aAvail / Math.max(k, 1e-5)));
    }
    vs[i] = vi;
  }
  for (let pass = 0; pass < 2; pass++) for (let i = N - 1; i >= 0; i--) vs[i] = Math.min(vs[i], Math.sqrt(vs[(i + 1) % N] ** 2 + 2 * A.BRAKE_PLAN * ds));
  return { vs, xl, yl, dz: new Int8Array(N), br: new Int8Array(N), brake: false };
}

// ------------------------------------------------------------------------------------------------ hazards
// Blocked boxes (x0, x1, y0, y1, already widened by the jet and a margin) of the planes ahead: the nearer plane first
// (boxes 0 .. nNear - 1), then the one after it.
const BOX = new Float64Array(4 * 32);
const TMP = [0, 0, 0, 0];
const PICK = { x: 0, y: 0 };
let nBox = 0, nNear = 0;

function pushBox(x0, x1, y0, y1) {
  if (nBox >= 32) return;
  const o = 4 * nBox++; BOX[o] = x0 - A.MARGIN_X; BOX[o + 1] = x1 + A.MARGIN_X; BOX[o + 2] = y0 - A.MARGIN_Y; BOX[o + 3] = y1 + A.MARGIN_Y;
}
/** The boxes of a row of the road at time eta (and eta +- TIME_PAD for a moving kind). */
function rowBoxes(row, eta) {
  for (let m = 0; m < row.defs.length; m++) {
    const def = row.defs[m], dyn = def.frequency > 0, top = J.OBS_HEIGHT[def.kind] + HALF_Y;
    for (let p = dyn ? -1 : 0; p <= (dyn ? 1 : 0); p++) {
      const c = blockedIntervals(def, row.W, eta + p * A.TIME_PAD, TMP);
      for (let k = 0; k < c; k++) pushBox(TMP[2 * k] - JE.HIT_HALF, TMP[2 * k + 1] + JE.HIT_HALF, -Infinity, top);
    }
  }
}
/** The boxes of an aerial hazard at time eta (and eta +- TIME_PAD for a moving kind). */
function hazardBoxes(def, xs, eta) {
  const dyn = def.frequency > 0;
  for (let p = dyn ? -1 : 0; p <= (dyn ? 1 : 0); p++) {
    aerialBox(def, xs, eta + p * A.TIME_PAD, TMP);
    pushBox(TMP[0] - JE.HIT_HALF, TMP[1] + JE.HIT_HALF, TMP[2] - HALF_Y, TMP[3] + HALF_Y);
  }
}
/** True when (x, y) lies in one of the boxes k0 .. k1 - 1. */
function blocked(x, y, k0, k1) {
  for (let k = k0; k < k1; k++) { const o = 4 * k; if (x > BOX[o] && x < BOX[o + 1] && y > BOX[o + 2] && y < BOX[o + 3]) return true; }
  return false;
}
/** True when the straight line from (x0, y0) to (x1, y1) passes through a box of the nearer plane (slab test). */
function pathBlocked(x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  for (let k = 0; k < nNear; k++) {
    const o = 4 * k;
    let t0 = 0, t1 = 1;
    if (Math.abs(dx) < 1e-9) { if (x0 <= BOX[o] || x0 >= BOX[o + 1]) continue; }
    else { const a = (BOX[o] - x0) / dx, b = (BOX[o + 1] - x0) / dx; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b)); }
    if (Math.abs(dy) < 1e-9) { if (y0 <= BOX[o + 2] || y0 >= BOX[o + 3]) continue; }
    else { const a = (BOX[o + 2] - y0) / dy, b = (BOX[o + 3] - y0) / dy; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b)); }
    if (t0 < t1) return true;
  }
  return false;
}

/**
 * A point to fly at instead of the target (xT, yT) for a jet at (x, y): the cheapest of "left of", "right of", "over"
 * and "under" each box, at the height or the side of the jet or of the target, that lies inside the limits and in no
 * box of the nearer plane. A jet in free air (`inside` false) never cuts through a box of the nearer plane on its way:
 * the straight line to the point must miss them. A jet inside a box or its margin (`inside` true) leaves straight
 * out of the boxes it is in: left, right, up or down from where it is. The cost is the time the move takes at the
 * planned speeds, plus BACK_COST of the way from the point on to the target, plus, in free air, FAR_COST when the point
 * lies in a box of the plane after. Writes PICK (the jet's own position when no candidate qualifies) and returns whether one did.
 */
function clearPoint(x, y, xT, yT, xLim, yLo, yHi, inside) {
  PICK.x = x; PICK.y = y;
  let best = Infinity;
  const e = 0.05;
  for (let k = 0; k < nBox; k++) {
    const o = 4 * k;
    if (inside && !(k < nNear && x > BOX[o] && x < BOX[o + 1] && y > BOX[o + 2] && y < BOX[o + 3])) continue;
    for (let c = inside ? 4 : 0; c < 8; c++) {
      const cx = c === 0 || c === 4 ? BOX[o] - e : c === 1 || c === 5 ? BOX[o + 1] + e : c < 4 ? xT : x;
      const cy = c === 2 || c === 6 ? BOX[o + 3] + e : c === 3 || c === 7 ? BOX[o + 2] - e : c < 4 ? yT : y;
      if (cx < -xLim || cx > xLim || cy < yLo || cy > yHi || blocked(cx, cy, 0, nNear) || (!inside && pathBlocked(x, y, cx, cy))) continue;
      const cost = Math.max(Math.abs(cx - x) / A.VX_PLAN, Math.abs(cy - y) / A.VY_PLAN) + A.BACK_COST * (Math.abs(cx - xT) / A.VX_PLAN + Math.abs(cy - yT) / A.VY_PLAN)
        + (!inside && blocked(cx, cy, nNear, nBox) ? A.FAR_COST : 0);
      if (cost < best) { best = cost; PICK.x = cx; PICK.y = cy; }
    }
  }
  return best < Infinity;
}

// ------------------------------------------------------------------------------------------------ the controller
const inPlay = (o) => o.respawnTimer === 0 && !o.isGhost;

/**
 * One step of the flying controller. Writes steer, pitch, airBrake, throttle and brake into `out` and returns it.
 * `cfg = { avoid, avoidAir, others, padTarget, rings, elements }`: avoid = dodge the rows of the road, avoidAir = dodge
 * the hazards of the air, rings false = fly past the rings; elements = race.jetElements or null. `time` is the race
 * clock before this step's increment.
 */
export function jetDrive(state, aux, tk, time, cfg, out) {
  const ai = aux.ai, j = aux.jet, jt = tk.jet, { ds, L } = tk, frames = tk.track.frames;
  const v = state.speed, s = aux.s, x = state.x, y = state.y, q = s / ds;
  const dLA = clamp(A.LOOK_K * v, A.LOOK_MIN, A.LOOK_MAX);
  const i0 = frameIdx(tk, s), iLA = frameIdx(tk, s + dLA);
  let xT = sample(ai.xl, (s + dLA) / ds), yT = sample(ai.yl, (s + dLA) / ds);
  if (cfg.padTarget) xT = cfg.padTarget(xT, i0, iLA);
  ai.rowV = Infinity;
  const el = cfg.elements;
  // what the stick can do here: the turn the track asks for and the sideways acceleration left over
  const brake = j.brake, kHere = sample(tk.kL, q), knHere = sample(tk.kV, q);
  const aBank = (J.A_TURN * aux.spec.lateralGrip * aux.gripMul * (1 + (J.AIRBRAKE_TURN - 1) * brake)) / SIN_BANK_MAX;
  const aYaw = (J.YAW_RATE + brake * aux.spec.airBrakeTurnRate) * Math.max(v, J.V_MIN_DYN), aFull = aBank * SIN_BANK_MAX + aYaw;
  const aSpare = Math.max(0, A.LAT_STOP * (aFull - Math.abs(kHere) * v * v / Math.max(J.SDOT_DEN_MIN, 1 - kHere * x - knHere * y)));
  // the gate of the route: from GATE_LOOK on, the point of its opening nearest to the rival's own line, so that a pack
  // spreads over the opening instead of meeting in the middle
  const gate = el && j.nextGateK >= 0 ? el.gates[j.nextGateK] : null, dG = gate ? j.nextGateS - s : Infinity;
  let xG = 0, yG = 0;
  if (gate) {
    const dx = xT - gate.x, dy = yT - gate.y, r = Math.sqrt(dx * dx + dy * dy), k = r > A.GATE_IN ? A.GATE_IN / r : 1;
    xG = gate.x + dx * k; yG = gate.y + dy * k;
    if (dG < A.GATE_LOOK) { xT = xG; yT = yG; }
  }
  // rings: the next one ahead, when no hazard plane comes first and the sideways move fits (half the time speeding
  // up, half slowing down, on the acceleration the turn leaves over), and when the gate can still be reached from it
  if (el && cfg.rings && el.planes.length) {
    let k = j.nextPlaneK, sK = j.nextPlaneS;
    for (let n = 0; n < 3 && k >= 0; n++) {
      const p = el.planes[k], d = sK - s;
      if (d > A.RING_LOOK) break;
      if (p.ring && d > 0) {
        const tR = Math.max(0, d / Math.max(v, 20) - A.RING_T_LAG);
        const tG = (dG - d) / Math.max(v, 20) - A.T_SETTLE;
        const back = d < dG && Math.abs(p.ring.x - xG) <= A.VX_PLAN * tG && Math.abs(p.ring.y - yG) <= A.VY_PLAN * tG;
        if (back && Math.abs(p.ring.x - x) <= A.RING_SLACK + 0.25 * aSpare * tR * tR && Math.abs(p.ring.y - y) <= A.RING_SLACK + A.RING_REACH_Y * d) { xT = p.ring.x; yT = p.ring.y; }
        break;
      }
      if (p.hazard) break;
      const gap = el.planes[(k + 1) % el.planes.length].s - p.s; sK += gap > 0 ? gap : gap + L; k = (k + 1) % el.planes.length;
    }
  }
  // traffic
  const others = cfg.others;
  if (others) {
    const racers = others.racers, oaux = others.aux;
    // pass the nearest jet ahead that is in the way and not pulling away: beside it where there is room, else over it
    let blk = -1, dMin = A.TRAFFIC_LOOK;
    for (let m = 0; m < racers.length; m++) {
      const o = racers[m];
      if (o === state || !inPlay(o)) continue;
      const d = (((oaux[m].s - s) % L) + L) % L;
      if (d > 0.5 && d < dMin && v - o.speed > A.TRAFFIC_CLOSING && Math.abs(o.x - xT) < A.TRAFFIC_DX && Math.abs(o.y - yT) < A.TRAFFIC_DY) { blk = m; dMin = d; }
    }
    if (blk >= 0) {
      const o = racers[blk], lim = jt.xs[iLA] - A.WALL_MARGIN, side = x >= o.x ? 1 : -1;
      if (Math.abs(o.x + side * A.TRAFFIC_SIDE) <= lim) xT = o.x + side * A.TRAFFIC_SIDE;
      else if (Math.abs(o.x - side * A.TRAFFIC_SIDE) <= lim) xT = o.x - side * A.TRAFFIC_SIDE;
      else yT = o.y + A.TRAFFIC_OVER;
    }
    // never move into a jet that is alongside, above or below
    for (let m = 0; m < racers.length; m++) {
      const o = racers[m];
      if (o === state || !inPlay(o)) continue;
      let d = (((oaux[m].s - s) % L) + L) % L; if (d > L / 2) d -= L;
      if (Math.abs(d) >= A.SIDE_LEN) continue;
      const dx = o.x - x, dy = o.y - y;
      if (Math.abs(dy) < A.SIDE_DY) { if (dx >= 0) xT = Math.min(xT, o.x - A.SIDE_GAP); else xT = Math.max(xT, o.x + A.SIDE_GAP); }
      else if (Math.abs(dx) < A.SIDE_DX) { if (dy >= 0) yT = Math.min(yT, o.y - A.UP_GAP); else yT = Math.max(yT, o.y + A.UP_GAP); }
    }
  }
  // limits of the target at the look-ahead point
  const fLA = frames[iLA], WLA = tk.W[iLA];
  const xLim = Math.max(0, jt.xs[iLA] - A.WALL_MARGIN);
  xT = clamp(xT, -xLim, xLim);
  const floorLA = fLA.isGap ? J.Y_MIN : deckHeight(fLA.profileType, WLA, tk.blend[iLA], xT, tk.lift[iLA]) + J.Y_MIN;
  const yLo = floorLA + 0.6, yHi = Math.max(yLo, jt.yh[iLA] - 1.5);
  yT = clamp(yT, yLo, yHi);
  // hazards: the nearer of the next row of the road and the next hazard plane of the air
  if (cfg.avoid || cfg.avoidAir) {
    const look = clamp(A.OBS_LOOK_T * v, A.OBS_LOOK_MIN, A.OBS_LOOK_MAX);
    let dRow = Infinity, dHaz = Infinity, haz = null;
    if (cfg.avoid && aux.nextRowK >= 0) dRow = aux.nextRowS - s;
    if (cfg.avoidAir && el && el.planes.length && j.nextPlaneK >= 0) {
      let k = j.nextPlaneK, sK = j.nextPlaneS;
      for (let n = 0; n < 4; n++) {
        const p = el.planes[k];
        if (p.hazard) { dHaz = sK - s; haz = p; break; }
        const gap = el.planes[(k + 1) % el.planes.length].s - p.s; sK += gap > 0 ? gap : gap + L; k = (k + 1) % el.planes.length;
        if (sK - s > look) break;
      }
    }
    if (!(dRow > -1 && dRow <= look)) dRow = Infinity;
    if (!(dHaz > -1 && dHaz <= look)) dHaz = Infinity;
    const d = Math.min(dRow, dHaz);
    if (d < Infinity) {
      const vE = Math.max(v, 20);
      nBox = 0;
      if (dRow <= dHaz) { rowBoxes(tk.rows[aux.nextRowK], time + dRow / vE); nNear = nBox; if (dHaz < Infinity) hazardBoxes(haz.hazard, jt.xs[haz.i], time + dHaz / vE); }
      else { hazardBoxes(haz.hazard, jt.xs[haz.i], time + dHaz / vE); nNear = nBox; if (dRow < Infinity) rowBoxes(tk.rows[aux.nextRowK], time + dRow / vE); }
      if (blocked(x, y, 0, nNear)) {
        // inside a box of the nearer plane (or its margin): out by the quickest way; until the commit point the jet
        // slows down for it
        if (clearPoint(x, y, xT, yT, xLim, yLo, yHi, true)) {
          xT = PICK.x; yT = PICK.y;
          const need = Math.max(Math.abs(xT - x) / A.VX_PLAN, Math.abs(yT - y) / A.VY_PLAN) + A.T_SETTLE;
          if (need > d / vE && d > A.T_COMMIT * v) ai.rowV = Math.max(d / need, A.DODGE_V_MIN);
        }
      } else if (blocked(xT, yT, 0, nBox) || pathBlocked(x, y, xT, yT)) {
        // in free air: fly at a free point that the straight line reaches without crossing a box, else hold position
        clearPoint(x, y, xT, yT, xLim, yLo, yHi, false);
        xT = PICK.x; yT = PICK.y;
      }
    }
  }
  // steering: the stick that holds the turn, plus a lateral acceleration toward the target as a share of what a full
  // stick gives
  const kFF = sample(tk.kL, (s + A.FF_LEAD * v) / ds);
  const knFF = sample(tk.kV, (s + A.FF_LEAD * v) / ds), den = Math.max(J.SDOT_DEN_MIN, 1 - kFF * x - knFF * y);
  const aNeed = (kFF * v * v) / den;
  // speed first: thrust is automatic, the air-brake holds the profile (it also tightens the turn, so the stick needs
  // it). The profile holds on the flight line; nearer the centre of curvature than the line the same turn needs less speed
  const qV = (s + A.SPEED_LEAD * v) / ds, kV1 = sample(tk.kL, qV), kV2 = sample(tk.kV, qV);
  const denLine = Math.max(J.SDOT_DEN_MIN, 1 - kV1 * sample(ai.xl, qV) - kV2 * sample(ai.yl, qV));
  const denHere = Math.max(J.SDOT_DEN_MIN, 1 - kV1 * x - kV2 * y);
  let vT = Math.min(sample(ai.vs, qV) * Math.sqrt(Math.min(1, denHere / denLine)), ai.rowV);
  // following: boxed in behind a slower jet, match its speed instead of ramming it
  if (others) {
    const racers = others.racers, oaux = others.aux;
    let lead = -1, dLead = A.FOLLOW_DIST;
    for (let m = 0; m < racers.length; m++) {
      const o = racers[m];
      if (o === state || !inPlay(o)) continue;
      const d = (((oaux[m].s - s) % L) + L) % L;
      if (d > 0.5 && d < dLead && Math.min(Math.abs(o.x - x), Math.abs(o.x - xT)) < A.FOLLOW_DX && Math.min(Math.abs(o.y - y), Math.abs(o.y - yT)) < A.FOLLOW_DY) { lead = m; dLead = d; }
    }
    if (lead >= 0) vT = Math.min(vT, racers[lead].speed + A.FOLLOW_GAIN * (dLead - A.FOLLOW_GAP));
  }
  ai.brake = v > vT + (ai.brake ? A.BRAKE_OFF : A.BRAKE_BAND);
  const u = stickFor(aNeed, aBank, aYaw);
  // sideways speed toward the target: a spring close to it, further out never more than what the acceleration left
  // over by the turn can stop again in the distance to go (LAT_STOP of it)
  const e = xT - x, sgn = e >= 0 ? 1 : -1;
  const aStop = Math.max(A.LAT_A_MIN, A.LAT_STOP * (aFull + sgn * aNeed));
  const vxDes = sgn * Math.min((A.LAT_W * Math.abs(e)) / (2 * A.LAT_Z), Math.sqrt(2 * aStop * Math.abs(e)));
  out.steer = clamp(u + (2 * A.LAT_Z * A.LAT_W * (vxDes - v * Math.sin(aux.psiV))) / aFull, -1, 1);
  // pitch: hold the altitude line, lead the track's vertical curvature
  const dV = clamp(A.LOOK_V_K * v, A.LOOK_V_MIN, A.LOOK_V_MAX);
  const gDes = Math.atan2(yT - y, dV) + ((1 - J.FOLLOW) * knFF * v) / J.GAMMA_LAMBDA;
  out.pitch = clamp(gDes / J.PITCH_MAX, -1, 1);
  out.throttle = 1; out.brake = 0; out.airBrake = ai.brake; out.roll = 0;
  return out;
}
