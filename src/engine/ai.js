// src/engine/ai.js — rival driving (plan 06 section 6.6; reference physics.mjs).
//
// prepAi builds a rival's per-race data (speed profile, racing line, drift zones, fork plan). aiDrive is the driving
// controller: pure, no game rules and no randomness, so a single car can lap a track with no race around it
// (src/engine/lapSim.js). The game layer (create, drive) arrives with slice 7. The controller allocates nothing per step.

import { clamp, lerp } from './prng.js';
import { tilt } from './trackProfile.js';
import { blockedIntervals } from './obstacles.js';
import { sample, frameIdx } from './carPhysics.js';
import { TUNING } from './tuning.js';

const A = TUNING.ai, C = TUNING.car;

// ------------------------------------------------------------------------------------------------ per-rival data
/**
 * Per-racer AI data for one race: { vs, xl, dz, br, straightAhead, nextBoost, pace, branchPref, aiBranch, rowV }.
 * `pace` is the share of available grip the rival plans to use; `speedScale` is the race's config.speedScale.
 */
export function prepAi(tk, pace, spec, branchPref = 1, lineBias = 0, speedScale = 1) {
  const { N, ds } = tk, f = tk.track.frames;
  const muEff = spec.lateralGrip * lerp(C.MU_HOVER, C.MU_TACTILE, spec.surfaceGripFactor);
  const ls = lerp(C.LOADSENS_HOVER, C.LOADSENS_TACTILE, spec.surfaceGripFactor);
  // speed profile: grip-limited corner speed, then a braking pass twice around the loop
  const vs = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const help = -C.G_LAT * tk.By[i] * Math.sign(tk.kL[i] || 1);   // > 0 when gravity pulls toward the inside of the turn
    let vi = A.PROFILE_V_REF;
    for (let it = 0; it < A.PROFILE_ITERS; it++) {                  // the load term depends on speed: fixed-point iteration
      const aG = muEff * Math.max(C.LOAD_MIN, spec.magDownforce + ls * (C.G_LOAD * tk.Ny[i] + clamp(tk.kV[i] * vi * vi, C.LOAD_CURVE_MIN, C.LOAD_CURVE_MAX)));
      const aAvail = Math.max(A.A_AVAIL_MIN, pace * aG + help);
      vi = Math.min(spec.topSpeed * speedScale * A.V_CAP, Math.sqrt(aAvail / Math.max(Math.abs(tk.kL[i]), 1e-5)));
    }
    vs[i] = vi;
  }
  for (let pass = 0; pass < 2; pass++) for (let i = N - 1; i >= 0; i--) vs[i] = Math.min(vs[i], Math.sqrt(vs[(i + 1) % N] ** 2 + 2 * A.BRAKE_DECEL_PLAN * ds));
  // racing line: toward the inside of each corner, smoothed; personal bias on wide railed open road; 0 without rails
  const sm = (arr) => { const o = new Float64Array(N); for (let i = 0; i < N; i++) o[i] = (arr[(i + N - 2) % N] + 4 * arr[(i + N - 1) % N] + 6 * arr[i] + 4 * arr[(i + 1) % N] + arr[(i + 2) % N]) / 16; return o; };
  let xl = new Float64Array(N);
  for (let i = 0; i < N; i++) xl[i] = clamp(tk.kL[i] * A.LINE_GAIN, -A.LINE_MAX * tk.W[i], A.LINE_MAX * tk.W[i]);
  xl = sm(sm(xl));
  for (let i = 0; i < N; i++) if (f[i].hasRails && f[i].profileType === 'open' && tk.W[i] >= A.LINE_BIAS_MIN_W) {
    const lim = tk.W[i] / 2 - C.CAR_HALF - A.EDGE_MARGIN; xl[i] = clamp(xl[i] + lineBias, -lim, lim);
  }
  xl = sm(xl);
  for (let i = 0; i < N; i++) if (!f[i].hasRails) xl[i] = 0;
  // forks: inside a split the line is the centre of the planned branch, the side the line is already on
  const br = new Int8Array(N);
  for (let i = 0; i < N; i++) if (f[i].profileType === 'split' && f[(i - 1 + N) % N].profileType !== 'split') {
    let j = i; while (f[j % N].profileType === 'split') j++;
    const xAppr = xl[(i - 1 + N) % N];
    const bp = Math.abs(xAppr) > A.SPLIT_SIDE_MIN ? Math.sign(xAppr) : branchPref;
    for (let k = i; k < j; k++) { xl[k % N] = bp * f[k % N].splitOffset; br[k % N] = bp; }
  }
  // drift zones: runs of open railed road with |kL| >= DRIFT_K and one sign, at least DRIFT_MIN_LEN long
  const dz = new Int8Array(N);
  for (let i = 0; i < N; i++) if (Math.abs(tk.kL[i]) >= A.DRIFT_K && f[i].profileType === 'open' && f[i].hasRails) {
    let j = i; while (j < N && Math.abs(tk.kL[j]) >= A.DRIFT_K && Math.sign(tk.kL[j]) === Math.sign(tk.kL[i])) j++;
    if ((j - i) * ds >= A.DRIFT_MIN_LEN) for (let k = i; k < j; k++) dz[k] = Math.sign(tk.kL[i]);
    i = j;
  }
  // game layer: metres of speed-class-4 road ahead, and the next boost pad
  const straightAhead = new Float64Array(N);
  { let d = 0; for (let pass = 0; pass < 2; pass++) for (let i = N - 1; i >= 0; i--) { d = f[i].speedClass < 4 ? 0 : d + ds; straightAhead[i] = d; } }
  const startOf = new Int32Array(N).fill(-1);
  tk.track.pads.forEach((p, k) => { if (p.type === 'boost') startOf[Math.ceil(p.tStart * N - 1e-9) % N] = k; });
  const nextBoost = new Int32Array(N);
  { let cur = -1; for (let pass = 0; pass < 2; pass++) for (let i = N - 1; i >= 0; i--) { if (startOf[i] >= 0) cur = startOf[i]; nextBoost[i] = cur; } }
  return { vs, xl, dz, br, straightAhead, nextBoost, pace, branchPref, aiBranch: 0, rowV: Infinity };
}

