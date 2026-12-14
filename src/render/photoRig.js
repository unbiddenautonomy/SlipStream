// src/render/photoRig.js — the numbers of Photo Mode (Stage 5): an orbit and dolly camera around the frozen vehicle,
// with roll, field of view and bloom strength inside fixed limits. Pure: plain arrays and numbers, no three.js, no
// DOM and no clock, so the unit tests pin every limit. photoMode.js turns a pose into a camera.
//
// The orbit is measured in the vehicle's own frame (the track's up and forward at the vehicle), not in world axes, so
// the camera stays above the road on a banked wall and under a loop as well.

export const PHOTO = Object.freeze({
  FOV: Object.freeze([25, 110]),                  // degrees
  ROLL: Object.freeze([-180, 180]),               // degrees
  BLOOM: Object.freeze([0, 1.5]),                 // UnrealBloomPass strength (the race uses 0.65)
  DISTANCE: Object.freeze([2.5, 80]),             // metres from the look-at point
  PITCH: Object.freeze([-0.35, 1.5]),             // radians above the road plane (-20 to 86 degrees)
  PAN_MAX: 15,                                    // metres the look-at point may leave the vehicle
  ORBIT_RATE: 1.6, DOLLY_RATE: 1.2,               // held key or stick: radians per second, e-folds per second
  ROLL_RATE: 60, FOV_RATE: 30,                    // held key: degrees per second
  DRAG: 0.005, WHEEL: 0.0015, PAN_DRAG: 0.0025,   // pointer: radians per pixel, e-folds per wheel unit, distances per pixel
  FILE_EXT: 'png',
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a, b, k = 1) => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const unit = (a, d) => { const n = Math.hypot(a[0], a[1], a[2]); return n > 1e-9 ? [a[0] / n, a[1] / n, a[2] / n] : d; };

/**
 * The state of a photo session, from the frozen frame.
 * @param {{target: number[], up: number[], forward: number[], position: number[], fov: number, bloom: number}} from
 *   target: the vehicle as drawn; up, forward: the track's normal and tangent there; position, fov: the race camera of
 *   that frame; bloom: the pipeline's strength of that frame. The first pose is the race camera's own view point, so
 *   opening Photo Mode does not move the picture.
 */
export function createPhotoState({ target, up, forward, position, fov, bloom }) {
  const u = unit(up || [0, 1, 0], [0, 1, 0]);
  let f = add(forward || [0, 0, 1], u, -dot(forward || [0, 0, 1], u));           // forward made square to up
  f = unit(f, unit(cross(u, [1, 0, 0]), [0, 0, 1]));
  const r = cross(u, f), d = add(position || add(target, f, -8), target, -1);
  const distance = clamp(Math.hypot(d[0], d[1], d[2]) || 8, PHOTO.DISTANCE[0], PHOTO.DISTANCE[1]);
  const h = dot(d, u), back = -dot(d, f), side = dot(d, r);
  return {
    target: target.slice(0, 3), up: u, forward: f, right: r, pan: [0, 0, 0],
    yaw: Math.atan2(side, back), pitch: clamp(Math.atan2(h, Math.hypot(back, side)), PHOTO.PITCH[0], PHOTO.PITCH[1]), distance,
    roll: 0, fov: clamp(num(fov, 60), PHOTO.FOV[0], PHOTO.FOV[1]), bloom: clamp(num(bloom, 0.65), PHOTO.BLOOM[0], PHOTO.BLOOM[1]), hideHud: true,
  };
}

/** Set one slider value inside its limits: 'roll' | 'fov' | 'bloom' | 'distance'. Returns the state. */
export function photoSet(state, key, value) {
  const lim = { roll: PHOTO.ROLL, fov: PHOTO.FOV, bloom: PHOTO.BLOOM, distance: PHOTO.DISTANCE }[key];
  if (lim && Number.isFinite(value)) state[key] = clamp(value, lim[0], lim[1]);
  return state;
}

/**
 * One frame of input. Rates are -1..1 (held keys or a stick), the pointer values are this frame's pixels and wheel units.
 * @param {{orbitX?: number, orbitY?: number, dolly?: number, roll?: number, fov?: number, dragX?: number, dragY?: number,
 *   panX?: number, panY?: number, wheel?: number}} input   dolly and wheel: positive moves away
 */
export function photoStep(state, input, dt) {
  const i = input || {}, t = clamp(num(dt), 0, 0.1);
  state.yaw += PHOTO.ORBIT_RATE * num(i.orbitX) * t + PHOTO.DRAG * num(i.dragX);
  state.yaw = Math.atan2(Math.sin(state.yaw), Math.cos(state.yaw));
  state.pitch = clamp(state.pitch + PHOTO.ORBIT_RATE * num(i.orbitY) * t + PHOTO.DRAG * num(i.dragY), PHOTO.PITCH[0], PHOTO.PITCH[1]);
  state.distance = clamp(state.distance * Math.exp(PHOTO.DOLLY_RATE * num(i.dolly) * t + PHOTO.WHEEL * num(i.wheel)), PHOTO.DISTANCE[0], PHOTO.DISTANCE[1]);
  state.roll = clamp(state.roll + PHOTO.ROLL_RATE * num(i.roll) * t, PHOTO.ROLL[0], PHOTO.ROLL[1]);
  state.fov = clamp(state.fov + PHOTO.FOV_RATE * num(i.fov) * t, PHOTO.FOV[0], PHOTO.FOV[1]);
  if (num(i.panX) !== 0 || num(i.panY) !== 0) {                               // move the look-at point in the picture plane
    const p = photoPose(state), k = PHOTO.PAN_DRAG * state.distance;
    let pan = add(add(state.pan, p.side, -k * num(i.panX)), p.rise, k * num(i.panY));
    const n = Math.hypot(pan[0], pan[1], pan[2]);
    if (n > PHOTO.PAN_MAX) pan = pan.map((v) => (v * PHOTO.PAN_MAX) / n);
    state.pan = pan;
  }
  return state;
}

/**
 * The camera of a state: { position, lookAt, up, side, rise, fov, roll } with world vectors as arrays. `up` is the
 * camera's up before roll; photoMode.js looks at `lookAt` with it and then turns the camera by `roll` radians about
 * its own view axis.
 */
export function photoPose(state) {
  const cp = Math.cos(state.pitch), sp = Math.sin(state.pitch), cy = Math.cos(state.yaw), sy = Math.sin(state.yaw);
  const out = add(add(add([0, 0, 0], state.forward, -cp * cy), state.right, cp * sy), state.up, sp);     // from the look-at point to the camera
  const lookAt = add(state.target, state.pan), position = add(lookAt, out, state.distance);
  const side = unit(cross(state.up, out), state.right), rise = cross(out, side);
  return { position, lookAt, up: state.up.slice(), side, rise, fov: state.fov, roll: (state.roll * Math.PI) / 180 };
}

/** The file name of a saved picture: slipstream-<track>-<yyyymmdd>-<hhmmss>.png, with a safe track part. */
export function photoFileName(trackId, [y, mo, d, h, mi, s]) {
  const p = (n, w = 2) => String(Math.max(0, n | 0)).padStart(w, '0');
  const id = String(trackId || 'track').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'track';
  return `slipstream-${id}-${p(y, 4)}${p(mo)}${p(d)}-${p(h)}${p(mi)}${p(s)}` + '.' + PHOTO.FILE_EXT;
}
