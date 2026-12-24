// src/engine/flowEnergy.js — Flow, the Capacitor, Overdrive, Limp Mode, pads, slipstream and the start launch
// (plan 05 section 5.4).
//
// pre() runs before the solver and computes the modifiers it reads; post() runs after it and turns what happened
// (aux.out, contact, pads) into Flow and charge; slipstream() runs once per step after every racer has been stepped.
// This module imports neither combat.js nor race.js: weapons are granted through env.grantWeapon, events go out
// through env.emit.

import { RACE_EVENTS } from '../contracts.js';
import { clamp } from './prng.js';
import { giveBoost, frameIdx } from './carPhysics.js';
import { TUNING } from './tuning.js';

const F = TUNING.flow, E = TUNING.energy, B = TUNING.boost, LN = TUNING.launch, S = TUNING.slip, C = TUNING.car, J = TUNING.jet;
const EV = RACE_EVENTS;

/** On the road: grounded, or in a crest hop (05 section 5.2). */
export const onRoad = (state, aux) => !state.isAirborne || aux.hop;

// ------------------------------------------------------------------------------------------------ helpers
/** Add Flow progress; every full unit raises the multiplier by one, up to FLOW 5. */
export function addFlow(state, aux, env, weight) {
  state.flowProgress += weight * aux.spec.flowComboGain; aux.flowIdle = 0;
  while (state.flowProgress >= 1 && state.flowMultiplier < 5) {
    state.flowMultiplier += 1; state.flowProgress -= 1;
    env.emit(EV.FLOW_UP, state.id, state.flowMultiplier, '', -1);
  }
  if (state.flowMultiplier === 5) state.flowProgress = Math.min(state.flowProgress, 1);
}

/** Drop the multiplier back to 1 (a scrape, a heavy hit, a wreck; never a bump). */
export function resetFlow(state, env) {
  if (state.flowMultiplier > 1 || state.flowProgress > 0) {
    state.flowMultiplier = 1; state.flowProgress = 0;
    env.emit(EV.FLOW_RESET, state.id, 0, '', -1);
  }
}

/** The Capacitor is empty: Limp Mode for spec.limpDuration seconds; Overdrive is forced off and needs a fresh press. */
export function enterLimp(state, aux, env) {
  state.capacitor = 0; state.isLimpMode = true; state.limpTimer = aux.spec.limpDuration;
  if (state.isOverdrive) { state.isOverdrive = false; env.emit(EV.OVERDRIVE_OFF, state.id, 0, '', -1); aux.overdriveLatch = true; }
  env.emit(EV.LIMP_ENTER, state.id, 0, '', -1);
}

// ------------------------------------------------------------------------------------------------ before the solver
export function pre(state, aux, input, env, dt) {
  const spec = aux.spec;
  // 1. timers
  state.stunTimer = Math.max(0, state.stunTimer - dt);
  state.empTimer = Math.max(0, state.empTimer - dt);
  state.invulnTimer = Math.max(0, state.invulnTimer - dt);
  aux.stallTimer = Math.max(0, aux.stallTimer - dt);
  // 2. Limp expiry
  if (state.isLimpMode) {
    state.limpTimer -= dt;
    if (state.limpTimer <= 0) {
      state.isLimpMode = false; state.limpTimer = 0;
      state.capacitor = Math.max(state.capacitor, E.LIMP_REBOOT);
      env.emit(EV.LIMP_EXIT, state.id, 0, '', -1);
    }
  }
  // 3. Overdrive
  const allowed = !state.isLimpMode && state.empTimer === 0 && !state.finished;
  if (!input.overdrive) aux.overdriveLatch = false;
  if (state.isOverdrive && (!input.overdrive || !allowed)) {
    state.isOverdrive = false; env.emit(EV.OVERDRIVE_OFF, state.id, 0, '', -1);
    if (input.overdrive) aux.overdriveLatch = true;          // forced off: needs a fresh press
  } else if (!state.isOverdrive && input.overdrive && allowed && !aux.overdriveLatch && state.capacitor >= E.OVERDRIVE_MIN_START) {
    state.isOverdrive = true; env.emit(EV.OVERDRIVE_ON, state.id, 0, '', -1);
  }
  // 4. modifiers for the solver
  aux.speedBonus = F.SPEED_PER_TIER * (state.flowMultiplier - 1) + (state.isOverdrive ? spec.overdriveSpeedBonus : 0) + S.BONUS * state.slipstream;
  aux.accelMul = (1 + (state.boostTimer > 0 ? C.BOOST_ACCEL_BONUS : 0) + (state.isOverdrive ? C.OVERDRIVE_ACCEL_BONUS : 0)) * env.config.speedScale;
  aux.gripMul = state.isLimpMode ? E.LIMP_GRIP : 1;
  aux.steerMul = state.stunTimer > 0 ? E.STUN_STEER : 1;
  aux.throttleLock = aux.stallTimer > 0;
}

