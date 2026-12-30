// src/engine/jetPhysics.js — the jet solver (Stage 4).
//
// A jet flies in the track frame: arc position s, x metres along the binormal and y metres along the normal, both from
// the centreline ("plain" coordinates: no cross-section mapping, so a point is P(t) + x B + y N on every profile). The
// frame is the jet's world: its roll and yaw carry the jet, a share of its pitch does. Public state lives in
// RacerState, the private flight state in race.aux[id].jet. The solver reads the modifiers flowEnergy.pre computed and
// reports through aux.out and env.emit, exactly like the car solver, which this file never changes. A step allocates
// nothing.

import { RACE_EVENTS, wrap01 } from '../contracts.js';
import { clamp } from './prng.js';
import { sample, frameIdx, giveBoost } from './carPhysics.js';
import { TUNING } from './tuning.js';

const J = TUNING.jet, C = TUNING.car, E = TUNING.energy;
const EV = RACE_EVENTS, EASY = J.EASY;
const HALF_PI = Math.PI / 2, D70 = (70 * Math.PI) / 180, TWO_PI = 2 * Math.PI;
const SIN_CANOPY = Math.sin(J.CANOPY_HALF), COS_CANOPY = Math.cos(J.CANOPY_HALF);
const SIN_PITCH_MAX = Math.sin(J.PITCH_MAX), SIN_BANK_MAX = Math.sin(J.BANK_MAX);

/** The private flight state of one jet (race.aux[id].jet). */
export function createJetAux() {
  return { gamma: 0, bank: 0, pitchIn: 0, brake: 0, rollT: 0, rollDir: 0, outside: false, overGap: false, nextPlaneK: -1, nextPlaneS: Infinity,
    line: -1, lineN: 0,                               // the line of rings it is on, and how many of them it has taken in a row
    nextGateK: -1, nextGateS: Infinity, missT: 0,     // the gate it has to fly next (jetGates.js); s left of a missed gate's cut-out
    easy: false, manual: false };                     // this jet flies with the steering assist (RaceConfig.steerAssist), with a throttle (manualThrust)
}

// ------------------------------------------------------------------------------------------------ decks and tunnels
/**
 * Height of the deck surface at plain lateral position x, in metres along the frame normal: 0 on a flat road, the wall
 * of a halfpipe, the tube of a tunnel, the two decks of a vertical fork joined by a ramp of half-width CLIFF. Past the
 * edge of a curved profile the height of its edge holds. A jet's floor is this plus Y_MIN.
 */
export function deckHeight(profileType, W, blend, x, lift) {
  if (profileType === 'split') return lift > 0 ? 0 - lift * clamp(x / J.CLIFF, -1, 1) : 0;
  if (blend < 1e-4) return 0;
  const ax = Math.abs(x);
  if (profileType === 'halfpipe') {
    const a = 0.2 * W, rb = (0.3 * W) / HALF_PI / blend, d = ax - a;
    if (d <= 0) return 0;
    const thMax = blend * HALF_PI, dTop = rb * Math.sin(thMax);
    return d >= dTop ? rb * (1 - Math.cos(thMax)) : rb - Math.sqrt(rb * rb - d * d);
  }
  if (profileType === 'tunnel') {
    const Rb = W / (2 * D70) / blend, thMax = blend * D70, dTop = Rb * Math.sin(thMax);
    return ax >= dTop ? Rb * (1 - Math.cos(thMax)) : Rb - Math.sqrt(Rb * Rb - ax * ax);
  }
  return 0;
}

/**
 * The canopy of a tunnel frame, as the road mesh draws it: an arc of 220 degrees from road edge to road edge. Writes
 * its radius and the height of its centre into out = { rho, cy }.
 */
export function canopy(W, blend, out) {
  let footLat = W / 2, footUp = 0;
  if (blend >= 1e-4) { const Rb = W / (2 * D70) / blend, th = blend * D70; footLat = Rb * Math.sin(th); footUp = Rb * (1 - Math.cos(th)); }
  out.rho = footLat / SIN_CANOPY; out.cy = footUp - out.rho * COS_CANOPY;
  return out;
}

