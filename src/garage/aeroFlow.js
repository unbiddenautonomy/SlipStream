// src/garage/aeroFlow.js — the aero lab's numbers (Stage 3 prompt section 6.8).
// Pure functions, no three.js, no DOM: runs in Node and in the browser.
// Nothing here is a fluid simulation. It is a deterministic picture of the build: the streamlines are pushed aside by the real
// silhouette of the assembled car (so a tall wing or a wide Titan bends them differently), and the three effects a part can
// have on the air (downforce, drag, wake) scale with the build's resolved VehicleSpec.
import { TUNING } from '../engine/tuning.js';

const C = TUNING.car;
export const FLOW = Object.freeze({
  // 36 seeds ahead of the car as [x, height above the road]: a rake of twelve in the centre plane, six over each flank and six outside each side
  centre: [0.10, 0.17, 0.25, 0.34, 0.44, 0.55, 0.67, 0.80, 0.95, 1.12, 1.31, 1.52],
  flank: [0.09, 0.24, 0.42, 0.63, 0.88, 1.18], flankX: [0.55, 1.08],
  zIn: -5.2, zOut: 7.8, points: 96,     // a line runs from zIn (ahead of the nose) to zOut (behind the tail)
  slices: 104, z0: -2.6, z1: 2.6,       // silhouette sampling along the car
  exponent: 2.5,                        // superellipse exponent of the cross-section
  skin: 1.035,                          // the air keeps this much clear of the body
  skinMin: 1.01,                        // and never comes closer than this once the line has been smoothed
  ease: 1.1,                            // metres over which the air starts to give way ahead of the nose
  wakeBase: 1.0, wakeDrag: 2.6,         // wake length = wakeBase + wakeDrag * dragLevel, metres
  upwash: 0.30, upwashLength: 1.4,      // peak rise of the air behind the wing at aeroLevel 1, and where it peaks behind the tail
  tunnelSpeed: 0.8,                     // the lab's wind speed as a share of the build's top speed
});
/** The seed list of FLOW: 36 [x, y] pairs in a fixed order. */
export function seeds(F = FLOW) {
  const out = F.centre.map((y) => [0, y]);
  for (const x of F.flankX) for (const sx of [-1, 1]) for (const y of F.flank) out.push([sx * x, y]);
  return out;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, k) => a + (b - a) * k;

/** 0 (low-drag fin) .. about 1 (heaviest downforce in the catalog): how hard the build presses on the air. */
export const aeroLevel = (spec) => clamp((spec.magDownforce - 18) / 12, 0, 1.5);
/** 0 .. about 1: how much air the build drags along. */
export const dragLevel = (spec) => clamp((spec.aerodynamicDrag - 0.0006) / 0.0004, 0, 1.5);

/**
 * Silhouette of a car from its triangles. `meshes` is a list of { position: Float32Array, index: Uint16Array|Uint32Array|null }
 * already in car space (origin 0.35 m above the road, -Z nose). Returns { top, half, zNose, zTail }: per slice the height above
 * the road and the half width, and where the car begins and ends.
 * Every triangle edge is sampled at the slice planes it crosses, so a long flat panel with vertices only at its ends still counts
 * (sampling vertices alone leaves holes in the profile, and the streamlines then zigzag).
 */