// ------------------------------------------------------------------------------------------------ after the solver
export function post(state, aux, input, env, dt) {
  const spec = aux.spec, out = aux.out, tk = env.tk;
  // 1. solver outcomes
  if (out.driftReleased === 1) addFlow(state, aux, env, F.W_DRIFT_T1);
  else if (out.driftReleased === 2) addFlow(state, aux, env, F.W_DRIFT_T2);
  if (out.landed === 3) addFlow(state, aux, env, F.W_LANDING_PERFECT);
  else if (out.landed === 2) addFlow(state, aux, env, F.W_LANDING_CLEAN);
  else if (out.landed === 1) state.capacitor -= E.HARD_LANDING_DRAIN;
  else if (out.landed === 4 && aux.hopTime >= F.HOP_MIN_TIME) addFlow(state, aux, env, F.W_HOP);   // a real hop, not a brush over a kink
  // 2. wall scraping
  aux.scrapeTime = state.isScraping ? aux.scrapeTime + dt : 0;
  if (aux.scrapeTime >= F.SCRAPE_RESET_TIME || out.wallImpact >= F.SCRAPE_RESET_IMPACT) resetFlow(state, env);
  if (state.isScraping) state.capacitor -= spec.wallScrapeDrain * dt;
  // 3. pads: on the road only (a jet: below PAD_CEIL), never after the finish
  let p = -1;
  if ((aux.jet ? state.y <= J.PAD_CEIL : onRoad(state, aux)) && !state.finished) {
    const k = tk.padOf[frameIdx(tk, aux.s)];
    if (k >= 0) { const pad = env.track.pads[k]; if (Math.abs(state.x - pad.x) <= pad.halfWidth + E.PAD_REACH) p = k; }
  }
  const entering = p >= 0 && p !== aux.padId;
  aux.padId = p;
  if (p >= 0) {
    const type = env.track.pads[p].type;
    if (type === 'boost') {
      if (entering) { giveBoost(state, env, B.PAD.power, B.PAD.time, 'pad'); env.emit(EV.PAD, state.id, 0, 'boost', -1); }
    } else if (type === 'weapon') {
      if (entering) {
        env.emit(EV.PAD, state.id, 0, 'weapon', -1);
        if (env.config.mode === 'combat') { if (state.heldWeapon === null && env.grantWeapon) env.grantWeapon(state); }
        else state.capacitor += E.PAD_WEAPON_SPEED_MODE * spec.padRecharge;
      }
    } else if (type === 'recharge') {
      state.capacitor += E.PAD_RECHARGE_RATE * spec.padRecharge * dt;
      if (entering) env.emit(EV.PAD, state.id, 0, 'recharge', -1);
    }
  }
  // 4. Overdrive drain ; 5. passive recharge ; 6. clamp
  if (state.isOverdrive) state.capacitor -= spec.overdriveDrain * dt;
  else if (!state.isLimpMode && !state.isScraping) state.capacitor += spec.passiveRecharge * dt;
  state.capacitor = clamp(state.capacitor, 0, spec.capacitorMax);
  // 7. Limp trigger (reaching 0 again while in Limp Mode does nothing)
  if (state.capacitor <= 0 && !state.isLimpMode) enterLimp(state, aux, env);
  // 8. Flow idle: the progress bar decays, the multiplier does not
  aux.flowIdle += dt;
  if (aux.flowIdle > F.IDLE_TIME) state.flowProgress = Math.max(0, state.flowProgress - F.DECAY * dt);
}

