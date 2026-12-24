// src/engine/ai.js — rival driving (plan 06 section 6.6; reference physics.mjs).
//
// prepAi builds a rival's per-race data (speed profile, racing line, drift zones, fork plan). aiDrive is the driving
// controller: pure, no game rules and no randomness, so a single car can lap a track with no race around it
// (src/engine/lapSim.js). create and drive are the game layer around it (pads, row misses, Overdrive, rubber band,
// stuck detection, the finished pace). The controller allocates nothing per step.

import { FIXED_DT, completeVehicleSpec } from '../contracts.js';
import { clamp, lerp, mulberry32, hash32 } from './prng.js';
import { tilt } from './trackProfile.js';
import { standingIntervals } from './obstacles.js';
import { sample, frameIdx, specGrip } from './carPhysics.js';
import { seekerTarget, threatDistance, rowBlocker, jetAim } from './combat.js';
import { prepJetAi, jetDrive } from './jetAi.js';
import { TUNING } from './tuning.js';

const A = TUNING.ai, C = TUNING.car, J = TUNING.jet, JA = TUNING.jetAi;
const COS_AIM = Math.cos(J.AIM_CONE);

// ------------------------------------------------------------------------------------------------ per-rival data
/**
 * Per-racer AI data for one race: { vs, xl, dz, br, cz, straightAhead, nextBoost, pace, branchPref, aiBranch, rowV,
 * over, slip }. `cz` numbers the corners (their braking zone included) from 1, 0 between them. `over` and `slip` are the
 * mistake being made, set by the game layer: the factor on the planned speed, and metres added to the lateral target.
 * `pace` is the share of available grip the rival plans to use; `speedScale` is the race's config.speedScale.
 */
export function prepAi(tk, pace, spec, branchPref = 1, lineBias = 0, speedScale = 1) {
  spec = completeVehicleSpec(spec);
  const { N, ds } = tk, f = tk.track.frames;
  const muEff = spec.lateralGrip * lerp(C.MU_HOVER, C.MU_TACTILE, spec.surfaceGripFactor);
  const ls = lerp(C.LOADSENS_HOVER, C.LOADSENS_TACTILE, spec.surfaceGripFactor);
  // speed profile: grip-limited corner speed, then a braking pass twice around the loop
  const vs = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const help = -C.G_LAT * tk.By[i] * Math.sign(tk.kL[i] || 1);   // > 0 when gravity pulls toward the inside of the turn
    let vi = A.PROFILE_V_REF;
    for (let it = 0; it < A.PROFILE_ITERS; it++) {                  // the load term depends on speed: fixed-point iteration
      const aG = muEff * Math.max(C.LOAD_MIN, spec.magDownforce + ls * (C.G_LOAD * tk.Ny[i] + clamp(tk.kV[i] * vi * vi, C.LOAD_CURVE_MIN, C.LOAD_CURVE_MAX)))
        * specGrip(spec, vi / speedScale, tk.Ny[i]);
      const aAvail = Math.max(A.A_AVAIL_MIN, pace * aG + help);
      vi = Math.min(spec.topSpeed * speedScale * A.V_CAP, Math.sqrt(aAvail / Math.max(Math.abs(tk.kL[i]), 1e-5)));
    }
    vs[i] = vi;
  }
  for (let pass = 0; pass < 2; pass++) for (let i = N - 1; i >= 0; i--) vs[i] = Math.min(vs[i], Math.sqrt(vs[(i + 1) % N] ** 2 + 2 * A.BRAKE_DECEL_PLAN * ds));
  // corners: runs where the plan is below CORNER_V of the top speed, and the open edges, numbered around the lap
  const cz = new Int16Array(N), vFast = A.MISTAKE.CORNER_V * spec.topSpeed * speedScale;
  for (let i = 0, id = 0; i < N; i++) if (vs[i] < vFast) cz[i] = i > 0 && cz[i - 1] ? cz[i - 1] : ++id;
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
  return { vs, xl, dz, br, cz, straightAhead, nextBoost, pace, branchPref, aiBranch: 0, rowV: Infinity, over: 1, slip: 0 };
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

