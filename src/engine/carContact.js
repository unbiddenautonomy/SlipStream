// src/engine/carContact.js — cars against cars (contact pass; before it race.js pushed two upright boxes apart). Car races
// only: jets keep jetBumps.
//
// createCarContacts(race) -> { step(dt), settle(fixed), overlap(i, j) }
//   step      after the solver: every pair whose bodies touch gets one impulse, then nobody overlaps
//   settle    after the obstacles moved cars again; fixed(id) is true for a car that stands against one: it gives no way
//   overlap   metres two cars are inside each other (0: apart), for the checks
//
// One rule makes all the cases (TUNING.contact): the impulse of two rigid bodies at the point and along the face where they
// met (contact.js), with friction. It pushes each car by its mass, and turns it by where it was hit:
//   side by side          a rub: a little sideways, a little speed. Harder: a slam, off its line
//   nose on a rear corner the tail swings; from SPIN_W the car spins once and faces forward again (impact.js, startSpin)
//   nose on a tail        the front car is shoved on, the rear one dips its nose and slows
//   CRASH_V or more       a crash for both: energy, flow and part of the speed (combat.js, applyHeavyHit)
// What a car keeps of its new velocity is its speed along its path; the rest is a knock (aux.kickS, aux.kickX) that dies
// away on the road. Both cars are computed from the state before the contact, so their order does not matter.
import { RACE_EVENTS, FIXED_DT } from '../contracts.js';
import { clamp } from './prng.js';
import { frameIdx, roadLimits } from './carPhysics.js';
import { createBody, createTouch, touch, poseBody } from './contact.js';
import { HEAVY, applyHeavyHit } from './combat.js';
import { resetFlow } from './flowEnergy.js';
import { turnPath, startSpin } from './impact.js';
import { TUNING } from './tuning.js';

const K = TUNING.contact, C = TUNING.car, EV = RACE_EVENTS;

