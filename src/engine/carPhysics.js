// src/engine/carPhysics.js — the car solver (plan 05 sections 5.2 and 5.3; reference physics.mjs).
//
// Track space (s, x, y) at the fixed step. Public state lives in RacerState, everything private in race.aux[id]
// (02 section 2.6). The solver reads modifiers that flowEnergy.pre computed (aux.accelMul, gripMul, steerMul,
// speedBonus, handicap, throttleLock) and reports what happened in aux.out. It never calls presentation code:
// events go through env.emit. A step allocates nothing.

import { RACE_EVENTS, wrap01 } from '../contracts.js';
import { clamp, lerp } from './prng.js';
import { tilt } from './trackProfile.js';
import { prepRows, MIN_SPACING } from './obstacles.js';
import { stepSpin, stepKick, stepSpinOut } from './impact.js';
import { TUNING } from './tuning.js';

const C = TUNING.car;
const EV = RACE_EVENTS;

// ------------------------------------------------------------------------------------------------ per-track data (05 §5.2)
/**
 * Per-track physics data for one race. `minSpacing` is the obstacle row spacing the race asks for (05 section 5.9);
 * unit tests and the lap harness call it with one argument.
 */
export function prepTrack(track, minSpacing = MIN_SPACING) {
  const f = track.frames, N = f.length, L = track.length, ds = L / N;
  const arr = (fn) => { const o = new Float64Array(N); for (let i = 0; i < N; i++) o[i] = fn(f[i]); return o; };
  const tk = {
    track, N, L, ds, minSpacing,
    kL: arr((q) => q.curveLat), kV: arr((q) => q.curveVert), W: arr((q) => q.width),
    Ty: arr((q) => q.tangent.y), Ny: arr((q) => q.normal.y), By: arr((q) => q.binormal.y),
    blend: arr((q) => q.profileBlend), extra: arr((q) => (q.profileType === 'split' ? q.splitOffset - q.width / 4 : 0)), lift: arr((q) => q.splitLift),
  };
  // metres from each frame to the next split frame (0 inside a split, Infinity when the track has none)
  tk.toSplit = new Float64Array(N).fill(Infinity);
  { let d = Infinity; for (let pass = 0; pass < 2; pass++) for (let i = N - 1; i >= 0; i--) { d = f[i].profileType === 'split' ? 0 : d + ds; tk.toSplit[i] = d; } }
  // gap and pad lookup by frame
  tk.gapOf = new Int16Array(N).fill(-1);
  track.gaps.forEach((g, k) => {
    const a = Math.round(g.tStart * N); let b = Math.round(g.tEnd * N); if (b <= a) b += N;
    for (let i = a; i < b; i++) tk.gapOf[i % N] = k;
  });
  tk.padOf = new Int16Array(N).fill(-1);
  track.pads.forEach((p, k) => { for (let i = Math.ceil(p.tStart * N - 1e-9); i < N && i / N < p.tEnd; i++) tk.padOf[i] = k; });
  // crest hops may start only where the frame under the car and the next one are plain railed road (curvature is sampled
  // between the two) and no gap or railless frame lies within HOP_CLEAR metres ahead, scaled like the row spacing
  const plain = (q) => q.profileType === 'open' && q.hasRails && !q.isGap;
  tk.hopOk = new Uint8Array(N);
  {
    const clearFrames = Math.ceil(C.HOP_CLEAR * Math.max(1, minSpacing / MIN_SPACING) / ds); let ahead = 1e9;
    for (let pass = 0; pass < 2; pass++) for (let i = N - 1; i >= 0; i--) {
      ahead = (f[i].isGap || !f[i].hasRails) ? 0 : ahead + 1;
      if (pass === 1) tk.hopOk[i] = plain(f[i]) && plain(f[(i + 1) % N]) && ahead > clearFrames ? 1 : 0;
    }
  }
  // the obstacle rows that are active in this race
  tk.rows = prepRows(track, minSpacing);
  return tk;
}

/** Linear interpolation of a per-frame array at fractional frame position q = s / ds (wraps both ways). */
export function sample(arr, q) {
  const N = arr.length, i0 = Math.floor(q), fr = q - i0;
  return arr[((i0 % N) + N) % N] * (1 - fr) + arr[(((i0 + 1) % N) + N) % N] * fr;
}