// ------------------------------------------------------------------------------------------------ obstacle avoidance
/**
 * Highest speed at which a sideways move of `need` metres, at lateral acceleration `a`, still fits into the `dist`
 * metres left before a row: dist / tNeed with tNeed = (2 sqrt(a need + vx²/2) - vx) / a, the time of a rest-to-rest
 * move credited with the sideways speed `vx` already built up toward the gap (06 section 6.6, step 5).
 */
export function rowSpeed(dist, need, a, vx) {
  return (dist * a) / (2 * Math.sqrt(a * need + (vx * vx) / 2) - vx);
}

const TMP = [0, 0, 0, 0];
const IV = new Float64Array(256);       // blocked intervals, (lo, hi) pairs sorted by lo
const FREE = new Float64Array(256);     // free gaps, (lo, hi) pairs
const PADS = [-A.OBS_TIME_PAD, 0, A.OBS_TIME_PAD];

/** Step 5: choose a lateral target that passes the next obstacle row ahead; sets ai.rowV. Returns the target x. */
function avoidObstacles(state, aux, tk, xT, time) {
  const ai = aux.ai, { L, rows } = tk, v = state.speed, x = state.x;
  ai.rowV = Infinity;
  if (!rows.length) return xT;
  const look = clamp(A.OBS_LOOK_T * v, A.OBS_LOOK_MIN, A.OBS_LOOK_MAX);
  const sNow = ((aux.s % L) + L) % L;
  let best = null, bestD = Infinity;
  for (let k = 0; k < rows.length; k++) { const r = rows[k], d = (((r.s - sNow) % L) + L) % L; if (d < bestD && d <= look) { bestD = d; best = r; } }
  if (!best) return xT;
  const W = tk.W[best.i], eta = time + bestD / Math.max(v, A.OBS_V_MIN);
  const half = C.CAR_HALF + A.OBS_MARGIN;
  // union of blocked intervals at eta, and at eta +- OBS_TIME_PAD for dynamic kinds, widened by the car and the margin
  let n = 0;
  for (let j = 0; j < best.defs.length; j++) {
    const d = best.defs[j], dyn = d.frequency > 0;
    for (let p = dyn ? 0 : 1; p < (dyn ? 3 : 2); p++) {
      const m = blockedIntervals(d, W, eta + PADS[p], TMP);
      for (let k = 0; k < m; k++) {
        const lo = TMP[2 * k] - half, hi = TMP[2 * k + 1] + half;
        let at = n; while (at > 0 && IV[2 * (at - 1)] > lo) { IV[2 * at] = IV[2 * (at - 1)]; IV[2 * at + 1] = IV[2 * (at - 1) + 1]; at--; }   // stable insert
        IV[2 * at] = lo; IV[2 * at + 1] = hi; n++;
      }
    }
  }
  const lim = W / 2 - C.CAR_HALF - A.OBS_EDGE;
  let nf = 0, cur = -lim;
  for (let k = 0; k < n; k++) {
    const lo = IV[2 * k], hi = IV[2 * k + 1];
    if (lo > cur) { FREE[2 * nf] = cur; FREE[2 * nf + 1] = Math.min(lo, lim); nf++; }
    cur = Math.max(cur, hi);
  }
  if (cur < lim) { FREE[2 * nf] = cur; FREE[2 * nf + 1] = lim; nf++; }
  if (!nf) return xT;
  let pickX = xT, cost = Infinity, pickLo = -Infinity, pickHi = Infinity;
  for (let k = 0; k < nf; k++) {
    const lo = FREE[2 * k], hi = FREE[2 * k + 1];
    if (hi < lo) continue;
    const depth = Math.min(A.OBS_DEPTH, (hi - lo) / 2);                    // aim this far inside the gap, not at its edge
    const xc = clamp(xT, lo + depth, hi - depth);
    const c = Math.abs(xc - x) + 0.5 * Math.abs(xc - xT) + (hi - lo < A.OBS_MIN_GAP ? A.OBS_NARROW_COST : 0);
    if (c < cost) { cost = c; pickX = xc; pickLo = lo; pickHi = hi; }
  }
  // time-to-row rule: the sideways move still needed must fit into the time left before the row
  const need = Math.max(0, pickLo - x, x - pickHi);
  if (need > 0 && bestD > A.OBS_T_COMMIT * v) {
    const a = A.OBS_A_FRAC * (aux.aG || A.AG_DEFAULT), vx = Math.max(0, v * Math.sin(aux.psiV) * Math.sign(pickX - x));
    ai.rowV = rowSpeed(bestD, need, a, vx);
  }
  return pickX;
}