export function silhouette(meshes, F = FLOW) {
  const n = F.slices, top = new Float32Array(n), half = new Float32Array(n), dz = (F.z1 - F.z0) / n;
  const put = (k, x, y) => { if (k < 0 || k >= n) return; if (y + 0.35 > top[k]) top[k] = y + 0.35; const ax = Math.abs(x); if (ax > half[k]) half[k] = ax; };
  const edge = (p, a, b) => {
    const za = p[a + 2], zb = p[b + 2]; put(Math.floor((za - F.z0) / dz), p[a], p[a + 1]);
    const k0 = Math.ceil((Math.min(za, zb) - F.z0) / dz - 0.5), k1 = Math.floor((Math.max(za, zb) - F.z0) / dz - 0.5);
    for (let k = k0; k <= k1; k++) { const z = F.z0 + (k + 0.5) * dz, u = (z - za) / (zb - za); put(k, p[a] + (p[b] - p[a]) * u, p[a + 1] + (p[b + 1] - p[a + 1]) * u); }
  };
  for (const { position: p, index } of meshes) {
    const count = index ? index.length : p.length / 3;
    for (let i = 0; i < count; i += 3) { const a = (index ? index[i] : i) * 3, b = (index ? index[i + 1] : i + 1) * 3, c = (index ? index[i + 2] : i + 2) * 3; edge(p, a, b); edge(p, b, c); edge(p, c, a); }
  }
  let a = 0, b = n - 1; while (a < n - 1 && top[a] < 0.02) a++; while (b > 0 && top[b] < 0.02) b--;
  const smooth = (src) => { const out = new Float32Array(n); for (let i = a; i <= b; i++) { let s = 0, w = 0; for (let j = -3; j <= 3; j++) { const k = Math.min(b, Math.max(a, i + j)), ww = 4 - Math.abs(j); s += src[k] * ww; w += ww; } out[i] = s / w; } return out; };
  return { top: smooth(top), half: smooth(half), zNose: F.z0 + a * dz, zTail: F.z0 + (b + 1) * dz };
}

/** The body the air sees at station z as [height, half width]: the silhouette, a short ease-in ahead of the nose and a decaying wake behind the tail. */
export function section(sil, z, wake, F = FLOW) {
  const n = F.slices, dz = (F.z1 - F.z0) / n, at = (zz) => { const u = clamp((zz - F.z0) / dz - 0.5, 0, n - 1), i = Math.floor(u), j = Math.min(n - 1, i + 1), k = u - i; return [lerp(sil.top[i], sil.top[j], k), lerp(sil.half[i], sil.half[j], k)]; };
  if (z < sil.zNose) { const [t, h] = at(sil.zNose + dz), k = clamp(1 - (sil.zNose - z) / F.ease, 0, 1), e = k * k * (3 - 2 * k); return [t * e, h * e]; }
  if (z > sil.zTail) { const [t, h] = at(sil.zTail - dz), e = Math.exp(-(z - sil.zTail) / wake); return [t * e, h * e]; }
  return at(z);
}

/**
 * The 36 streamlines of a build.
 * Returns { count, points, position: Float32Array(count * points * 3) in car space, load: Float32Array(count * points) 0..1,
 *           phase: Float32Array(count) } where `load` is 0 for undisturbed air, about 0.5 for air that is being turned or pressed
 *           and 1 for the heart of the wake: the lab colours a line by it.
 */
export function streamlines(sil, spec, F = FLOW) {
  const S = seeds(F), count = S.length, P = F.points, position = new Float32Array(count * P * 3), load = new Float32Array(count * P), phase = new Float32Array(count);
  const aero = aeroLevel(spec), drag = dragLevel(spec), wake = F.wakeBase + F.wakeDrag * drag, e = F.exponent, step = (F.zOut - F.zIn) / (P - 1), rr = new Float32Array(P), tmp = new Float32Array(P), lo = new Float32Array(P);
  for (let line = 0; line < count; line++) {
    const [x0, y0] = S[line], r0 = Math.hypot(x0, y0), th = Math.atan2(y0, x0), ct = Math.cos(th), st = Math.sin(th);
    phase[line] = (line * 0.6180339887) % 1;
    // radius of the body in this line's direction, and the line pushed out by it (stream surfaces of a slender body: r'^2 = r0^2 + R^2)
    for (let i = 0; i < P; i++) {
      const [h, a] = section(sil, F.zIn + i * step, wake, F);
      const R = h > 1e-4 && a > 1e-4 ? F.skin * Math.pow(Math.pow(Math.abs(ct) / a, e) + Math.pow(Math.abs(st) / h, e), -1 / e) : 0;
      rr[i] = Math.sqrt(r0 * r0 + R * R); const Rm = R * F.skinMin / F.skin; lo[i] = Math.sqrt(r0 * r0 + Rm * Rm);
    }
    for (let pass = 0; pass < 2; pass++) { for (let i = 0; i < P; i++) tmp[i] = (rr[Math.max(0, i - 1)] + 2 * rr[i] + rr[Math.min(P - 1, i + 1)]) / 4; rr.set(tmp); }
    // smoothing rounds off a sharp peak of the body (the Dart's canopy): never let it pull the line into the body
    for (let i = 0; i < P; i++) if (rr[i] < lo[i]) rr[i] = lo[i];
    const near = Math.exp(-(r0 * r0) / 0.9);
    for (let i = 0; i < P; i++) {
      const z = F.zIn + i * step, s = z - sil.zTail;
      // behind the wing the air is thrown upward in proportion to the downforce
      const u = Math.max(0, s + 0.5) / F.upwashLength, lift = F.upwash * aero * near * u * Math.exp(1 - u) * Math.max(0, st);
      const k = (line * P + i) * 3; position[k] = rr[i] * ct; position[k + 1] = Math.max(0.03, rr[i] * st + lift) - 0.35; position[k + 2] = z;
      // how disturbed the air is here: being turned by the body, pressed by the wing, or caught in the wake
      const turn = Math.abs(rr[Math.min(P - 1, i + 1)] - rr[Math.max(0, i - 1)]) / (2 * step);
      const pressed = aero * near * Math.exp(-(((s + 0.3) / 0.9) ** 2)), inWake = s > 0 ? near * Math.exp(-s / (wake * 1.2)) * (0.35 + 0.5 * drag) : 0;
      load[line * P + i] = clamp(0.7 * turn * near + 0.55 * pressed + inWake, 0, 1);
    }
  }
  return { count, points: P, position, load, phase };
}