/** Index of the frame under unwrapped arc position s. Discrete properties come from this frame. */
export const frameIdx = (tk, s) => ((Math.floor(s / tk.ds) % tk.N) + tk.N) % tk.N;

/**
 * The grip factor of the optional spec fields (contract set 4). highSpeedGrip fades in from HSG_V0 to HSG_V1, where
 * vRef is the speed at speedScale 1; bankedGrip fades in as the road normal leaves the vertical (nY is 1 on level road
 * and 0 on a wall). Exactly 1 for a spec with both fields at 1. The rivals' speed profile (ai.prepAi) uses it too.
 */
export function specGrip(sp, vRef, nY) {
  const hs = clamp((vRef - C.HSG_V0) / (C.HSG_V1 - C.HSG_V0), 0, 1), bank = clamp(1 - nY, 0, 1);
  return (1 + (sp.highSpeedGrip - 1) * hs) * (1 + (sp.bankedGrip - 1) * bank);
}

// ------------------------------------------------------------------------------------------------ helpers
/**
 * Timed boosts never add up: a new one replaces the active one only when it carries more remaining impulse
 * (power x time). Emits `boost` when it does.
 */
export function giveBoost(state, env, power, time, detail) {
  if (power * time > state.boostPower * state.boostTimer) {
    state.boostPower = power; state.boostTimer = time;
    env.emit(EV.BOOST, state.id, power, detail, -1);
  }
}

function endDrift(state) { state.driftDir = 0; state.driftCharge = 0; state.driftTier = 0; }

const LIM = [0, 0];
const isSplit = (fr, extra, lift) => fr.profileType === 'split' && (extra > C.SPLIT_ACTIVE || lift > C.SPLIT_ACTIVE);
/** How far across the road the middle of a car can be: [lo, hi] between the rails, or of its branch of a split. */
function lateralRange(split, W, extra, lift, branch, out) {
  if (split) {
    const inner = extra + C.CAR_HALF * Math.min(1, Math.max(extra, lift) / C.SPLIT_EASE), outer = W / 2 + extra - C.CAR_HALF;
    if (branch > 0) { out[0] = inner; out[1] = outer; } else { out[0] = -outer; out[1] = -inner; }
  } else { out[1] = W / 2 - C.CAR_HALF; out[0] = -out[1]; }
}
/** The same at arc position s, for the contacts; false where there is no rail to hold a car. */
export function roadLimits(tk, s, branch, out) {
  const q = s / tk.ds, fr = tk.track.frames[frameIdx(tk, s)], extra = sample(tk.extra, q), lift = sample(tk.lift, q), split = isSplit(fr, extra, lift);
  lateralRange(split, sample(tk.W, q), extra, lift, branch, out);
  return fr.hasRails || split;
}

