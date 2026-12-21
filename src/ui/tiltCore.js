// src/ui/tiltCore.js — steering with the phone itself: the rules, without a sensor (mobile plan, Tilt mode). Pure.
//
//   upOf(beta, gamma, angle)   where "up" points in the screen's own axes, from the browser's orientation angles
//   steerAngle(up)             degrees the phone is turned like a wheel, right side down positive
//   leanAngle(up)              degrees the top edge is tipped away from upright: 0 upright, 90 flat on a table
//   createTiltCore()           feed(beta, gamma, angle, time) -> smoothed; setLevel(all); read({ jet, gas }) -> values
//
// "Up" is one vector, so nothing jumps where the browser's three angles do (they flip sign with the phone upright in
// landscape, which is how it is held). Steering is measured against the real horizon; the lean against the way the
// player holds the phone, taken when a race starts and by the LEVEL button, which also takes the steering's zero.
import { axis } from './touchCore.js';

const RAD = Math.PI / 180, DEG = 180 / Math.PI;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export const TILT = Object.freeze({
  STEER_FULL: 24, STEER_DEAD: 2, STEER_POWER: 1.2,   // degrees for full steer, well short of where the phone turns its screen
  LEAN_FULL: 22, LEAN_DEAD: 4,                        // degrees for a full climb or dive
  GAS_FROM: 2, GAS_FULL: 9,                           // degrees forward: the gas comes in early, so it can be held for a race
  BRAKE_FROM: 6, BRAKE_FULL: 16,                      // degrees back: later, so easing off is not braking
  SMOOTH: 0.05,                                       // s: time constant against sensor noise and a shaking hand
  FLIPPED: -0.5,                                      // "up" pointing this far down the screen: the phone reports the other landscape
});

export function upOf(beta, gamma, angle) {
  const b = beta * RAD, g = gamma * RAD, a = angle * RAD;
  const x = -Math.cos(b) * Math.sin(g), y = Math.sin(b), z = Math.cos(b) * Math.cos(g);
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z];
}
export const steerAngle = (up) => Math.asin(clamp(-up[0], -1, 1)) * DEG;
/** Turning the phone like a wheel must not lean it: what the turn took from "up" along y is counted back in, less and
 *  less toward a phone lying flat, where y changes sign and there is no wheel to speak of. */
export function leanAngle(up) {
  const [x, y, z] = up, k = Math.min(1, (y / NEAR_FLAT) ** 2);
  return Math.atan2(z, Math.sign(y) * Math.sqrt(y * y + k * x * x)) * DEG;
}

const NEAR_FLAT = 0.25;
const wrap = (d) => ((d + 540) % 360) - 180;
const ramp = (v, from, full) => clamp((v - from) / (full - from), 0, 1);

export function createTiltCore() {
  const up = [0, 0, 0];
  let last = -1, flip = 1, steer0 = 0, lean0 = null;
  const out = { steer: 0, pitch: 0, throttle: 0, brake: 0 };
  const seen = () => [up[0] * flip, up[1] * flip, up[2]];

  /** One sensor reading; `time` in seconds. Returns false for a reading without angles (a computer sends one of those). */
  function feed(beta, gamma, angle, time) {
    if (!Number.isFinite(beta) || !Number.isFinite(gamma)) return false;
    const u = upOf(beta, gamma, Number.isFinite(angle) ? angle : 0), f = last < 0 ? 1 : 1 - Math.exp(-Math.max(0, time - last) / TILT.SMOOTH);
    for (let i = 0; i < 3; i++) up[i] += (u[i] - up[i]) * f;
    last = time;
    return true;
  }
  /** The way the phone is held now is level: for the lean, and with `all` for the steering too. */
  function setLevel(all = false) {
    if (last < 0) return;
    flip = up[1] < TILT.FLIPPED ? -1 : 1;
    lean0 = leanAngle(seen());
    steer0 = all ? steerAngle(seen()) : 0;
  }
  /** The held values. A jet climbs and dives by leaning; a car does its gas and brake that way only with `gas`. */
  function read({ jet = false, gas = false } = {}) {
    if (last >= 0 && lean0 === null) setLevel();
    if (last < 0) { out.steer = out.pitch = out.throttle = out.brake = 0; return out; }
    const u = seen(), fwd = wrap(leanAngle(u) - lean0), byLean = gas && !jet;
    out.steer = axis((steerAngle(u) - steer0) / TILT.STEER_FULL, TILT.STEER_DEAD / TILT.STEER_FULL, TILT.STEER_POWER);
    out.pitch = byLean ? 0 : -axis(fwd / TILT.LEAN_FULL, TILT.LEAN_DEAD / TILT.LEAN_FULL) || 0;     // forward: nose down
    out.throttle = byLean ? ramp(fwd, TILT.GAS_FROM, TILT.GAS_FULL) : 0;
    out.brake = byLean ? ramp(-fwd, TILT.BRAKE_FROM, TILT.BRAKE_FULL) : 0;
    return out;
  }
  return { feed, setLevel, read, get ready() { return last >= 0; }, reset() { last = -1; lean0 = null; steer0 = 0; flip = 1; } };
}