// ------------------------------------------------------------------------------------------------ per-track data
/**
 * The flight corridor of a track, one value per frame, added to the car's per-track data as tk.jet:
 *   xs  soft half-width: X_RATIO x width, less inside a tunnel (the canopy) and in a tight turn
 *   yh  soft ceiling: Y_MAX, less inside a tunnel (the canopy's apex) and over a turn or a dip whose centre of
 *       curvature lies above the deck
 *   tube  1 on a tunnel frame, where the canopy is solid
 * The curvature rule: a metre flown at (x, y) covers 1 / (1 - kL x - kV y) metres of track, and that factor runs
 * away toward the centre of curvature. So the corridor keeps 1 - |kL| xs - max(0, kV) yh >= DEN_SOFT: the ceiling
 * comes down first (not below CEIL_MIN), then the sides come in (not below XS_MIN). Ahead of any narrower stretch the
 * bounds close in by FUNNEL_X and FUNNEL_Y per metre, so the corridor never steps.
 */
export function prepJet(tk) {
  const { N, ds } = tk, f = tk.track.frames, c = { rho: 0, cy: 0 };
  const xs = new Float64Array(N), yh = new Float64Array(N), tube = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    xs[i] = J.X_RATIO * tk.W[i]; yh[i] = J.Y_MAX;
    const kb = Math.abs(tk.kL[i]), kn = Math.max(0, tk.kV[i]), room = 1 - J.DEN_SOFT;
    if (kn > 0 && kb * xs[i] + kn * yh[i] > room) yh[i] = Math.max(J.CEIL_MIN, Math.min(yh[i], (room - kb * xs[i]) / kn));
    if (kb > 0 && kb * xs[i] + kn * yh[i] > room) xs[i] = Math.max(J.XS_MIN, Math.min(xs[i], (room - kn * yh[i]) / kb));
    if (f[i].profileType === 'tunnel') {
      canopy(tk.W[i], tk.blend[i], c);
      tube[i] = 1; xs[i] = Math.min(xs[i], c.rho - J.TUBE_CLEAR - J.TUBE_SOFT); yh[i] = Math.min(yh[i], c.cy + c.rho - J.TUBE_CLEAR - J.TUBE_SOFT);
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let i = N - 1; i >= 0; i--) { const n = (i + 1) % N; xs[i] = Math.min(xs[i], xs[n] + J.FUNNEL_X * ds); yh[i] = Math.min(yh[i], yh[n] + J.FUNNEL_Y * ds); }
    for (let i = 0; i < N; i++) { const p = (i + N - 1) % N; xs[i] = Math.min(xs[i], xs[p] + J.FLARE_X * ds); yh[i] = Math.min(yh[i], yh[p] + J.FLARE_Y * ds); }
  }
  // Ahead of a tunnel mouth the canopy's clamp starts early and wide and closes on the canopy by MOUTH_FUNNEL per
  // metre, so a jet outside the soft bounds is steered into the mouth instead of being moved there in one step.
  const mouth = new Int32Array(N).fill(-1), lead = Math.ceil(J.MOUTH_LEAD / ds);
  for (let i = 0; i < N; i++) {
    if (tube[i] !== 1 || tube[(i + N - 1) % N] === 1) continue;
    for (let k = 1; k <= lead; k++) { const p = (((i - k) % N) + N) % N; if (tube[p] === 1) break; mouth[p] = i; }
  }
  tk.jet = { xs, yh, tube, mouth };
  return tk.jet;
}

/** World position of the plain track point (t, x, y): P(t) + x B + y N. `frame` is a scratch TrackFrame. */
export function jetToWorld(track, t, x, y, out, frame) {
  const f = track.getFrameAt(t, frame);
  return out.copy(f.position).addScaledVector(f.binormal, x).addScaledVector(f.normal, y);
}

// ------------------------------------------------------------------------------------------------ the stick
/** The stick (-1 to 1) whose turn is `aNeed` (m/s²): aBank sin(u BANK_MAX) + aYaw u = aNeed, two Newton steps from the linear guess. */
export function stickFor(aNeed, aBank, aYaw) {
  let u = clamp(aNeed / (aBank * SIN_BANK_MAX + aYaw), -1, 1);
  for (let it = 0; it < 2; it++) u = clamp(u + (aNeed - aBank * Math.sin(u * J.BANK_MAX) - aYaw * u) / (aBank * J.BANK_MAX * Math.cos(u * J.BANK_MAX) + aYaw), -1, 1);
  return u;
}