// ------------------------------------------------------------------------------------------------ the step (05 §5.3)
function step(state, input, env, dt) {
  const aux = env.aux[state.id], sp = aux.spec;
  if (sp.type !== 'car') throw new Error(`carSolver: vehicle type '${sp.type}' is not a car`);
  const tk = env.tk, cfg = env.config, track = tk.track, id = state.id, emit = env.emit;
  const out = aux.out;
  out.driftReleased = -1; out.landed = 0; out.wallImpact = 0; out.wrecked = false;

  // 1. sample the track
  const q = aux.s / tk.ds, i0 = frameIdx(tk, aux.s), fr = track.frames[i0];
  const kb = sample(tk.kL, q), kn = sample(tk.kV, q), W = sample(tk.W, q);
  const Ty = sample(tk.Ty, q), NyC = sample(tk.Ny, q), ByC = sample(tk.By, q);
  const blend = sample(tk.blend, q), extra = sample(tk.extra, q), lift = sample(tk.lift, q);

  // 2. grip parameters
  const sgf = sp.surfaceGripFactor;
  const muEff = sp.lateralGrip * lerp(C.MU_HOVER, C.MU_TACTILE, sgf), ls = lerp(C.LOADSENS_HOVER, C.LOADSENS_TACTILE, sgf);
  const betaLin = lerp(C.BETA_LIN_HOVER, C.BETA_LIN_TACTILE, sgf);

  // 3. steering slew
  const target = clamp(input.steer * aux.steerMul, -1, 1);
  const rising = Math.abs(target) > Math.abs(state.steer) && target * state.steer >= 0;
  const rate = (rising ? C.STEER_RATE_IN : C.STEER_RATE_OUT) * dt;
  state.steer += clamp(target - state.steer, -rate, rate);
  const steer = state.steer;

  // 4. local surface orientation (profile tilt)
  const th = tilt(fr.profileType, W, blend, state.x), cth = Math.cos(th), sth = Math.sin(th);
  const exY = ByC * cth + NyC * sth, nY = NyC * cth - ByC * sth;
  const v = state.speed;

  // 5. progress rate
  const sdot = (v * Math.cos(aux.psiV)) / Math.max(C.SDOT_DEN_MIN, 1 - kb * state.x);

  // 6. speed ceiling
  let mult = Math.min(1 + aux.speedBonus + (state.boostTimer > 0 ? state.boostPower : 0), C.VEFF_MULT_CAP);
  if (state.isLimpMode) mult *= TUNING.energy.LIMP_SPEED;
  const Veff = sp.topSpeed * cfg.speedScale * mult * aux.handicap;
  const thr = aux.throttleLock ? 0 : clamp(input.throttle, 0, 1);

  // 7. launch and crest hops (at most one case applies)
  if (fr.isGap && (!state.isAirborne || aux.hop)) {
    // (a) ramp launch; a car that hops into a gap frame is launched from where it is
    const g = tk.gapOf[i0], gl = g >= 0 ? track.gaps[g].length : C.GAP_DEFAULT;
    const vyL = clamp(Math.max(C.RAMP_K * v, (C.G_AIR * (gl + C.GAP_MARGIN)) / (2 * Math.max(v, C.V_FLOOR))), 0, C.VY_MAX);
    if (aux.hop) { state.vy = Math.max(state.vy, vyL); aux.hop = false; } else { state.vy = vyL; state.y = 0.001; }
    state.isAirborne = true; state.pitch = 0; aux.pitchVel = 0; aux.fallCause = '';
    if (state.driftDir !== 0) { endDrift(state); emit(EV.DRIFT_CANCEL, id, 0, '', -1); }
    emit(EV.JUMP_LAUNCH, id, state.vy, '', -1);
  } else if (!state.isAirborne && !aux.hopArmed) {
    // (b) one hop per crest: re-arm once the road stops falling away
    if (-kn * v * v < C.G_AIR) aux.hopArmed = true;
  } else if (!state.isAirborne && cfg.crestHops && tk.hopOk[i0] === 1 && nY >= C.HOP_NY_MIN && -kn * v * v > sp.magDownforce + C.G_LOAD * nY) {
    // (c) crest hop: the road falls away faster than the mag-lock and gravity can hold the car down
    state.isAirborne = true; aux.hop = true; aux.hopTime = 0; aux.hopArmed = false;
    state.y = 0.001; state.vy = 0; state.pitch = 0; aux.pitchVel = 0; aux.fallCause = '';
    if (state.driftDir !== 0) { // paid out, not cancelled: a hop is not signposted the way a ramp is
      const tier = state.driftTier;
      if (tier > 0) giveBoost(state, env, C.DRIFT_BOOST[tier].power, C.DRIFT_BOOST[tier].time, 'drift');
      out.driftReleased = tier; endDrift(state); emit(EV.DRIFT_RELEASE, id, tier, 'crest', -1);
    }
    emit(EV.JUMP_LAUNCH, id, 0, 'crest', -1);
  }

  if (state.isAirborne) {
    // 8a. airborne
    if (aux.hop) {
      aux.hopTime += dt;   // the crest lifts the car for HOP_LIFT_TIME only; then the mag-lock pulls it back like any airborne car
      state.vy += ((aux.hopTime <= C.HOP_LIFT_TIME ? clamp(-kn * v * v, 0, C.HOP_LIFT_MAX) : 0) - C.G_AIR) * dt;
    } else state.vy -= C.G_AIR * dt;
    state.y += state.vy * dt;
    state.speed = Math.max(0, v - C.AIR_DRAG * v * v * dt);
    aux.psiV += (-kb * sdot + C.AIR_STEER * steer) * dt;
    aux.beta *= Math.exp(-C.AIR_BETA_LAMBDA * dt);
    if (aux.hop) { aux.pitchVel = 0; state.pitch = clamp(C.HOP_PITCH_K * state.vy, -C.HOP_PITCH_MAX, C.HOP_PITCH_MAX); }
    else {
      const tgt = clamp(input.pitch, -1, 1) * sp.airPitchAuthority + (aux.falling ? 0 : C.PITCH_BIAS);
      aux.pitchVel += (tgt - aux.pitchVel) * (1 - Math.exp(-C.PITCH_LAMBDA * dt));
      state.pitch = clamp(state.pitch + aux.pitchVel * dt, -C.PITCH_MAX, C.PITCH_MAX);
    }
    if (state.y <= 0 && state.vy < 0) {
      const offRoad = fr.isGap || (!fr.hasRails && Math.abs(state.x) > W / 2 + C.EDGE_FALL);
      if (offRoad || aux.falling) {
        if (!aux.falling) { aux.falling = true; aux.fallCause = fr.isGap ? 'gap' : 'abyss'; }
        aux.hop = false;
        // a fall ends at its depth, or against the far side: where the road is whole again a car under it would drive
        // through the deck and the land. race.js then calls wreck(racer, aux.fallCause)
        const open = fr.isGap || !fr.hasRails;
        if (state.y < -C.FALL_DEPTH || (!open && state.y < -C.FALL_LIP)) out.wrecked = true;
      } else if (aux.hop) {
        // end of a crest hop: no boost, no penalty
        const impact = -state.vy;
        state.isAirborne = false; aux.hop = false; state.y = 0; state.vy = 0; state.pitch = 0; aux.pitchVel = 0;
        out.landed = 4; aux.suspVel -= C.SUSP_LAND_K * impact;
        emit(EV.JUMP_LAND, id, impact, 'hop', -1);
      } else {
        // touchdown
        const impact = -state.vy, err = Math.abs(state.pitch);
        state.isAirborne = false; state.y = 0; state.vy = 0; state.pitch = 0; aux.pitchVel = 0;
        let detail;
        const win = C.LAND_WINDOW * sp.landingStability, perf = C.LAND_PERFECT * sp.landingStability;
        if (err <= win) {
          const u = clamp((err - perf) / (win - perf), 0, 1);
          giveBoost(state, env, lerp(C.LAND_BOOST[0], C.LAND_BOOST[1], u) * sp.landingBoost, C.LAND_BOOST_TIME, 'landing');
          out.landed = err <= perf ? 3 : 2; detail = out.landed === 3 ? 'perfect' : 'clean';
        } else {
          state.speed *= C.HARD_LANDING_SPEED; out.landed = 1; detail = 'hard';
        }
        aux.suspVel -= C.SUSP_LAND_K * impact;
        emit(EV.JUMP_LAND, id, impact, detail, -1);
      }
    }
  } else {
    // 8b. grounded
    const load = Math.max(C.LOAD_MIN, sp.magDownforce + ls * (C.G_LOAD * nY + clamp(kn * v * v, C.LOAD_CURVE_MIN, C.LOAD_CURVE_MAX)));
    const aG = muEff * load * aux.gripMul * specGrip(sp, v / cfg.speedScale, nY);
    const aGravX = -C.G_LAT * exY;
    // drift state machine (raw input.steer for entry)
    if (state.driftDir === 0 && input.airBrake && Math.abs(input.steer) >= C.DRIFT_STEER_MIN && v >= C.DRIFT_V_MIN) {
      state.driftDir = Math.sign(input.steer); state.driftCharge = 0; state.driftTier = 0; emit(EV.DRIFT_START, id, 0, '', -1);
    } else if (state.driftDir !== 0 && !input.airBrake) {
      const tier = state.driftTier;
      if (tier > 0) giveBoost(state, env, C.DRIFT_BOOST[tier].power, C.DRIFT_BOOST[tier].time, 'drift');
      out.driftReleased = tier; endDrift(state); emit(EV.DRIFT_RELEASE, id, tier, '', -1);
    } else if (state.driftDir !== 0 && v < C.DRIFT_V_EXIT) {
      endDrift(state); emit(EV.DRIFT_CANCEL, id, 0, '', -1);
    }
    let scrub, visTarget = 0, aLat;
    if (state.driftDir !== 0) {
      const dir = state.driftDir, sIn = clamp(steer * dir, -1, 1);      // +1 = steering into the drift
      aLat = dir * aG * (C.DRIFT_GRIP_BASE + C.DRIFT_GRIP_STEER * sIn);
      aux.psiV += ((aLat + aGravX) / Math.max(v, C.V_MIN_DYN) + dir * sp.airBrakeTurnRate - kb * sdot) * dt;
      aux.beta = dir * betaLin;
      visTarget = dir * (C.DRIFT_SLIP_BASE + C.DRIFT_SLIP_STEER * Math.max(0, sIn)) * (sp.maxSlipAngle / C.DRIFT_SLIP_REF);
      scrub = (C.DRIFT_SCRUB_BASE + C.DRIFT_SCRUB_K * Math.abs(aLat) * Math.sin(Math.min(1, Math.abs(aux.beta + aux.driftVis)))) * sp.driftScrub;
      state.driftCharge += sp.driftChargeRate * clamp(C.DRIFT_GRIP_BASE + C.DRIFT_GRIP_STEER * sIn, C.DRIFT_CHARGE_MIN, C.DRIFT_CHARGE_MAX) * dt;
      const tier = state.driftCharge >= C.DRIFT_T2 ? 2 : state.driftCharge >= C.DRIFT_T1 ? 1 : 0;
      if (tier > state.driftTier) { state.driftTier = tier; emit(EV.DRIFT_TIER, id, tier, '', -1); }
    } else {
      let psiH = aux.psiV + aux.beta;                                     // body heading
      const wMax = Math.min(aG / Math.max(v, C.V_STEER_REF), C.OMEGA_MAX);
      const assist = Math.abs(steer) < C.STEER_DEADZONE ? C.K_AUTO * psiH : 0;
      psiH += (steer * wMax - kb * sdot - assist) * dt;
      const aTire = aG * clamp((psiH - aux.psiV) / betaLin, -1, 1);
      aux.psiV += ((aTire + aGravX) / Math.max(v, C.V_MIN_DYN) - kb * sdot) * dt;
      let beta = psiH - aux.psiV; if (Math.abs(beta) > C.BETA_MAX) beta = Math.sign(beta) * C.BETA_MAX;
      aux.beta = beta;
      scrub = C.SCRUB_K * Math.abs(aTire) * Math.abs(Math.sin(beta));
      aLat = aTire;
    }
    aux.driftVis += (visTarget - aux.driftVis) * (1 - Math.exp(-C.DRIFT_VIS_LAMBDA * dt));
    aux.aLat = aLat; aux.aG = aG;
    const brk = clamp(input.brake, 0, 1);
    const aLong = thr * sp.accel * aux.accelMul * (1 - (v / Veff) ** 2) - (1 - thr) * (C.C_ROLL + sp.aerodynamicDrag * v * v)
      - brk * C.BRAKE - (input.airBrake && state.driftDir === 0 ? C.AIRBRAKE_DECEL : 0) - C.G_SLOPE * Ty - scrub;
    state.speed = Math.max(0, v + aLong * dt);
  }

  // 9. integrate position
  aux.psiV = clamp(aux.psiV, -C.PSI_MAX, C.PSI_MAX);
  state.x += (state.speed * Math.sin(aux.psiV) + aux.kickX) * dt;       // contact pass: plus the knock of a contact (0 otherwise)
  aux.s += (sdot + aux.kickS) * dt;
  if (aux.kickS !== 0 || aux.kickX !== 0) stepKick(aux, dt);

  // 10. boost timer
  if (state.boostTimer > 0) { state.boostTimer -= dt; if (state.boostTimer <= 0) { state.boostTimer = 0; state.boostPower = 0; } }

  // 11. lateral limits: rails, split branches, open edges
  const splitActive = isSplit(fr, extra, lift);
  if (splitActive) { if (state.branch === 0) state.branch = state.x >= 0 ? 1 : -1; } else state.branch = 0;
  lateralRange(splitActive, W, extra, lift, state.branch, LIM);
  const lo = LIM[0], hi = LIM[1];
  state.isScraping = false;
  if (!fr.hasRails && !splitActive) {
    if (!state.isAirborne && Math.abs(state.x) > W / 2 + C.EDGE_FALL) {   // over an open edge (abyss bridge)
      state.isAirborne = true; aux.falling = true; aux.fallCause = 'abyss'; state.vy = 0; state.y = -0.001;
      aux.hop = false; if (state.driftDir !== 0) endDrift(state);
    }
  } else if (!aux.falling && (state.x > hi || state.x < lo)) {            // a car already falling is not caught by a rail
    const side = state.x > hi ? 1 : -1, pen = side > 0 ? state.x - hi : lo - state.x;
    state.x = side > 0 ? hi : lo;
    if (state.isAirborne) { if (Math.sin(aux.psiV) * side > 0) aux.psiV = 0; if (aux.kickX * side > 0) aux.kickX = 0; }
    else {
      // The rail only costs speed while the car presses on it. `closing` is the car's own speed into the rail,
      // `pen / dt` the same seen from a rail that moves in (a narrowing road). A car that runs along the rail with
      // nothing pushing it there is not scraping.
      const closing = Math.max(0, (state.speed * Math.sin(aux.psiV) + aux.kickX) * side), press = Math.max(closing, pen / dt);
      if (press > C.WALL_TOUCH) {
        state.isScraping = true;
        state.speed = Math.max(0, state.speed - C.WALL_IMPACT_LOSS * closing - C.WALL_DECEL * Math.min(1, press / C.WALL_PRESS_REF) * dt);
        if (closing > C.WALL_GRAZE) { out.wallImpact = closing; emit(EV.WALL_SCRAPE, id, closing, '', -1); }
        if (state.driftDir !== 0) { endDrift(state); emit(EV.DRIFT_CANCEL, id, 0, '', -1); }
      }
      // a real impact leaves the rail again with a little of its closing speed; a graze just stops closing
      if (closing > 0) aux.psiV = closing > C.WALL_GRAZE ? -side * Math.asin(Math.min(C.WALL_REBOUND * closing, C.WALL_REBOUND_MAX) / Math.max(state.speed, C.V_MIN_DYN)) : 0;
      if (aux.kickX * side > 0) aux.kickX = 0;
      if (aux.beta * side > 0) aux.beta = 0;      // the body turns along the rail, so a released stick leaves it
    }
  }

  // 12. cosmetics (never feed back into the physics)
  const grounded = !state.isAirborne;
  const rollTarget = grounded ? clamp((C.ROLL_GAIN * aux.aLat) / aux.aG + C.ROLL_DRIFT * state.driftDir, -C.ROLL_MAX, C.ROLL_MAX) : 0;
  aux.rollVis += (rollTarget - aux.rollVis) * (1 - Math.exp(-C.ROLL_LAMBDA * dt));
  const sag = state.isAirborne ? C.SUSP_MAX : -C.SUSP_LOAD_K * clamp(kn * v * v, C.LOAD_CURVE_MIN, C.LOAD_CURVE_MAX);
  aux.suspVel += (-C.SUSP_OMEGA * C.SUSP_OMEGA * (state.suspension - sag) - 2 * C.SUSP_ZETA * C.SUSP_OMEGA * aux.suspVel) * dt;
  state.suspension = clamp(state.suspension + aux.suspVel * dt, C.SUSP_MIN, C.SUSP_MAX);

  // 13. public state
  state.t = wrap01(aux.s / tk.L);
  state.vx = state.speed * Math.sin(aux.psiV);
  state.yawSlip = aux.beta + aux.driftVis + stepSpin(aux, dt) + stepSpinOut(state, aux, dt);    // contact pass: plus the fishtail or the spin after a hit (0 otherwise)
  state.throttle = thr;
  state.roll = aux.rollVis;
  if (grounded) aux.lastGroundS = aux.s;
}

/** The car's VehicleSolver (02 section 2.4). race.js registers it under 'car'. */
export const carSolver = Object.freeze({ type: 'car', step });