// ------------------------------------------------------------------------------------------------ slipstream
/**
 * Draft, Capacitor trickle and siphon, slingshot. Once per step, after every racer has been stepped. A racer that is
 * not on the road (ramp jump, fall) or has finished counts as not drafting; respawning racers are skipped.
 */
export function slipstream(racers, auxList, env, dt) {
  const L = env.tk.L;
  for (let i = 0; i < racers.length; i++) {
    const c = racers[i], ca = auxList[i];
    if (c.respawnTimer > 0 || c.isGhost) continue;
    let leader = -1, dBest = Infinity;
    const fly = ca.jet !== null;                       // jets tow each other in the air, within SLIP_DY of height
    if (!c.finished && c.speed >= S.V_MIN && (fly || onRoad(c, ca))) {
      for (let j = 0; j < racers.length; j++) {
        const o = racers[j];
        if (j === i || o.respawnTimer > 0 || o.isGhost || !(fly || onRoad(o, auxList[j]))) continue;   // a car in a ramp jump gives no tow
        if (fly && Math.abs(o.y - c.y) >= J.SLIP_DY) continue;
        const d = (((auxList[j].s - ca.s) % L) + L) % L;
        if (d > 0 && d <= S.DIST && d < dBest && Math.abs(o.x - c.x) < S.DX && !(o.branch && c.branch && o.branch !== c.branch)) { leader = j; dBest = d; }
      }
    }
    const drafting = leader >= 0, was = c.slipstream;
    c.slipstream = clamp(c.slipstream + (drafting ? S.UP : -S.DOWN) * dt, 0, 1);
    if (drafting) {
      const spec = ca.spec, o = racers[leader];
      c.capacitor = Math.min(spec.capacitorMax, c.capacitor + E.SIPHON_GAIN * spec.siphonGain * dt);
      if (o.capacitor > E.SIPHON_FLOOR) o.capacitor = Math.max(E.SIPHON_FLOOR, o.capacitor - E.SIPHON_DRAIN * dt);
    }
    if (was === 0 && c.slipstream > 0) env.emit(EV.SLIPSTREAM, c.id, 1, '', leader);
    if (was > 0 && c.slipstream === 0) { env.emit(EV.SLIPSTREAM, c.id, 0, '', -1); ca.slingshotArmed = false; }
    // earned in the tow, and one at a time: what is left of the tow after pulling out, or a step in and out at its edge, earns no other
    if (drafting && c.slipstream >= S.SLINGSHOT_MIN && !(c.boostTimer > 0 && c.boostPower === B.SLINGSHOT.power)) ca.slingshotArmed = true;
    if (ca.slingshotArmed && !drafting && c.slipstream >= S.SLINGSHOT_RELEASE) {   // pulled out of the tow
      giveBoost(c, env, B.SLINGSHOT.power, B.SLINGSHOT.time, 'slingshot'); ca.slingshotArmed = false;
    }
  }
}

// ------------------------------------------------------------------------------------------------ start launch
/** During the countdown: the rev meter rises while the throttle is held and falls otherwise. */
export function launchRev(state, input, dt) {
  state.launchRev = clamp(state.launchRev + (input.throttle > LN.THROTTLE_MIN ? LN.REV_UP : -LN.REV_DOWN) * dt, 0, LN.REV_MAX);
}

/** The result a rev level gives at GO: 'perfect' | 'good' | 'stall' | 'none'. */
export function launchGrade(rev) {
  if (rev >= LN.OVERHEAT) return 'stall';
  if (rev >= LN.PERFECT[0] && rev <= LN.PERFECT[1]) return 'perfect';
  if (rev >= LN.GOOD_LO) return 'good';
  return 'none';
}

/** At GO: apply a launch result (from the rev meter, or drawn by ai.js for rivals) and emit launch_result. */
export function applyLaunch(state, aux, env, detail) {
  let power = 0;
  if (detail === 'perfect') { power = B.START_PERFECT.power; giveBoost(state, env, power, B.START_PERFECT.time, 'start'); addFlow(state, aux, env, F.W_PERFECT_START); }
  else if (detail === 'good') { power = B.START_GOOD.power; giveBoost(state, env, power, B.START_GOOD.time, 'start'); }
  else if (detail === 'stall') aux.stallTimer = LN.STALL_TIME;
  env.emit(EV.LAUNCH_RESULT, state.id, power, detail, -1);
  state.launchRev = 0;
}