/**
 * The steering assist: the stick it flies for a player who holds `steer`. It holds the bend by itself and reads the
 * player's stick as a sideways speed across the road (up to SIDE_V), so letting go flies on along the road. Near a side
 * of the soft corridor that speed falls with the room left, like the envelope assist's climb under the ceiling. It has
 * no more turn than the stick has: a bend that is too tight for the speed still carries the jet wide.
 */
function easyStick(steer, state, aux, tk, q, v, aBank, aYaw) {
  const qA = q + (EASY.LEAD * v) / tk.ds, x = state.x;
  const k = sample(tk.kL, qA), den = Math.max(J.SDOT_DEN_MIN, 1 - k * x - sample(tk.kV, qA) * state.y);
  const room = Math.max(0, Math.min(sample(tk.jet.xs, q), sample(tk.jet.xs, qA)) - EASY.EDGE_MARGIN);
  const side = clamp(steer * EASY.SIDE_V, EASY.EDGE_K * (-room - x), EASY.EDGE_K * (room - x));
  const vx = v * Math.sin(aux.psiV), aMax = (Math.abs(side) < Math.abs(vx) ? EASY.SHARE_STOP : EASY.SHARE) * (aBank * SIN_BANK_MAX + aYaw);
  return stickFor((k * v * v) / den + clamp(EASY.K_PSI * (side - vx), -aMax, aMax), aBank, aYaw);
}

/**
 * The brake marker of the HUD: 0 while the jet is slow enough for every bend within its braking distance, else the side
 * that bend turns to (-1 left, 1 right). It asks at what speed the stick still holds each point of the road ahead from
 * where the jet flies now, and whether a brake pressed REACT seconds from here would get it down to that in time.
 */
export function brakeAhead(state, aux, tk) {
  const v = state.speed, M = J.MARK, A = J.A_TURN * aux.spec.lateralGrip * aux.gripMul, gate = aux.jet.nextGateS - aux.s;
  const near = v * M.REACT, end = near + (v * v) / (2 * M.DECEL), i0 = frameIdx(tk, aux.s);
  let most = 0, side = 0;
  for (let n = 0, d = 0; d < end; n++, d += tk.ds) {
    const i = (i0 + n) % tk.N, k = tk.kL[i], bend = Math.abs(k) / Math.max(J.SDOT_DEN_MIN, 1 - k * state.x - tk.kV[i] * state.y);
    if (bend < 1e-4) continue;
    const share = d < gate && d > gate - M.GATE_BACK ? M.SHARE_GATE : M.SHARE, b = share * J.YAW_RATE;
    const hold = (b + Math.sqrt(b * b + 4 * bend * share * A)) / (2 * bend), over = v * v - hold * hold - 2 * M.DECEL * Math.max(0, d - near);
    if (over > most) { most = over; side = k > 0 ? 1 : -1; }
  }
  return side;
}

// ------------------------------------------------------------------------------------------------ the step
const CAN = { rho: 0, cy: 0 };