/** Step 5: choose a lateral target that passes the next obstacle row ahead; sets ai.rowV. `late`: a row noticed only that many seconds before it. Returns the target x. */
function avoidObstacles(state, aux, tk, xT, time, late) {
  const ai = aux.ai, { L, rows } = tk, v = state.speed, x = state.x;
  ai.rowV = Infinity;
  if (!rows.length) return xT;
  const look = late > 0 ? late * v : clamp(A.OBS_LOOK_T * v, A.OBS_LOOK_MIN, A.OBS_LOOK_MAX);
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
      const m = standingIntervals(d, W, eta + PADS[p], tk.brokenUntil, tk.panelsDown, TMP);      // without the barricades still down when the car gets there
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
  let slowV = Infinity;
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
    // 3b. a car much slower than us ahead (it spins, it crashed, the drone just set it down): early to one side, and no
    // faster than that move takes
    const H = A.HAZARD, look = lerp(H.LOOK[0], H.LOOK[1], ai.skill);
    let slow = -1, tMin = look;
    for (let j = 0; j < racers.length; j++) {
      const o = racers[j], closing = v - o.speed;
      if (o === state || !inPlay(o) || closing < H.CLOSING || (o.branch && state.branch && o.branch !== state.branch)) continue;
      const d = (((oaux[j].s - s) % L) + L) % L, t = (d - H.ROOM) / closing;
      if (d < L / 2 && t < tMin && o.x > Math.min(x, xT) - H.SIDE && o.x < Math.max(x, xT) + H.SIDE) { slow = j; tMin = t; }
    }
    if (slow >= 0) {
      const o = racers[slow], lim = sample(tk.W, oaux[slow].s / ds) / 2 - C.CAR_HALF - A.EDGE_MARGIN;
      const pref = x >= o.x ? 1 : -1, side = pref * o.x + H.SIDE <= lim ? pref : -pref;
      xT = o.x + side * H.SIDE;
      const need = Math.max(0, H.SIDE - A.EDGE_MARGIN - side * (x - o.x)), a = A.OBS_A_FRAC * (aux.aG || A.AG_DEFAULT);
      if (need > 0) slowV = o.speed + rowSpeed(Math.max(1, tMin * (v - o.speed)), need, a, Math.max(0, v * Math.sin(aux.psiV) * side));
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
  if (cfg.avoid) xT = avoidObstacles(state, aux, tk, xT, time, cfg.late);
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
    const lim = Math.max(0, wMin / 2 - C.CAR_HALF - A.EDGE_MARGIN); xT = clamp(xT, -lim, lim) + ai.slip;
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
  const vT = Math.min(sample(ai.vs, (s + A.SPEED_LEAD * v) / ds) * ai.over, ai.rowV, slowV);
  if (v > vT + 1.0) { out.throttle = 0; out.brake = clamp((v - vT) / A.BRAKE_BAND, 0, 1); }
  // 9. understeer guard: steering saturated and still sliding to the outside -> shed speed (not in a corner taken too fast:
  // that car runs wide and leans on the rail)
  if (ai.over === 1 && Math.abs(out.steer) >= A.GUARD_STEER && aux.psiV * Math.sign(out.steer) < -A.GUARD_PSI) { out.throttle = 0; out.brake = Math.max(out.brake, A.GUARD_BRAKE); }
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

// ------------------------------------------------------------------------------------------------ game layer (06 §6.6)
/**
 * Game-layer setup for every racer of a race. Rival j gets a skill spread around config.aiSkill, a pace, a lateral line
 * bias that spreads the pack, a preferred fork branch, its own random stream and a launch result. The player gets AI
 * data at the finished pace (used after the finish), or, with options.playerAutopilot, the setup of a rival with j = 0.
 */
export function create(race) {
  const { config, tk, racers, aux } = race, n = racers.length, aiCount = n - 1;
  const seed = race.track.recipe ? race.track.recipe.seed : 0;
  for (let j = 0; j < n; j++) {
    const a = aux[j];
    const rival = j > 0 || race.playerAutopilot;
    const spread = j > 0 && aiCount > 1 ? A.SKILL_SPREAD * ((2 * (j - 1)) / (aiCount - 1) - 1) : 0;
    const skill = clamp(config.aiSkill + spread, 0, 1);
    const pace = rival ? lerp(A.PACE_MIN, A.PACE_MAX, skill) : A.FINISHED_PACE;
    const lineBias = rival ? A.LINE_BIAS_STEP * (((j * 3) % 7) - 3) : 0;
    const branchPref = rival ? (j % 2 === 1 ? 1 : -1) : 1;
    const rng = mulberry32(hash32(seed, config.raceSeed, 0x41490000 + j));
    let launch = 'none';
    if (rival) { const u = rng(); launch = u < A.LAUNCH.PERFECT_BASE + A.LAUNCH.PERFECT_SKILL * skill ? 'perfect' : u < A.LAUNCH.PERFECT_BASE + A.LAUNCH.GOOD + A.LAUNCH.PERFECT_SKILL * skill ? 'good' : 'none'; }
    const data = prepAi(tk, pace, a.spec, branchPref, lineBias, config.speedScale);
    if (a.jet) { Object.assign(data, prepJetAi(tk, pace, a.spec, lineBias, config.speedScale)); data.planeS = -Infinity; data.missAir = false; data.threat = false; data.dodge = false; }
    data.skill = skill; data.rng = rng; data.launch = launch;
    data.effort = rival ? lerp(A.EFFORT_MIN, 1, skill) : 1; a.handicap = data.effort;
    data.corner = 0; data.edge = false;                      // the corner and the open edge the mistakes were last drawn for (rule 8)
    data.lineBias = lineBias; data.atFinishedPace = !rival;
    data.missS = -Infinity; data.miss = false; data.late = 0;              // row misses (rule 2)
    data.overdrive = false;                                  // Overdrive held (rule 3)
    data.stuckTime = 0;                                      // stuck detection (rule 6)
    data.react = lerp(A.REACT[0], A.REACT[1], skill);        // weapons (rule 4)
    data.heldKind = null; data.heldFor = 0; data.condFor = 0;
    data.padTarget = makePadTarget(race, j);                 // pad targets (rule 1)
    data.others = { racers, aux };
    a.ai = data;
  }
}

/** Rule 1, as a function the driving controller calls in its step 2. Built once per racer. */
function makePadTarget(race, id) {
  const { tk, track } = race, L = tk.L, frames = track.frames;
  return (xT, i0, iLA) => {
    const c = race.racers[id], a = race.aux[id], g = a.ai;
    if (g.skill >= A.PAD_BOOST.SKILL_MIN) {
      const k = g.nextBoost[i0];
      if (k >= 0) {
        const p = track.pads[k], sNow = ((a.s % L) + L) % L;
        const d = (((p.tStart * L - sNow) % L) + L) % L;
        if (d <= A.PAD_BOOST.LOOK && Math.abs(p.x - xT) <= A.PAD_BOOST.DX) xT = p.x;
      }
    }
    if (c.capacitor < A.RECHARGE_BELOW && frames[iLA].padType === 'recharge') xT = frames[iLA].padX;
    return xT;
  };
}

/** Switch a racer to the finished pace (rule 7): new speed profile and line, same scratch and game state. */
function toFinishedPace(race, id) {
  const a = race.aux[id], g = a.ai;
  const fin = prepAi(race.tk, A.FINISHED_PACE, a.spec, g.branchPref, g.lineBias, race.config.speedScale);
  g.vs = fin.vs; g.xl = fin.xl; g.dz = fin.dz; g.br = fin.br; g.cz = fin.cz; g.pace = fin.pace; g.atFinishedPace = true; g.over = 1; g.slip = 0;
  if (a.jet) Object.assign(g, prepJetAi(race.tk, A.FINISHED_PACE, a.spec, g.lineBias, race.config.speedScale));
}

/** The chance that this rival gets something wrong whose chance at skill 0 is `base` (rule 8). */
function slipChance(race, id, base) {
  const M = A.MISTAKE, g = race.aux[id].ai;
  let p = base * (1 - g.skill);
  if (id > 0 && !race.playerAutopilot && !race.racers[0].finished) { const d = race.aux[id].s - race.aux[0].s; if (d > 0 && d < M.PRESSURE_DIST) p *= M.PRESSURE; }
  return p;
}
/** Rule 8: a corner just reached draws whether this rival comes in too fast, a road without rails whether it leaves it. */
function mistakes(race, id) {
  const M = A.MISTAKE, tk = race.tk, g = race.aux[id].ai, c = race.racers[id], i0 = frameIdx(tk, race.aux[id].s);
  if (g.cz[i0] !== g.corner) {
    g.corner = g.cz[i0]; g.over = 1;
    if (g.corner && g.rng() < slipChance(race, id, M.CORNER)) g.over = lerp(M.OVER[0], M.OVER[1], g.rng()) / Math.sqrt(g.pace);      // the plan's speed is sqrt(pace) of what the grip allows
  }
  const open = !tk.track.frames[i0].hasRails;
  if (open !== g.edge) {
    g.edge = open; g.slip = 0;
    if (open && g.rng() < slipChance(race, id, M.EDGE)) g.slip = (c.x >= 0 ? 1 : -1) * (tk.W[i0] / 2 + M.EDGE_OUT);
  }
}

const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));