// ------------------------------------------------------------------------------------------------ driving controller
const inPlay = (o) => o.respawnTimer === 0 && !o.isGhost;

/**
 * One step of the driving controller (06 section 6.6, steps 1 to 12). Writes steer, throttle, brake, airBrake and
 * pitch into `out` and returns it. `cfg = { drift, avoid, others, padTarget }`: `others` is null or { racers, aux },
 * `padTarget` null or (xT, i0, iLA) => xT. `time` is the race clock before this step's increment.
 */
export function aiDrive(state, aux, tk, time, cfg, out) {
  const ai = aux.ai, { N, ds, L } = tk, frames = tk.track.frames;
  const v = state.speed, s = aux.s, x = state.x, q = s / ds;
  // 1. racing line at the look-ahead point
  const dLA = clamp(A.LOOK_K * v, A.LOOK_MIN, A.LOOK_MAX);
  let xT = sample(ai.xl, (s + dLA) / ds);
  const i0 = frameIdx(tk, s), fr = frames[i0];
  const iLA = frameIdx(tk, s + dLA), frLA = frames[iLA];
  // 2. game-layer pad targets
  if (cfg.padTarget) xT = cfg.padTarget(xT, i0, iLA);
  const others = cfg.others;
  if (others) {
    const racers = others.racers, oaux = others.aux;
    // 3. traffic: pass the nearest car ahead on our line that is not pulling away, on the side we are already on
    let blk = -1, dMin = A.TRAFFIC_LOOK;
    for (let j = 0; j < racers.length; j++) {
      const o = racers[j];
      if (o === state || !inPlay(o)) continue;
      if (o.branch && state.branch && o.branch !== state.branch) continue;
      const d = (((oaux[j].s - s) % L) + L) % L;
      if (d > 0.5 && d < dMin && v - o.speed > A.TRAFFIC_CLOSING) { blk = j; dMin = d; }
    }
    if (blk >= 0 && Math.abs(racers[blk].x - xT) < A.TRAFFIC_WIDTH) {
      const bx = racers[blk].x;
      const lim = sample(tk.W, oaux[blk].s / ds) / 2 - C.CAR_HALF - A.EDGE_MARGIN;
      const pref = x >= bx ? 1 : -1;
      const roomR = lim - (bx + A.TRAFFIC_SIDE), roomL = bx - A.TRAFFIC_SIDE + lim;   // room to pass on the right, on the left
      const side = (pref > 0 ? roomR : roomL) >= 0 ? pref : (pref > 0 ? roomL : roomR) >= 0 ? -pref : 0;
      if (side) xT = bx + side * A.TRAFFIC_SIDE;
    }
    // 4. never steer into a car that is alongside
    for (let j = 0; j < racers.length; j++) {
      const o = racers[j];
      if (o === state || !inPlay(o)) continue;
      if (o.branch && state.branch && o.branch !== state.branch) continue;
      let d = (((oaux[j].s - s) % L) + L) % L; if (d > L / 2) d -= L;
      if (Math.abs(d) < A.SIDE_LEN) { if (o.x >= x) xT = Math.min(xT, o.x - A.SIDE_GAP); else xT = Math.max(xT, o.x + A.SIDE_GAP); }
    }
  }
  // 5. obstacles
  ai.rowV = Infinity;
  if (cfg.avoid) xT = avoidObstacles(state, aux, tk, xT, time);
  // 6. forks: commit to a branch before the fork, on the side the car is already on
  const dSplit = tk.toSplit[i0];
  if (dSplit > Math.max(A.SPLIT_DECIDE_MIN, A.SPLIT_DECIDE_T * v)) ai.aiBranch = 0;
  else if (dSplit > 0) {
    const xPred = x + Math.sin(aux.psiV) * dSplit;                       // where the car will be at the divider
    const planned = ai.br[frameIdx(tk, s + dSplit + ds)] || ai.branchPref;
    if (Math.abs(xPred) > A.SPLIT_SIDE_COMMIT) ai.aiBranch = Math.sign(xPred);
    else if (!ai.aiBranch) ai.aiBranch = Math.abs(x) > A.SPLIT_SIDE_COMMIT ? Math.sign(x) : planned;
  } else if (!ai.aiBranch) ai.aiBranch = x >= 0 ? 1 : -1;
  if (ai.aiBranch) {
    const b = state.branch !== 0 ? state.branch : ai.aiBranch;
    if (frLA.profileType === 'split') {
      // branch centre at the look-ahead point, kept inside both branch walls over the whole horizon
      let t = frLA.splitOffset;
      const hor = Math.max(A.WIDTH_HORIZON_MIN, A.WIDTH_HORIZON_T * v); let inMax = 0, outMin = Infinity;
      for (let d = 0; d <= hor; d += ds) {
        if (frames[frameIdx(tk, s + d)].profileType !== 'split') break;
        const qd = (s + d) / ds, e = sample(tk.extra, qd), w = sample(tk.W, qd);
        inMax = Math.max(inMax, e + C.CAR_HALF + A.EDGE_MARGIN); outMin = Math.min(outMin, w / 2 + e - C.CAR_HALF - A.EDGE_MARGIN);
      }
      if (outMin > inMax) t = clamp(t, inMax, outMin);
      xT = b * t;
    } else if (fr.profileType === 'split') xT = b * Math.max(b * xT, A.SPLIT_EXIT_X);                // leaving: ease back to the line
    else xT = b * Math.max(b * xT, frames[frameIdx(tk, s + dSplit + ds)].splitOffset);               // approach: reach the branch centre first
  } else {
    const hor = Math.max(A.WIDTH_HORIZON_MIN, A.WIDTH_HORIZON_T * v); let wMin = Infinity;
    for (let d = 0; d <= hor; d += ds) wMin = Math.min(wMin, sample(tk.W, (s + d) / ds));
    const lim = Math.max(0, wMin / 2 - C.CAR_HALF - A.EDGE_MARGIN); xT = clamp(xT, -lim, lim);
  }
  // 7. steering: curvature feed-forward plus heading feedback on the velocity angle
  const W = sample(tk.W, q), blend = sample(tk.blend, q);
  const th = tilt(fr.profileType, W, blend, x);
  const exY = sample(tk.By, q) * Math.cos(th) + sample(tk.Ny, q) * Math.sin(th);
  const aG = aux.aG || A.AG_DEFAULT;
  const psiDes = Math.atan2(xT - x, dLA);
  const kFF = sample(tk.kL, (s + A.FF_LEAD * v) / ds);
  out.steer = clamp((kFF * v * v + C.G_LAT * exY) / aG + A.HEADING_GAIN * (psiDes - aux.psiV) - A.PSI_DAMP * aux.psiV, -1, 1);
  out.throttle = 1; out.brake = 0; out.airBrake = false; out.pitch = 0;
  // 8. speed
  const vT = Math.min(sample(ai.vs, (s + A.SPEED_LEAD * v) / ds), ai.rowV);
  if (v > vT + 1.0) { out.throttle = 0; out.brake = clamp((v - vT) / A.BRAKE_BAND, 0, 1); }
  // 9. understeer guard: steering saturated and still sliding to the outside -> shed speed
  if (Math.abs(out.steer) >= A.GUARD_STEER && aux.psiV * Math.sign(out.steer) < -A.GUARD_PSI) { out.throttle = 0; out.brake = Math.max(out.brake, A.GUARD_BRAKE); }
  // 10. following: boxed in behind a slower car -> match its speed instead of ramming it
  if (others) {
    const racers = others.racers, oaux = others.aux;
    let lead = -1, dLead = A.FOLLOW_DIST;
    for (let j = 0; j < racers.length; j++) {
      const o = racers[j];
      if (o === state || !inPlay(o)) continue;
      if (o.branch && state.branch && o.branch !== state.branch) continue;
      const d = (((oaux[j].s - s) % L) + L) % L;
      if (d > 0.5 && d < dLead && Math.min(Math.abs(o.x - x), Math.abs(o.x - xT)) < A.FOLLOW_WIDTH) { lead = j; dLead = d; }
    }
    if (lead >= 0) {
      const vF = racers[lead].speed + A.FOLLOW_GAIN * (dLead - A.FOLLOW_GAP);
      if (v > vF) { out.throttle = 0; out.brake = Math.max(out.brake, clamp((v - vF) / A.FOLLOW_BAND, 0, 1)); }
    }
  }
  // 11. air: trim the nose level for the landing
  if (state.isAirborne) out.pitch = clamp(-A.PITCH_GAIN * (state.pitch + A.PITCH_RATE_LEAD * aux.pitchVel), -1, 1);
  // 12. drift zones
  if (cfg.drift) {
    const z = aux.ai.dz[i0];
    if (z !== 0 && !state.isAirborne) { if (state.driftDir !== 0 || (Math.sign(out.steer) === z && Math.abs(out.steer) >= C.DRIFT_STEER_MIN)) out.airBrake = true; }
    if (state.driftDir !== 0 && out.airBrake) {   // in a drift the stick sets lateral acceleration directly
      const u = out.steer * state.driftDir;
      out.steer = state.driftDir * clamp((u - C.DRIFT_GRIP_BASE - (aux.spec.airBrakeTurnRate * v) / aG) / C.DRIFT_GRIP_STEER, -1, 1);
    }
  }
  return out;
}