function step(state, input, env, dt) {
  const aux = env.aux[state.id], sp = aux.spec, j = aux.jet;
  if (sp.type !== 'jet' || !j) throw new Error(`jetSolver: vehicle type '${sp.type}' is not a jet`);
  const tk = env.tk, jt = tk.jet, cfg = env.config, track = tk.track, id = state.id, emit = env.emit, out = aux.out;
  out.driftReleased = -1; out.landed = 0; out.wallImpact = 0; out.wrecked = false;

  // 1. sample the track
  const q = aux.s / tk.ds, i0 = frameIdx(tk, aux.s), fr = track.frames[i0];
  const kb = sample(tk.kL, q), kn = sample(tk.kV, q), W = sample(tk.W, q);
  const Ty = sample(tk.Ty, q), Ny = sample(tk.Ny, q);
  const blend = sample(tk.blend, q), lift = sample(tk.lift, q);
  const xs = sample(jt.xs, q), yh = sample(jt.yh, q);
  const v = state.speed;

  // 2. controls: slewed stick, bank, barrel roll
  const sT = clamp(input.steer * aux.steerMul, -1, 1);
  const easy = j.easy && !state.finished;                  // after the finish the autopilot flies, and it flies the plain stick
  const sRate = (Math.abs(sT) > Math.abs(state.steer) && sT * state.steer >= 0 ? (easy ? EASY.STEER_RATE_IN : J.STEER_RATE_IN) : J.STEER_RATE_OUT) * dt;
  state.steer += clamp(sT - state.steer, -sRate, sRate);
  const pT = clamp(input.pitch, -1, 1);
  const pRate = (Math.abs(pT) > Math.abs(j.pitchIn) && pT * j.pitchIn >= 0 ? J.PITCH_RATE_IN : J.PITCH_RATE_OUT) * dt;
  j.pitchIn += clamp(pT - j.pitchIn, -pRate, pRate);
  state.barrelCooldown = Math.max(0, state.barrelCooldown - dt);
  if (input.roll !== 0 && state.barrelTimer === 0 && state.barrelCooldown === 0 && !state.isLimpMode && !state.finished && state.capacitor > J.ROLL_COST) {
    state.barrelTimer = J.ROLL_TIME; state.barrelCooldown = J.ROLL_COOLDOWN; j.rollT = 0; j.rollDir = input.roll > 0 ? 1 : -1;
    state.capacitor -= J.ROLL_COST;
    emit(EV.BARREL_ROLL, id, j.rollDir, '', -1);
  }

  // 3. flight path: heading psi against the tangent, climb angle gamma against the track. The air-brake opens and
  //    closes at AIRBRAKE_RATE; open, it slows the jet and tightens the turn. A jet with a throttle has a brake pedal too
  const pedal = j.manual ? clamp(input.brake, 0, 1) : 0;
  j.brake += clamp((input.airBrake ? 1 : pedal) - j.brake, -J.AIRBRAKE_RATE * dt, J.AIRBRAKE_RATE * dt);
  const brake = j.brake;
  const agility = sp.lateralGrip * aux.gripMul * (1 + (J.AIRBRAKE_TURN - 1) * brake);
  const steer = easy ? easyStick(state.steer, state, aux, tk, q, v, (J.A_TURN * agility) / SIN_BANK_MAX, (J.YAW_RATE + brake * sp.airBrakeTurnRate) * Math.max(v, J.V_MIN_DYN)) : state.steer;
  const bRate = (easy ? EASY.BANK_RATE : J.BANK_RATE) * dt;
  j.bank += clamp(steer * J.BANK_MAX - j.bank, -bRate, bRate);
  const aLat = (J.A_TURN * agility * Math.sin(j.bank)) / SIN_BANK_MAX;
  const cg = Math.cos(j.gamma);
  const sdot = (v * cg * Math.cos(aux.psiV)) / Math.max(J.SDOT_DEN_MIN, 1 - kb * state.x - kn * state.y);
  const assist = !easy && Math.abs(steer) < J.STEER_DEADZONE ? J.K_AUTO * aux.psiV : 0;
  aux.psiV += (aLat / Math.max(v, J.V_MIN_DYN) + (J.YAW_RATE + brake * sp.airBrakeTurnRate) * steer - kb * sdot - assist) * dt;
  aux.psiV = clamp(aux.psiV, -J.PSI_MAX, J.PSI_MAX);

  const floor = fr.isGap ? -Infinity : deckHeight(fr.profileType, W, blend, state.x, lift) + J.Y_MIN;
  let gCmd = easy ? Math.asin(clamp((j.pitchIn * EASY.CLIMB_V) / Math.max(v, J.V_MIN_DYN), -SIN_PITCH_MAX, SIN_PITCH_MAX)) : j.pitchIn * J.PITCH_MAX;
  if (cfg.flightAssist !== false) {
    // envelope assist: never climb or dive faster than ASSIST_K x the room left (to ASSIST_MARGIN under the ceiling),
    // and go down with a ceiling that comes down (ahead of a tunnel or a tight turn), read ASSIST_LEAD seconds ahead
    // because the climb angle lags the stick. So the stick alone never takes a jet out of the top or the bottom
    const vRef = Math.max(v, J.V_MIN_DYN), qA = q + (J.ASSIST_LEAD * sdot) / tk.ds, yhA = sample(jt.yh, qA);
    const ceilRate = (Math.min(sample(jt.yh, q + 1) - yh, sample(jt.yh, qA + 1) - yhA) / tk.ds) * sdot;
    const up = Math.asin(clamp((J.ASSIST_K * (Math.min(yh, yhA) - J.ASSIST_MARGIN - state.y) + Math.min(0, ceilRate)) / vRef, -SIN_PITCH_MAX, SIN_PITCH_MAX));
    const down = Math.asin(Math.min(SIN_PITCH_MAX, (J.ASSIST_K * Math.max(0, state.y - Math.max(floor, J.Y_MIN))) / vRef));
    const comp = ((1 - J.FOLLOW) * kn * sdot) / J.GAMMA_LAMBDA;      // the share of the track's pitching the stick has to fly
    gCmd = Math.min(Math.max(gCmd, comp - down), comp + up);
  }
  const gRate = sp.airPitchAuthority;
  j.gamma += (clamp(J.GAMMA_LAMBDA * (gCmd - j.gamma), -gRate, gRate) - (1 - J.FOLLOW) * kn * sdot) * dt;
  j.gamma = clamp(j.gamma, -HALF_PI * 0.9, HALF_PI * 0.9);

  // 4. speed: thrust is automatic unless the jet has a throttle, the air-brake is the only brake
  let mult = Math.min(1 + aux.speedBonus + (state.boostTimer > 0 ? state.boostPower : 0), C.VEFF_MULT_CAP);
  if (state.isLimpMode) mult *= E.LIMP_SPEED;
  if (j.missT > 0) { j.missT = Math.max(0, j.missT - dt); mult *= 1 - J.MISS.SLOW; }
  const Veff = sp.topSpeed * cfg.speedScale * mult * aux.handicap;
  const thr = aux.throttleLock ? 0 : (1 - brake) * (j.manual ? clamp(input.throttle, 0, 1) : 1);    // the air-brake throttles the engines back as it opens
  const climb = Ty * cg + Ny * Math.sin(j.gamma);          // how steeply the flight path rises in the world
  const aLong = thr * sp.accel * aux.accelMul * (1 - (v / Veff) * (v / Veff)) - (1 - thr) * sp.aerodynamicDrag * v * v
    - brake * J.AIRBRAKE_DECEL - J.G_CLIMB * climb - J.TURN_DRAG * Math.abs(aLat);
  state.speed = Math.max(0, v + aLong * dt);

  // 5. integrate; a barrel roll side-steps ROLL_SIDE metres
  let vSide = 0;
  if (state.barrelTimer > 0) {
    j.rollT += dt;
    vSide = j.rollDir * J.ROLL_SIDE * (HALF_PI / J.ROLL_TIME) * Math.sin((Math.PI * Math.min(j.rollT, J.ROLL_TIME)) / J.ROLL_TIME);
    state.barrelTimer = Math.max(0, state.barrelTimer - dt);
    if (state.barrelTimer === 0) {
      emit(EV.BARREL_ROLL, id, 0, '', -1);
      giveBoost(state, env, J.VORTEX.power, J.VORTEX.time, 'vortex');
    }
  }
  const vNow = state.speed, cg2 = Math.cos(j.gamma);
  const x0 = state.x;
  state.x += (vNow * cg2 * Math.sin(aux.psiV) + vSide) * dt;
  // a deck that rises more than WALL_RISE under one step of sideways flight is a wall (the lip of a half-pipe): it
  // stops the jet's sideways motion instead of lifting the jet over it in a single step
  if (!fr.isGap && deckHeight(fr.profileType, W, blend, state.x, lift) + J.Y_MIN - Math.max(floor, state.y) > J.WALL_RISE) {
    if ((state.x - x0) * aux.psiV > 0) aux.psiV = 0;
    state.x = x0;
  }
  state.y += vNow * Math.sin(j.gamma) * dt;
  aux.s += sdot * dt;
  if (state.boostTimer > 0) { state.boostTimer -= dt; if (state.boostTimer <= 0) { state.boostTimer = 0; state.boostPower = 0; } }

  // 6. solid surfaces: the deck (never over a gap) and the canopy of a tunnel. A jet that comes out of a gap more
  //    than LIP below the deck has flown into the far lip.
  if (state.y < floor) {
    if (j.overGap && state.y < floor - J.LIP) { out.wrecked = true; aux.fallCause = 'gap'; }
    state.y = floor; if (j.gamma < 0) j.gamma = 0;
  }
  j.overGap = fr.isGap;
  const mouth = jt.tube[i0] === 1 ? -1 : jt.mouth[i0];
  if (jt.tube[i0] === 1 || mouth >= 0) {
    let lim;
    if (mouth >= 0) { let d = (mouth - q) % tk.N; if (d < 0) d += tk.N; canopy(tk.W[mouth], tk.blend[mouth], CAN); lim = CAN.rho - J.TUBE_CLEAR + J.MOUTH_FUNNEL * d * tk.ds; }
    else { canopy(W, blend, CAN); lim = CAN.rho - J.TUBE_CLEAR; }
    const dy = state.y - CAN.cy, r = Math.sqrt(state.x * state.x + dy * dy);
    if (r > lim && lim > 0) {
      const k = lim / r; state.x *= k; state.y = Math.max(CAN.cy + dy * k, floor);
      if (state.x * aux.psiV > 0) aux.psiV = 0;
      if (dy * j.gamma > 0) j.gamma = 0;
    }
  }

  // 7. the corridor: outside the soft bounds the Capacitor drains (flowEnergy.post, through isScraping) and the jet
  //    drifts back; the side has a wall SIDE_MARGIN further out; above HARD_UP and below HARD_DOWN the drone takes over
  let depth = 0;
  const ax = Math.abs(state.x);
  if (ax > xs) {
    const side = state.x > 0 ? 1 : -1; let d = ax - xs;
    if (d > J.SIDE_MARGIN) {
      d = J.SIDE_MARGIN; state.x = side * (xs + d);
      if (Math.sin(aux.psiV) * side > 0) {
        const impact = vNow * Math.abs(Math.sin(aux.psiV));
        state.speed = Math.max(0, state.speed - J.WALL_IMPACT_LOSS * impact); aux.psiV = 0;
        if (impact > C.WALL_GRAZE) { out.wallImpact = impact; emit(EV.WALL_SCRAPE, id, impact, '', -1); }
      }
    }
    state.x -= side * J.SOFT_PUSH * d * dt;
    depth = d / J.SIDE_MARGIN;
  }
  if (state.y > yh) {
    const d = state.y - yh;
    state.y -= J.SOFT_PUSH * d * dt;
    depth = Math.max(depth, d / (J.HARD_UP - J.Y_MAX));
    if (d > J.HARD_UP - J.Y_MAX) { out.wrecked = true; aux.fallCause = 'corridor'; }
  } else if (fr.isGap && state.y < J.Y_MIN) {  // only over a gap: elsewhere the deck holds the jet, and the lower deck of a
                                               // vertical fork lies up to splitLift below the centre line (its floor is legal)
    const d = J.Y_MIN - state.y;
    state.y += J.SOFT_PUSH * d * dt;
    depth = Math.max(depth, d / (J.Y_MIN - J.HARD_DOWN));
    if (state.y < J.HARD_DOWN) { out.wrecked = true; aux.fallCause = 'gap'; }
  }
  const outside = depth > 0;
  if (outside !== j.outside) { j.outside = outside; emit(EV.BOUNDARY, id, outside ? 1 : 0, '', -1); }
  state.isScraping = outside;
  state.boundary = Math.min(1, depth);

  // 8. public state
  state.t = wrap01(aux.s / tk.L);
  state.vx = state.speed * Math.cos(j.gamma) * Math.sin(aux.psiV);
  state.vy = state.speed * Math.sin(j.gamma);
  state.isAirborne = true;
  state.throttle = thr; state.airBrakeOpen = brake;
  state.pitch = j.gamma + J.ALPHA_VIS * j.pitchIn;
  state.yawSlip = (J.SLIP_VIS * j.bank) / J.BANK_MAX;
  const u = state.barrelTimer > 0 ? 1 - state.barrelTimer / J.ROLL_TIME : 0;
  state.roll = (j.easy ? EASY.ROLL_SHARE * j.bank + EASY.LEAN * state.steer : j.bank) + j.rollDir * TWO_PI * (u * u * (3 - 2 * u));
  aux.aLat = aLat;
  if (!fr.isGap) aux.lastGroundS = aux.s;
}

