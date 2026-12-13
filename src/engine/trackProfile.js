// src/engine/trackProfile.js — road cross-section maths (plan 03 section 3.12).
//
// One module maps a lateral arc coordinate x to the road surface. Physics, the debug road mesh, the cameras and the
// frame queries all call it. Run-time code, not a generator file: it uses Math freely and allocates nothing per call.
//
// Profiles, with W the drivable width and b = blend (0 = flat ribbon, 1 = full shape):
//   open, split  flat (split: each branch W / 2 wide, the vertical fork offsets the halves by -sign(x) * splitLift)
//   halfpipe     flat floor |x| <= 0.2 W, then a wall of radius 0.3 W / (pi / 2) that reaches vertical at the edge
//   tunnel       the lower 140 degrees of a tube of radius W / (140 degrees in radians)

const HALF_PI = Math.PI / 2;
const D70 = (70 * Math.PI) / 180;

/** Length in metres over which a curved profile morphs in from the flat ribbon (also the generator's blend ramp). */
export const PROFILE_RAMP = 40;

/** True for the profiles whose surface is curved across the road. */
export const isCurved = (p) => p === 'halfpipe' || p === 'tunnel';

/**
 * Surface tilt in radians at lateral arc coordinate x. Positive = the surface rises toward +x.
 * @param {string} profileType
 * @param {number} W
 * @param {number} blend
 * @param {number} x
 * @returns {number}
 */
export function tilt(profileType, W, blend, x) {
  if (profileType === 'halfpipe') {
    const a = 0.2 * W, r = (0.3 * W) / HALF_PI, ax = Math.abs(x);
    return ax <= a ? 0 : blend * Math.sign(x) * Math.min(HALF_PI, (ax - a) / r);
  }
  if (profileType === 'tunnel') {
    const R = W / (2 * D70);
    const v = x / R;
    return blend * (v < -D70 ? -D70 : v > D70 ? D70 : v);
  }
  return 0;
}

/**
 * Surface point for lateral arc coordinate x, in the frame's (binormal, normal) plane. The integral of tilt().
 * @param {string} profileType
 * @param {number} W
 * @param {number} blend
 * @param {number} x
 * @param {number} splitLift
 * @param {{lat: number, up: number}} [out]
 * @returns {{lat: number, up: number}}
 */
export function offset(profileType, W, blend, x, splitLift = 0, out = { lat: 0, up: 0 }) {
  if (profileType === 'split') { out.lat = x; out.up = -Math.sign(x) * splitLift; return out; }
  if (profileType === 'tunnel') {
    if (blend < 1e-4) { out.lat = x; out.up = 0; return out; }
    const Rb = W / (2 * D70) / blend;
    out.lat = Rb * Math.sin(x / Rb); out.up = Rb * (1 - Math.cos(x / Rb));
    return out;
  }
  if (profileType === 'halfpipe') {
    const a = 0.2 * W, r = (0.3 * W) / HALF_PI, ax = Math.abs(x);
    if (ax <= a || blend < 1e-4) { out.lat = x; out.up = 0; return out; }
    const rb = r / blend, th = Math.min(blend * HALF_PI, (ax - a) / rb);
    out.lat = Math.sign(x) * (a + rb * Math.sin(th)); out.up = rb * (1 - Math.cos(th));
    return out;
  }
  out.lat = x; out.up = 0;
  return out;
}

/**
 * Inverse of offset() plus height: a point (lat, up) in the frame plane -> track coordinates (x, y).
 * Valid while the point is below the local centre of curvature (y up to about 4.4 m over the narrowest halfpipe wall).
 * @returns {{x: number, y: number}}
 */
export function inverse(profileType, W, blend, lat, up, splitLift = 0, out = { x: 0, y: 0 }) {
  if (profileType === 'split') { out.x = lat; out.y = up + Math.sign(lat) * splitLift; return out; }
  if (profileType === 'tunnel') {
    if (blend < 1e-4) { out.x = lat; out.y = up; return out; }
    const Rb = W / (2 * D70) / blend;
    out.x = Rb * Math.atan2(lat, Rb - up); out.y = Rb - Math.hypot(lat, Rb - up);
    return out;
  }
  if (profileType === 'halfpipe') {
    const a = 0.2 * W, r = (0.3 * W) / HALF_PI, al = Math.abs(lat);
    if (al <= a || blend < 1e-4) { out.x = lat; out.y = up; return out; }
    const rb = r / blend;
    let th = Math.atan2(al - a, rb - up);
    const thMax = blend * HALF_PI;
    th = th < 0 ? 0 : th > thMax ? thMax : th;
    out.x = Math.sign(lat) * (a + rb * th); out.y = rb - Math.hypot(al - a, rb - up);
    return out;
  }
  out.x = lat; out.y = up;
  return out;
}

/**
 * Local surface basis at lateral coordinate x of a frame:
 *   eX = B cos(theta) + N sin(theta)   (across the surface, toward +x)
 *   nL = N cos(theta) - B sin(theta)   (local surface normal)
 * with theta = tilt(profileType, width, profileBlend, x). Either output may be omitted.
 * @param {{profileType: string, width: number, profileBlend: number, normal: object, binormal: object}} frame
 * @param {number} x
 * @param {import('three').Vector3|null} outEx
 * @param {import('three').Vector3|null} outNl
 * @returns {number} theta
 */
export function surfaceBasis(frame, x, outEx, outNl) {
  const th = tilt(frame.profileType, frame.width, frame.profileBlend, x);
  const c = Math.cos(th), s = Math.sin(th);
  const B = frame.binormal, Nn = frame.normal;
  if (outEx) outEx.set(B.x * c + Nn.x * s, B.y * c + Nn.y * s, B.z * c + Nn.z * s);
  if (outNl) outNl.set(Nn.x * c - B.x * s, Nn.y * c - B.y * s, Nn.z * c - B.z * s);
  return th;
}