export function createCarContacts(race) {
  const { racers, aux, tk, env, bodies, track } = race, n = racers.length, L = tk.L;
  const near = createBody(), hit = createTouch(), lim = [0, 0], own = { s: 0, x: 0 }, his = { s: 0, x: 0 };
  // by pair i * n + j: when they last touched; when a contact was last reported and how hard it was
  const lastT = new Float64Array(n * n).fill(-Infinity), toldT = new Float64Array(n * n).fill(-Infinity), toldV = new Float64Array(n * n);
  let any = false;

  const inPlay = (id) => racers[id].respawnTimer <= 0 && !racers[id].isGhost && !aux[id].falling;
  /** Whether the bodies of i and j overlap; the touch in `hit` is in the arc coordinates of j, its normal points at i. */
  function meets(i, j) {
    const a = bodies[i], b = bodies[j], p = racers[i], q = racers[j];
    let ds = (((a.s - b.s) % L) + L) % L; if (ds > L / 2) ds -= L;
    if (ds > K.REACH || ds < -K.REACH || Math.abs(a.x - b.x) > K.REACH || Math.abs(p.y - q.y) > K.HEIGHT) return false;
    const shift = b.s + ds - a.s;                  // a whole number of laps
    near.s = a.s + shift; near.x = a.x; near.cos = a.cos; near.sin = a.sin; near.hl = a.hl; near.hw = a.hw;
    near.s0 = a.s0 + shift; near.x0 = a.x0; near.cos0 = a.cos0; near.sin0 = a.sin0;
    return touch(near, b, hit);
  }
  /** A car that came down on another: there is no face they met at. They slide apart over some steps, not at once. */
  const sunk = () => !hit.swept && hit.depth > K.SINK;
  /** Moves a car, but not through a rail: returns the part of dx that was left. */
  function move(id, ds, dx) {
    const c = racers[id], a = aux[id], x = c.x + dx;
    a.s += ds;
    c.x = roadLimits(tk, a.s, c.branch, lim) ? clamp(x, Math.min(lim[0], c.x), Math.max(lim[1], c.x)) : x;
    poseBody(bodies[id], c, a);
    return x - c.x;
  }
  /** Out of each other along the face they met at, the lighter car further; what a rail does not let one go, the other goes. */
  function separate(i, j, fixed) {
    const mi = aux[i].spec.mass, mj = aux[j].spec.mass, ti = fixed && fixed(i), tj = fixed && fixed(j);
    const wi = ti === tj ? mj / (mi + mj) : ti ? 0 : 1, ns = hit.ns, nx = hit.nx, d = sunk() ? K.SINK_V * FIXED_DT : hit.depth;
    const ri = move(i, ns * d * wi, nx * d * wi), rj = move(j, -ns * d * (1 - wi), -nx * d * (1 - wi));
    if (ri !== 0) move(j, 0, -ri);
    if (rj !== 0) move(i, 0, -rj);
  }

  /** The velocity of a car on the road: along its path, plus the knock it still has. */
  function velocity(id, out) {
    const c = racers[id], a = aux[id];
    out.s = c.speed * Math.cos(a.psiV) + a.kickS; out.x = c.speed * Math.sin(a.psiV) + a.kickX;
    return out;
  }
  /** Changes a car's velocity by (ds, dx) and its turn by dw; `soft`: too light a contact to push it off an open edge. */
  function shove(id, ds, dx, dw, tailHit, soft) {
    const c = racers[id], a = aux[id];
    if (soft && dx * c.x > 0 && !track.frames[frameIdx(tk, a.s)].hasRails) dx *= K.EDGE_SOFT;
    // first what the car itself drove sideways: it stops steering into the other. Only then a knock
    const side = c.speed * Math.sin(a.psiV);
    if (side * dx < 0) {
      const take = Math.min(Math.abs(side), Math.abs(dx)) * Math.sign(dx);
      const on = Math.cos(a.psiV);
      turnPath(c, a, Math.atan2(side + take, Math.max(c.speed * on, 1))); c.speed *= on / Math.cos(a.psiV); dx -= take;      // what it had along the road stays
    }
    a.kickX = clamp(a.kickX + dx, -K.KICK_MAX, K.KICK_MAX);
    const v = c.speed + ds;
    c.speed = Math.max(0, v); if (v < 0) a.kickS += v;
    // the body: it leans over, dips its nose, and turns
    if (!c.isAirborne) {
      a.rollVis = clamp(a.rollVis + clamp(K.LEAN * dx, -K.LEAN_MAX, K.LEAN_MAX), -C.ROLL_MAX, C.ROLL_MAX);
      a.suspVel -= Math.min(K.DIP_MAX, K.DIP * Math.max(0, -ds));
    }
    if (Math.abs(dw) * (tailHit ? 1 : K.NOSE) >= K.SPIN_W && c.speed >= K.SPIN_V_MIN && startSpin(c, a, Math.sign(dw))) {
      resetFlow(c, env);
      if (c.driftDir !== 0) { c.driftDir = 0; c.driftCharge = 0; c.driftTier = 0; env.emit(EV.DRIFT_CANCEL, id, 0, '', -1); }
      env.emit(EV.SPIN, id, Math.sign(dw), '', -1);
    } else a.spinVel = clamp(a.spinVel + K.SWING * dw, -K.SWING_MAX, K.SWING_MAX);
  }

  function report(id, ns, nx, strength, rub) {
    const r = race.contact[id], b = race.rub[id];
    if (strength > 0) { r.time = env.time; r.s = hit.s; r.x = hit.x; r.ns = ns; r.nx = nx; r.strength = strength; }
    b.time = env.time; b.s = hit.s; b.x = hit.x; b.nx = nx; b.speed = rub;
  }

  /** The impulse between two cars that touch. */
  function collide(i, j) {
    const a = racers[i], b = racers[j], A = aux[i], Bx = aux[j], p = near, q = bodies[j], key = i * n + j;
    const { ns, nx } = hit, tsn = -nx, tx = ns;
    velocity(i, own); velocity(j, his);
    const us = own.s - his.s, ux = own.x - his.x, closing = -(us * ns + ux * nx), along = us * tsn + ux * tx;
    const fresh = env.time - lastT[key] > K.FRESH;
    lastT[key] = env.time;
    const told = closing > K.TELL_V && (fresh || (closing > K.KNOCK_V && closing > 1.5 * toldV[key] * Math.exp(-K.FORGET * (env.time - toldT[key]))));    // one report a contact, another when it gets much harder
    report(i, ns, nx, told ? closing : 0, Math.abs(along)); report(j, -ns, -nx, told ? closing : 0, Math.abs(along));
    const kind = closing >= K.CRASH_V ? 'crash' : closing >= K.KNOCK_V ? 'knock' : 'rub';
    if (told) { toldV[key] = closing; toldT[key] = env.time; env.emit(EV.BUMP, i, closing, kind, j); }
    if (closing <= 0) return;
    // where on each car, as arms from its middle; how easily each gives way along the face and across it
    const mi = A.spec.mass, mj = Bx.spec.mass, ai = hit.s - p.s, bi = hit.x - p.x, aj = hit.s - q.s, bj = hit.x - q.x;
    const ci = ai * nx - bi * ns, cj = aj * nx - bj * ns, di = ai * tx - bi * tsn, dj = aj * tx - bj * tsn;
    const e = Math.abs(ns) > 0.7 ? K.E_LONG : K.E_LAT, G2 = K.GYRATION * K.GYRATION;
    const J = ((1 + e) * closing) / ((1 + (ci * ci) / G2) / mi + (1 + (cj * cj) / G2) / mj);
    const F = clamp(-along / ((1 + (di * di) / G2) / mi + (1 + (dj * dj) / G2) / mj), -K.FRICTION * J, K.FRICTION * J);
    const Js = J * ns + F * tsn, Jx = J * nx + F * tx;
    // a crash costs energy like any heavy hit: once, not again while the car is protected
    let outI = false, outJ = false;
    if (closing >= K.CRASH_V) {
      outI = applyHeavyHit(race, a, 'car', j, 1) === HEAVY.WRECKED; outJ = applyHeavyHit(race, b, 'car', i, 1) === HEAVY.WRECKED;
    } else if (closing > K.DAMAGE_MIN) for (const id of [i, j]) { racers[id].damage = Math.min(1, racers[id].damage + K.DAMAGE * (closing - K.DAMAGE_MIN)); aux[id].sinceHit = 0; }
    const soft = closing < K.EDGE_HARD, keep = closing >= K.CRASH_V ? K.CRASH_KEEP : 1;
    if (!outI) { shove(i, Js / mi, Jx / mi, (ci * J + di * F) / (mi * G2), ai * p.cos + bi * p.sin < 0, soft); a.speed *= keep; }
    if (!outJ) { shove(j, -Js / mj, -Jx / mj, -(cj * J + dj * F) / (mj * G2), aj * q.cos + bj * q.sin < 0, soft); b.speed *= keep; }
  }

  function apart(fixed) {
    for (let round = 0; round < K.ROUNDS; round++) {
      let moved = false;
      for (let i = 0; i < n; i++) if (inPlay(i)) for (let j = i + 1; j < n; j++) if (inPlay(j) && meets(i, j) && !sunk()) { separate(i, j, fixed); moved = true; }
      if (!moved) return;
    }
  }
  function step() {
    for (let id = 0; id < n; id++) poseBody(bodies[id], racers[id], aux[id]);
    any = false;
    for (let i = 0; i < n; i++) if (inPlay(i)) for (let j = i + 1; j < n; j++) {
      if (!inPlay(j) || !meets(i, j)) continue;
      any = true;
      collide(i, j);
      if (inPlay(i) && inPlay(j)) { poseBody(bodies[i], racers[i], aux[i]); poseBody(bodies[j], racers[j], aux[j]); separate(i, j, null); }
      if (!inPlay(i)) break;
    }
    if (any) apart(null);
  }
  function settle(fixed) {
    for (let id = 0; id < n; id++) poseBody(bodies[id], racers[id], aux[id]);
    apart(fixed);
  }
  return {
    step, settle,
    overlap(i, j) { return inPlay(i) && inPlay(j) && meets(i, j) ? hit.depth : 0; },
  };
}
