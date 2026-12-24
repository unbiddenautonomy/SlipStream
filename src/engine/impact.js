// src/engine/impact.js — what a car does when it hits an obstacle (impact pass). Car only: jets keep their own hit.
//
// solids.js finds the touch and calls impactGeometry for how squarely the car met the obstacle, impactKeep for the speed
// it keeps, and, when the hit landed (no shield, no invulnerability), applyCarImpact for the rest: a shove away from the
// obstacle, a fishtail and a nose dive of the suspension. stepKick runs down the knock a contact gave a car. Nothing here
// reads a clock or allocates. All numbers are TUNING.impact.
import { TUNING } from './tuning.js';
import { clamp, lerp } from './prng.js';

const I = TUNING.impact, C = TUNING.car;
const EDGE_EPS = 0.01;

/**
 * How a car at lateral position `x` (hit half-width `half`) met the blocked interval [lo, hi] of a road of width W.
 * Writes out.square (the share of the car's front inside the interval, 0 for a touch to 1 for head on) and out.side
 * (+1 or -1: the side the car is thrown to, away from the middle of the obstacle and never into the road's edge).
 */
export function impactGeometry(x, half, lo, hi, W, out) {
  const overlap = Math.min(x + half, hi) - Math.max(x - half, lo);
  out.square = clamp(overlap / (2 * half), 0, 1);
  let side = x >= (lo + hi) / 2 ? 1 : -1;
  if (hi >= W / 2 - EDGE_EPS) side = -1;            // the obstacle reaches the right edge: the way out is left
  else if (lo <= -W / 2 + EDGE_EPS) side = 1;
  out.side = side;
  return out;
}

/** The share of its speed a car keeps after hitting `kind` with squareness `square` (1 for kinds without an entry). */
export function impactKeep(kind, square) {
  const k = I.BY_KIND[kind];
  return k ? lerp(I.KEEP_CLIP, k.keep, square) : 1;
}

/** The speed after the hit: the kept share, but never under V_FLOOR unless the car was already slower. */
export const impactSpeed = (speed, keep) => Math.max(speed * keep, Math.min(speed, I.V_FLOOR));

/** Damage a hit of `kind` adds (0 to 1): an obstacle by its squareness, a weapon or an aerial hazard a fixed amount. */
export function impactDamage(kind, square = 1) {
  const k = I.BY_KIND[kind];
  return k ? k.damage * (I.DAMAGE_CLIP + (1 - I.DAMAGE_CLIP) * square) : I.DAMAGE_OTHER;
}

/**
 * A contact turns the path a car moves on; its body does not jump with it: what the path turned stays as slip and rings
 * out with the fishtail.
 */
export function turnPath(racer, aux, psi) {
  const d = aux.psiV - psi;
  aux.psiV = psi; aux.spinVis += d; racer.yawSlip += d;
}

/**
 * The body's reaction to a hit that landed and that the car drives out of: a glance off a solid, a barricade it went
 * through, an energy gate. `racer.speed` is already the speed after the hit.
 * @param {object} racer  RacerState of a car
 * @param {object} aux    its engine record (psiV, spinVel, suspVel ...)
 */
export function applyCarImpact(racer, aux, kind, square, side) {
  const k = I.BY_KIND[kind];
  if (!k) return;
  if (k.shove > 0) {
    // sideways speed away from the obstacle: most for a clipped corner (the car glances off), least head on
    const vx = side * k.shove * lerp(I.SHOVE_CLIP, I.SHOVE_SQUARE, square);
    const v = Math.max(racer.speed, C.V_MIN_DYN), lim = Math.max(I.PSI_KICK_MAX, Math.abs(aux.psiV));
    turnPath(racer, aux, clamp(Math.asin(clamp((racer.speed * Math.sin(aux.psiV) + vx) / v, -1, 1)), -lim, lim));
    // the fishtail: the nose swings toward the obstacle and rings out (visible only: carPhysics adds it to yawSlip)
    aux.spinVel -= side * I.YAW_KICK * k.shove * (I.YAW_SQUARE + (1 - I.YAW_SQUARE) * (1 - square));
  }
  aux.suspVel -= I.SUSP_KICK * (I.SUSP_CLIP + (1 - I.SUSP_CLIP) * square);
}

/** One step of the knock (aux.kickS, aux.kickX): it dies away against the road and rests at exactly 0. */
export function stepKick(aux, dt) {
  const k = Math.exp(-I.KICK_LAMBDA * dt);
  aux.kickS *= k; aux.kickX *= k;
  if (Math.abs(aux.kickS) < I.KICK_REST) aux.kickS = 0;
  if (Math.abs(aux.kickX) < I.KICK_REST) aux.kickX = 0;
}

/** A car is hit so that it spins: once round, by itself, facing forward again after SPIN_TIME. False when it already does or just did. */
export function startSpin(racer, aux, dir) {
  if (racer.spinTimer > 0 || aux.spinSafe > 0 || racer.isAirborne) return false;
  racer.spinTimer = I.SPIN_TIME; aux.spinDir = dir; aux.spinSafe = I.SPIN_TIME + I.SPIN_SAFE;
  return true;
}
/** One step of a spin: the angle the body has turned, in (-pi, pi]; 0 when it does not spin. Fast at first, it comes to rest facing on. */
export function stepSpinOut(racer, aux, dt) {
  if (aux.spinSafe > 0) aux.spinSafe = Math.max(0, aux.spinSafe - dt);
  if (racer.spinTimer <= 0) return 0;
  racer.spinTimer = Math.max(0, racer.spinTimer - dt);
  const a = 2 * Math.PI * (1 - Math.pow(racer.spinTimer / I.SPIN_TIME, I.SPIN_EASE));
  return aux.spinDir * (a > Math.PI ? a - 2 * Math.PI : a);
}

/** One step of the fishtail's spring. Leaves both fields at exactly 0 when nothing ever kicked them. */
export function stepSpin(aux, dt) {
  if (aux.spinVis === 0 && aux.spinVel === 0) return 0;
  aux.spinVel += (-I.YAW_OMEGA * I.YAW_OMEGA * aux.spinVis - 2 * I.YAW_ZETA * I.YAW_OMEGA * aux.spinVel) * dt;
  aux.spinVis = clamp(aux.spinVis + aux.spinVel * dt, -I.YAW_MAX, I.YAW_MAX);
  if (Math.abs(aux.spinVis) < I.YAW_REST && Math.abs(aux.spinVel) < I.YAW_REST) { aux.spinVis = 0; aux.spinVel = 0; }
  return aux.spinVis;
}

/** Something turns the body by `d` against its fishtail or its spin (a wall it cannot swing through): both go on from there. */
export function turnBody(racer, aux, d) {
  racer.yawSlip += d;
  if (racer.spinTimer <= 0) { aux.spinVis += d; aux.spinVel = 0; return; }
  const turn = 2 * Math.PI, a = aux.spinDir * (racer.yawSlip - aux.beta - aux.driftVis - aux.spinVis);
  racer.spinTimer = I.SPIN_TIME * Math.pow(1 - (a - turn * Math.floor(a / turn)) / turn, 1 / I.SPIN_EASE);      // stepSpinOut, solved for the time
}

const SAME = 0.04;                               // s: contacts this close together are one knock, the hardest of them
/** Notes a contact in a racer's record (race.contact[id]) for whoever draws or plays it; no engine rule reads it. */
export function markContact(r, time, kind, s, x, ns, nx, strength) {
  if (time - r.time < SAME && strength <= r.strength) return;
  r.time = time; r.kind = kind; r.s = s; r.x = x; r.ns = ns; r.nx = nx; r.strength = strength;
}