/** The jet's VehicleSolver. race.js registers it under 'jet' beside the car's. */
export const jetSolver = Object.freeze({ type: 'jet', step });

/** Put a jet on the grid or back into play: level flight at height y. */
export function resetJet(state, aux, y) {
  const j = aux.jet;
  j.gamma = 0; j.bank = 0; j.pitchIn = 0; j.brake = 0; j.rollT = 0; j.rollDir = 0; j.outside = false; j.overGap = false; j.missT = 0; j.line = -1; j.lineN = 0;
  state.y = y; state.vy = 0; state.pitch = 0; state.roll = 0; state.isAirborne = true; state.isScraping = false;
  state.barrelTimer = 0; state.boundary = 0; state.airBrakeOpen = 0;
}

// ------------------------------------------------------------------------------------------------ jet against jet
/** Contact between jets, once per step (race.js, in place of the car bumps): boxes of BUMP.LEN x WID x HGT. */
export function jetBumps(race, dt) {
  const { racers, aux, tk } = race, n = racers.length, L = tk.L, B = J.BUMP, emit = race.env.emit;
  for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) {
    const a = racers[i], b = racers[k], A = aux[i], Bx = aux[k];
    if (A.bumpCooldown[k] > 0) A.bumpCooldown[k] = Math.max(0, A.bumpCooldown[k] - dt);
    if (a.respawnTimer > 0 || b.respawnTimer > 0) continue;
    let dsab = (((Bx.s - A.s) % L) + L) % L; if (dsab > L / 2) dsab -= L;
    const dx = b.x - a.x, dy = b.y - a.y;
    const os = B.LEN - Math.abs(dsab), ox = B.WID - Math.abs(dx), oy = B.HGT - Math.abs(dy);
    if (os <= 0 || ox <= 0 || oy <= 0) continue;
    const mA = A.spec.mass, mB = Bx.spec.mass, M = mA + mB;
    if (os < ox && os < oy) {                          // nose to tail
      const front = dsab >= 0 ? b : a, rear = dsab >= 0 ? a : b, rearAux = dsab >= 0 ? A : Bx;
      const mF = front === a ? mA : mB, mR = rear === a ? mA : mB, dv = rear.speed - front.speed;
      if (dv > 0) { const imp = (1 + B.E) * dv; rear.speed -= (imp * mF) / M; front.speed += (imp * mR) / M; }
      rearAux.s -= Math.min(os, B.PUSH * dt); rear.t = wrap01(rearAux.s / L);
    } else if (ox / B.WID <= oy / B.HGT) {             // side by side
      const sgn = dx >= 0 ? 1 : -1, push = Math.min(ox, B.PUSH * dt);
      a.x -= (sgn * push * mB) / M; b.x += (sgn * push * mA) / M;
      if ((Math.sin(A.psiV) * a.speed - Math.sin(Bx.psiV) * b.speed) * sgn > 0) { const m = (A.psiV * mA + Bx.psiV * mB) / M; A.psiV = m; Bx.psiV = m; }
    } else {                                           // one above the other
      const sgn = dy >= 0 ? 1 : -1, push = Math.min(oy, B.PUSH * dt);
      a.y -= (sgn * push * mB) / M; b.y += (sgn * push * mA) / M;
      if ((A.jet.gamma * a.speed - Bx.jet.gamma * b.speed) * sgn > 0) { const m = (A.jet.gamma * mA + Bx.jet.gamma * mB) / M; A.jet.gamma = m; Bx.jet.gamma = m; }
    }
    if (A.bumpCooldown[k] === 0) { emit(EV.BUMP, i, 0, '', k); A.bumpCooldown[k] = TUNING.bump.COOLDOWN; }
  }
}