/**
 * The game layer around aiDrive for racer `id` (rules 1 to 3 and 5 to 7; weapons, rule 4, arrive with slice 9).
 * Writes every field of `out` and returns it.
 */
export function drive(race, id, out) {
  const { tk, racers, aux, config } = race, c = racers[id], a = aux[id], g = a.ai;
  const dt = FIXED_DT, time = race.time - dt;               // the clock before this step's increment
  const finished = c.finished;
  if (finished && !g.atFinishedPace) toFinishedPace(race, id);
  // rule 2: a new row ahead draws whether this rival notices it late (a jet: whether it misses it)
  if (a.nextRowS !== g.missS) {
    g.missS = a.nextRowS; g.miss = a.nextRowK >= 0 && g.rng() < slipChance(race, id, A.MISTAKE.ROW);
    g.late = g.miss && !a.jet ? lerp(A.MISTAKE.LATE[0], A.MISTAKE.LATE[1], g.rng()) : 0;
  }
  // rule 8: mistakes in corners and on open edges, in play only
  if (!finished && !a.jet && c.respawnTimer === 0) mistakes(race, id);
  const cfg = DRIVE_CFG;
  cfg.drift = g.skill >= A.DRIFT_SKILL_MIN; cfg.avoid = !a.jet || !g.miss; cfg.late = g.late; cfg.others = g.others; cfg.padTarget = finished ? null : g.padTarget;
  if (a.jet) {
    // rule 2 in the air: a new plane ahead draws whether this rival misses its hazard
    if (a.jet.nextPlaneS !== g.planeS) { g.planeS = a.jet.nextPlaneS; g.missAir = a.jet.nextPlaneK >= 0 && g.rng() < slipChance(race, id, A.MISTAKE.ROW); }
    cfg.avoidAir = !g.missAir; cfg.rings = !finished && g.skill >= JA.RING_SKILL_MIN; cfg.elements = race.jetElements;
    jetDrive(c, a, tk, time, cfg, out);
  } else aiDrive(c, a, tk, time, cfg, out);
  // rule 3: Overdrive on long straights
  const i0 = frameIdx(tk, a.s);
  if (finished || c.isLimpMode || g.skill < A.OVERDRIVE.SKILL_MIN) g.overdrive = false;
  else if (!g.overdrive) { if (c.capacitor >= A.OVERDRIVE.START && g.straightAhead[i0] >= A.OVERDRIVE.STRAIGHT) g.overdrive = true; }
  else if (c.capacitor <= A.OVERDRIVE.STOP || g.straightAhead[i0] < A.OVERDRIVE.STRAIGHT_STOP) g.overdrive = false;
  out.overdrive = g.overdrive;
  out.fire = false; out.absorb = false;
  // rule 4: weapons in Combat mode, each condition held for the reaction time; none after the finish (rule 7)
  if (config.mode === 'combat' && !finished) weapons(race, id, out, dt);
  // jets: a barrel roll under a seeker (each new threat draws once whether this rival sees it coming), or for the
  // Vortex burst on a long straight with charge to spare
  out.roll = 0;
  if (a.jet && !finished) {
    const threat = config.mode === 'combat' && threatDistance(race, id) < JA.ROLL.THREAT;
    if (threat && !g.threat) g.dodge = g.rng() < JA.ROLL.DODGE_BASE + JA.ROLL.DODGE_SKILL * g.skill;
    g.threat = threat;
  }
  if (a.jet && !finished && g.skill >= JA.ROLL.SKILL_MIN && c.barrelTimer === 0 && c.barrelCooldown === 0 && !c.isLimpMode && c.capacitor > J.ROLL_COST) {
    const burst = c.capacitor >= JA.ROLL.ABOVE && c.boostTimer === 0 && !c.isScraping && g.straightAhead[i0] >= JA.ROLL.STRAIGHT;
    if ((g.threat && g.dodge) || burst) {
      const side = c.x > 0 ? -1 : 1, lim = tk.jet.xs[i0] - JA.ROLL.ROOM;      // toward the middle of the corridor
      if (Math.abs(c.x + side * J.ROLL_SIDE) <= lim) out.roll = side;
    }
  }
  // rule 5: rubber band toward the player (off when disabled or when the player is on autopilot), around the rival's own effort
  if (id > 0 && A.RUBBER.ENABLED && !race.playerAutopilot) {
    const gap = (racers[0].progress - c.progress) * tk.L;
    const R = A.RUBBER, near = clamp((Math.abs(gap) - R.NEAR) / (R.FAR - R.NEAR), 0, 1);
    const target = g.effort * (gap > 0 ? 1 + lerp(R.FAST[0], R.FAST[1], g.skill) * near : 1 - lerp(R.SLOW[0], R.SLOW[1], g.skill) * near);
    a.handicap = damp(a.handicap, target, R.LAMBDA, dt);
  } else a.handicap = g.effort;
  // rule 6: stuck below 3 m/s for 3 s -> respawn
  out.respawn = false;
  if (!finished && c.respawnTimer === 0 && c.speed < A.STUCK.SPEED) {
    g.stuckTime += dt;
    if (g.stuckTime >= A.STUCK.TIME) { out.respawn = true; g.stuckTime = 0; }
  } else g.stuckTime = 0;
  return out;
}
const DRIVE_CFG = { drift: true, avoid: true, late: 0, others: null, padTarget: null, avoidAir: true, rings: false, elements: null };