/**
 * Forces of a build in the lab's wind, in newtons, from the same terms the physics uses.
 *   down  = mass * magDownforce (the mag-lock does not depend on speed), split front / rear by the aero kit's balance
 *   drag  = mass * (C_ROLL + aerodynamicDrag * V^2) with V = tunnelSpeed * topSpeed (the off-throttle deceleration of the car solver)
 * `balance` is the share of the downforce on the front axle (a display value of the aero kit, 0.38 .. 0.52).
 */
export function forces(spec, balance = 0.45, F = FLOW) {
  const V = F.tunnelSpeed * spec.topSpeed, down = spec.mass * spec.magDownforce, drag = spec.mass * (C.C_ROLL + spec.aerodynamicDrag * V * V);
  return { speed: V, down, front: down * balance, rear: down * (1 - balance), drag, efficiency: down / drag };
}

export const THERMAL = Object.freeze({ ambient: 300, max: 1100, speed: 40, slipShare: 0.75, frontShare: 0.45, kelvinPerWatt: 0.85, heatTime: 1.6, coolTime: 2.8, bank: 0.045 });
/**
 * The drift test. Returns the slip angle of the test (radians), the friction power per kilogram on the rear tyres and the
 * temperatures the front and rear tyres settle at (kelvin), from the grip terms of the car solver:
 *   mu = lateralGrip * lerp(MU_HOVER, MU_TACTILE, surfaceGripFactor) ; load = magDownforce + lerp(LOADSENS_HOVER, LOADSENS_TACTILE, surfaceGripFactor) * G_LOAD
 */
export function driftTest(spec, T = THERMAL) {
  const sgf = spec.surfaceGripFactor, mu = spec.lateralGrip * lerp(C.MU_HOVER, C.MU_TACTILE, sgf), loadN = spec.magDownforce + lerp(C.LOADSENS_HOVER, C.LOADSENS_TACTILE, sgf) * C.G_LOAD;
  const slip = T.slipShare * spec.maxSlipAngle, power = mu * loadN * T.speed * Math.sin(slip);
  return { slip, power, rear: clamp(T.ambient + T.kelvinPerWatt * power, T.ambient, T.max), front: clamp(T.ambient + T.frontShare * T.kelvinPerWatt * power, T.ambient, T.max) };
}
/** One step of a tyre's temperature toward its target (first-order lag, faster heating than cooling). */
export function stepTemperature(temp, target, dt, T = THERMAL) { const tau = target > temp ? T.heatTime : T.coolTime; return temp + (target - temp) * (1 - Math.exp(-dt / tau)); }