// ------------------------------------------------------------------------------------------------ rule 4: weapons
const BLOCK_HALF = TUNING.combat.BLOCK_HALF;

/** A racer a bolt would hit now: within 120 m ahead and 1.5 m across, same branch, no blocking row between (05 §5.8). */
function boltTarget(race, id) {
  const { racers, aux, tk } = race, c = racers[id], a = aux[id], L = tk.L;
  if (a.jet) return jetAim(race, id, A.BOLT.RANGE, COS_AIM) >= 0;          // a jet: a rival the bolt would be aimed at
  for (let j = 0; j < racers.length; j++) {
    const o = racers[j];
    if (j === id || o.respawnTimer > 0 || o.finished || o.isGhost) continue;
    if (c.branch && o.branch && c.branch !== o.branch) continue;
    const d = (((aux[j].s - a.s) % L) + L) % L;
    if (!(d > 0 && d <= A.BOLT.RANGE) || Math.abs(o.x - c.x) >= A.BOLT.LATERAL) continue;
    if (a.nextRowK >= 0 && a.nextRowS < a.s + d && rowBlocker(tk.rows[a.nextRowK], c.x, race.env.time, BLOCK_HALF, race.brokenUntil, race.panelsDown)) continue;
    return true;
  }
  return false;
}

/** A racer within 40 m behind and 3 m across. */
function mineVictim(race, id) {
  const { racers, aux, tk } = race, c = racers[id], a = aux[id], L = tk.L;
  for (let j = 0; j < racers.length; j++) {
    const o = racers[j];
    if (j === id || o.respawnTimer > 0 || o.finished || o.isGhost) continue;
    const d = (((a.s - aux[j].s) % L) + L) % L;
    if (d > 0 && d <= A.MINE.BEHIND && Math.abs(o.x - c.x) < A.MINE.LATERAL && (!a.jet || Math.abs(o.y - c.y) < A.MINE.LATERAL)) return true;
  }
  return false;
}

function weapons(race, id, out, dt) {
  const c = race.racers[id], g = race.aux[id].ai, w = c.heldWeapon;
  if (w !== g.heldKind) { g.heldKind = w; g.heldFor = 0; g.condFor = 0; }
  if (!w || c.respawnTimer > 0) return;
  g.heldFor += dt;
  let cond = false;
  if (w === 'PLASMA_BOLT') cond = boltTarget(race, id);
  else if (w === 'SEEKER_MISSILE') cond = seekerTarget(race, id) >= 0;
  else if (w === 'SHOCK_MINE') cond = (!c.isAirborne || c.vehicleType === 'jet') && (g.heldFor >= A.MINE.HOLD || mineVictim(race, id));
  else if (w === 'AEGIS_SHIELD') cond = threatDistance(race, id) < A.AEGIS.THREAT || g.heldFor >= A.AEGIS.HOLD;
  g.condFor = cond ? g.condFor + dt : 0;
  if (g.condFor >= g.react - 1e-9) out.fire = true;
  else if (c.capacitor < A.ABSORB.BELOW && g.heldFor >= A.ABSORB.HOLD) out.absorb = true;
}
