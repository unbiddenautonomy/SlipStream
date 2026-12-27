// src/engine/spline.js — closed centreline, 800 arc-length frames and the frame queries (plan 03 sections 3.9, 3.13).
//
// GENERATOR FILE. buildFrames and everything it calls is a port of the Stage 1 reference generator: same constants,
// same order of floating-point operations. It uses only + - * /, Math.sqrt and the exact Math members; every other
// function comes from dmath.js. The centreline is evaluated here (curvePoint) and never through
// THREE.CatmullRomCurve3, whose Math.pow(d2, 0.25) engines round differently.
//
// attachQueries (run-time) adds getFrameAt, trackToWorld and worldToTrack to a TrackDef. They write into caller-supplied
// objects and allocate nothing per call; their sines and cosines come from trackProfile.js.
import { Vector3 } from 'three';
import { FRAME_COUNT, createTrackFrame, wrap01 } from '../contracts.js';
import { datan2, dsin, dcos, dasin, dacos, droot4, PI, TAU, DEG } from './dmath.js';
import { PROFILE_RAMP, isCurved, offset, inverse, surfaceBasis } from './trackProfile.js';

const V3 = Vector3;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** Spline constants (GRAMMAR_VERSION 1). trackGrammar.G refers to these, so each number has one home. */
export const SPLINE = Object.freeze({
  SUB: 12,                 // arc-table samples per control-point span
  PITCH_LOCK: 70 * DEG,    // level lock is measured only where |pitch| <= this
  PROFILE_RAMP,            // metres over which a curved profile morphs in and out
});

// ------------------------------------------------------------------ vector helpers (exact arithmetic only)
/** Signed angle from a to b about axis. */
export const signedAngle = (a, b, axis) => datan2(new V3().crossVectors(a, b).dot(axis), a.dot(b));
/** Unsigned angle between two vectors (diagnostics only). Vector3.angleTo is not used. */
export const angleBetween = (a, b) => { const den = Math.sqrt(a.lengthSq() * b.lengthSq()); return den === 0 ? PI / 2 : dacos(clamp(a.dot(b) / den, -1, 1)); };

/**
 * Point on the closed centripetal Catmull-Rom spline through `P` (Vector3[]) at u in [0, 1]. This is the curve of
 * THREE.CatmullRomCurve3(P, true, 'centripetal') in three r187, evaluated with the same operations in the same order,
 * except that the knot interval is sqrt(sqrt(d2)) where three calls Math.pow(d2, 0.25).
 */
export function curvePoint(P, u, out) {
  const l = P.length, p = l * u;
  let ip = Math.floor(p); const w = p - ip;
  ip += ip > 0 ? 0 : (Math.floor(Math.abs(ip) / l) + 1) * l;
  const p0 = P[(ip - 1) % l], p1 = P[ip % l], p2 = P[(ip + 1) % l], p3 = P[(ip + 2) % l];
  let dt0 = droot4(p0.distanceToSquared(p1)), dt1 = droot4(p1.distanceToSquared(p2)), dt2 = droot4(p2.distanceToSquared(p3));
  if (dt1 < 1e-4) dt1 = 1.0;
  if (dt0 < 1e-4) dt0 = dt1;
  if (dt2 < 1e-4) dt2 = dt1;
  return out.set(crAxis(p0.x, p1.x, p2.x, p3.x, dt0, dt1, dt2, w), crAxis(p0.y, p1.y, p2.y, p3.y, dt0, dt1, dt2, w), crAxis(p0.z, p1.z, p2.z, p3.z, dt0, dt1, dt2, w));
}
function crAxis(x0, x1, x2, x3, dt0, dt1, dt2, w) {
  let t1 = (x1 - x0) / dt0 - (x2 - x0) / (dt0 + dt1) + (x2 - x1) / dt1;
  let t2 = (x2 - x1) / dt1 - (x3 - x1) / (dt1 + dt2) + (x3 - x2) / dt2;
  t1 *= dt1; t2 *= dt1;
  const c0 = x1, c1 = t1, c2 = -3 * x1 + 3 * x2 - 2 * t1 - t2, c3 = 2 * x1 - 2 * x2 + t1 + t2;
  const w2 = w * w, w3 = w2 * w;
  return c0 + c1 * w + c2 * w2 + c3 * w3;
}
const CURVE_DELTA = 0.0001;
const _c1 = new V3(), _c2 = new V3();
/** Unit tangent at u: the chord between u - 0.0001 and u + 0.0001, both clamped to [0, 1] (as THREE.Curve.getTangent). */
export function curveTangent(P, u, out) {
  let u1 = u - CURVE_DELTA, u2 = u + CURVE_DELTA;
  if (u1 < 0) u1 = 0;
  if (u2 > 1) u2 = 1;
  curvePoint(P, u1, _c1); curvePoint(P, u2, _c2);
  return out.copy(_c2).sub(_c1).normalize();
}

/** Double-reflection parallel transport of `r` from (xi, ti) to (xj, tj). Returns a new vector. */
export function transport(r, xi, ti, xj, tj) {
  const v1 = new V3().subVectors(xj, xi); const c1 = v1.dot(v1); if (c1 < 1e-12) return r.clone();
  const rL = r.clone().addScaledVector(v1, -2 / c1 * v1.dot(r)), tL = ti.clone().addScaledVector(v1, -2 / c1 * v1.dot(ti));
  const v2 = new V3().subVectors(tj, tL); const c2 = v2.dot(v2); if (c2 < 1e-12) return rL;
  return rL.addScaledVector(v2, -2 / c2 * v2.dot(rL));
}

/**
 * Raw frames of a closed loop.
 * cps: [{pos, roll, width, profile, gap, rails, split, lift, chunk, side}] (cps[0] is the start line; width is a multiplier).
 * `side` is set inside a loop: the road's up is then side x tangent, also upside down, and not the world's up.
 * rollWinding: total designed roll accumulated over the lap (a multiple of 2*PI). cps[0] seen from the end of the lap
 * carries roll = cps[0].roll + rollWinding.
 * Returns { frames, L, ds, kMax, pitchMax, holonomy, maxDrift, wrapGap, maxStep }. Each raw frame has
 * s, pos, T, N, B, roll, widthMul, split, lift, profile, gap, rails, chunk, side, curveLat, curveVert (plus nPT and lam).
 * pitchMax leaves loops out.
 */
export function buildFrames(cps, rollWinding) {
  const N = FRAME_COUNT, M = cps.length;
  const P = cps.map((c) => c.pos);
  const Dn = M * SPLINE.SUB;
  const lens = new Float64Array(Dn + 1); const tmpA = new V3(), tmpB = new V3();
  curvePoint(P, 0, tmpA);
  for (let i = 1; i <= Dn; i++) { curvePoint(P, i / Dn, tmpB); lens[i] = lens[i - 1] + tmpB.distanceTo(tmpA); tmpA.copy(tmpB); }
  const L = lens[Dn], ds = L / N;
  const cpS = new Float64Array(M + 1); for (let j = 0; j <= M; j++) cpS[j] = lens[j * SPLINE.SUB];
  const frames = []; let k = 0, cj = 0;
  for (let i = 0; i < N; i++) {
    const s = i * ds; while (k < Dn - 1 && lens[k + 1] <= s) k++;
    const f = (s - lens[k]) / Math.max(1e-9, lens[k + 1] - lens[k]); const u = (k + f) / Dn;
    const pos = curvePoint(P, u, new V3()), tan = curveTangent(P, u, new V3()).normalize();
    while (cj < M - 1 && cpS[cj + 1] <= s) cj++;
    const a = cps[cj], b = cps[(cj + 1) % M]; const g = clamp((s - cpS[cj]) / Math.max(1e-9, cpS[cj + 1] - cpS[cj]), 0, 1);
    const rollB = (cj + 1 === M) ? b.roll + rollWinding : b.roll;
    // Continuous attributes interpolate across the span; discrete ones belong to the span's END control point.
    frames.push({
      s, pos, T: tan, roll: a.roll + (rollB - a.roll) * g, widthMul: a.width + (b.width - a.width) * g,
      split: a.split + (b.split - a.split) * g, lift: a.lift + (b.lift - a.lift) * g,
      profile: b.profile, gap: b.gap, rails: b.rails, chunk: b.chunk, side: b.side || null,
    });
  }
  // 1. parallel transport
  const Y = new V3(0, 1, 0);
  const n0 = Y.clone().addScaledVector(frames[0].T, -Y.dot(frames[0].T)).normalize();
  frames[0].nPT = n0;
  for (let i = 1; i < N; i++) {
    const n = transport(frames[i - 1].nPT, frames[i - 1].pos, frames[i - 1].T, frames[i].pos, frames[i].T);
    n.addScaledVector(frames[i].T, -n.dot(frames[i].T)).normalize(); frames[i].nPT = n;
  }
  const nWrap = transport(frames[N - 1].nPT, frames[N - 1].pos, frames[N - 1].T, frames[0].pos, frames[0].T);
  const holonomy = signedAngle(nWrap, n0, frames[0].T);
  // 2. level-lock twist
  const PITCH_OK = dsin(SPLINE.PITCH_LOCK); let prevLam = 0, maxDrift = 0;
  for (let i = 0; i < N; i++) {
    const fr = frames[i];
    if (fr.side || Math.abs(fr.T.y) <= PITCH_OK) {
      const up = fr.side ? new V3().crossVectors(fr.side, fr.T).normalize() : Y.clone().addScaledVector(fr.T, -Y.dot(fr.T)).normalize();
      let lam = signedAngle(fr.nPT, up, fr.T);
      lam += Math.round((prevLam - lam) / TAU) * TAU; fr.lam = lam; prevLam = lam;
      maxDrift = Math.max(maxDrift, Math.abs(lam));
    } else fr.lam = null;
  }
  for (let i = 0; i < N; i++) if (frames[i].lam === null) {
    let a = i - 1; while (frames[(a + N) % N].lam === null) a--; let b = i + 1; while (frames[b % N].lam === null) b++;
    const la = frames[(a + N) % N].lam, lb = frames[b % N].lam; frames[i].lam = la + (lb - la) * (i - a) / (b - a);
  }
  // 3. designed roll
  for (let i = 0; i < N; i++) {
    const fr = frames[i], ang = fr.lam + fr.roll, c = dcos(ang), sn = dsin(ang);
    const b0 = new V3().crossVectors(fr.T, fr.nPT);
    fr.N = fr.nPT.clone().multiplyScalar(c).addScaledVector(b0, sn).normalize();
    fr.B = new V3().crossVectors(fr.T, fr.N);
  }
  // 4. curvature (central differences), then 5-tap binomial smoothing
  let kMax = 0, pitchMax = 0; const kLraw = new Float64Array(N), kVraw = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = frames[(i + N - 1) % N].T, b = frames[(i + 1) % N].T; const dT = new V3().subVectors(b, a).multiplyScalar(1 / (2 * ds));
    kLraw[i] = dT.dot(frames[i].B); kVraw[i] = dT.dot(frames[i].N);
    kMax = Math.max(kMax, dT.length()); if (!frames[i].side) pitchMax = Math.max(pitchMax, Math.abs(dasin(clamp(frames[i].T.y, -1, 1))));
  }
  const sm = (arr) => { const o = new Float64Array(N); for (let i = 0; i < N; i++) o[i] = (arr[(i + N - 2) % N] + 4 * arr[(i + N - 1) % N] + 6 * arr[i] + 4 * arr[(i + 1) % N] + arr[(i + 2) % N]) / 16; return o; };
  const kL = sm(kLraw), kV = sm(kVraw);
  for (let i = 0; i < N; i++) { frames[i].curveLat = kL[i]; frames[i].curveVert = kV[i]; }
  const wrapGap = angleBetween(frames[N - 1].N, frames[0].N);
  let maxStep = 0; for (let i = 0; i < N; i++) maxStep = Math.max(maxStep, angleBetween(frames[i].N, frames[(i + 1) % N].N));
  return { frames, L, ds, kMax, pitchMax, holonomy, maxDrift, wrapGap, maxStep };
}

// ------------------------------------------------------------------ frame queries (run-time; plan 03 section 3.13)

/**
 * The eased morph table: one value per frame for profileBlend, the median half-width of a fork (splitOffset - width / 4)
 * and splitLift. Every profile run starts from the flat ribbon at its first frame and returns to it at the first frame
 * after the run; where a halfpipe meets a tunnel directly both fade over PROFILE_RAMP metres. Changes no frame and no hash.
 */
function buildMorphTable(track) {
  const N = FRAME_COUNT;
  const F = track.frames, ds = track.length / N;
  const blend = new Float64Array(N), extra = new Float64Array(N), lift = new Float64Array(N);
  const smooth01 = (u) => { const c = clamp(u, 0, 1); return c * c * (3 - 2 * c); };
  for (let i = 0; i < N; i++) {
    blend[i] = F[i].profileBlend;
    if (F[i].profileType === 'split') { extra[i] = Math.max(0, F[i].splitOffset - F[i].width / 4); lift[i] = F[i].splitLift; }
  }
  let start = -1;
  for (let i = 0; i < N && start < 0; i++) if (F[i].profileType !== F[(i + N - 1) % N].profileType) start = i;
  if (start >= 0) {
    let a = start;
    do {
      const type = F[a].profileType; let len = 1;
      while (len < N && F[(a + len) % N].profileType === type) len++;
      const prev = F[(a + N - 1) % N].profileType, next = F[(a + len) % N].profileType;
      for (let k = 0; k < len; k++) {
        const i = (a + k) % N;
        if (isCurved(type)) {
          const wIn = isCurved(prev) ? smooth01((k * ds) / PROFILE_RAMP) : (k === 0 ? 0 : 1);
          const wOut = isCurved(next) ? smooth01(((len - k) * ds) / PROFILE_RAMP) : 1;
          blend[i] *= wIn * wOut;
        } else if (type === 'split' && k === 0) { extra[i] = 0; lift[i] = 0; }
      }
      a = (a + len) % N;
    } while (a !== start);
  }
  return { blend, extra, lift };
}

/**
 * Adds getFrameAt, trackToWorld and worldToTrack to `track` (which needs frames, length and rollWinding).
 * The eased morph table lives in this closure; TrackDef gains no field for it. Returns the track.
 */
export function attachQueries(track) {
  const N = FRAME_COUNT;
  const M = buildMorphTable(track);
  const scratch = createTrackFrame();
  const _off = { lat: 0, up: 0 }, _inv = { x: 0, y: 0 }, _nL = new V3(), _r = new V3();

  /** Interpolated frame at any t (wraps). Fills `out` (a TrackFrame) or a new one. */
  function getFrameAt(t, out) {
    if (!out) out = createTrackFrame();
    const F = track.frames, L = track.length, ds = L / N;
    const tw = wrap01(t);
    const q = tw * N, iq = Math.floor(q + 1e-9);            // snap rule: frames[i].t returns frame i
    const g = clamp(q - iq, 0, 1), i = iq % N, j = (i + 1) % N;
    const A = F[i], B = F[j];
    // cubic Hermite between the two frame positions, end tangents T * ds
    const g2 = g * g, g3 = g2 * g;
    const h00 = 2 * g3 - 3 * g2 + 1, h10 = (g3 - 2 * g2 + g) * ds, h01 = -2 * g3 + 3 * g2, h11 = (g3 - g2) * ds;
    const pa = A.position, ta = A.tangent, pb = B.position, tb = B.tangent;
    out.position.set(
      pa.x * h00 + ta.x * h10 + pb.x * h01 + tb.x * h11,
      pa.y * h00 + ta.y * h10 + pb.y * h01 + tb.y * h11,
      pa.z * h00 + ta.z * h10 + pb.z * h01 + tb.z * h11,
    );
    const T = out.tangent.set(ta.x + (tb.x - ta.x) * g, ta.y + (tb.y - ta.y) * g, ta.z + (tb.z - ta.z) * g).normalize();
    const na = A.normal, nb = B.normal;
    const Nn = out.normal.set(na.x + (nb.x - na.x) * g, na.y + (nb.y - na.y) * g, na.z + (nb.z - na.z) * g);
    Nn.addScaledVector(T, -Nn.dot(T)).normalize();
    out.binormal.crossVectors(T, Nn);
    const same = A.profileType === B.profileType;
    const width = A.width + (B.width - A.width) * g;
    const rollB = j === 0 ? B.roll + track.rollWinding : B.roll;
    out.t = tw; out.arcLength = tw * L;
    out.width = width;
    out.roll = A.roll + (rollB - A.roll) * g;
    out.curveLat = A.curveLat + (B.curveLat - A.curveLat) * g;
    out.curveVert = A.curveVert + (B.curveVert - A.curveVert) * g;
    out.profileType = A.profileType;
    if (isCurved(A.profileType)) {
      const ai = M.blend[i];
      out.profileBlend = ai + ((same ? M.blend[j] : 0) - ai) * g;
    } else out.profileBlend = A.profileBlend;
    if (A.profileType === 'split') {
      const ei = M.extra[i], li = M.lift[i];
      out.splitOffset = width / 4 + (ei + ((same ? M.extra[j] : 0) - ei) * g);
      out.splitLift = li + ((same ? M.lift[j] : 0) - li) * g;
    } else { out.splitOffset = A.splitOffset; out.splitLift = A.splitLift; }
    out.isGap = A.isGap; out.padType = A.padType; out.padX = A.padX; out.speedClass = A.speedClass;
    out.chunkId = A.chunkId; out.chunkIndex = A.chunkIndex; out.hasRails = A.hasRails;
    return out;
  }

  /** Track coordinates (t, x, y) -> world point. y is measured along the LOCAL surface normal at x. */
  function trackToWorld(t, x, y, out) {
    if (!out) out = new V3();
    const f = getFrameAt(t, scratch);
    offset(f.profileType, f.width, f.profileBlend, x, f.splitLift, _off);
    surfaceBasis(f, x, null, _nL);
    return out.copy(f.position).addScaledVector(f.binormal, _off.lat).addScaledVector(f.normal, _off.up).addScaledVector(_nL, y);
  }

  /** World point -> { t, x, y }. hintT is optional; without it the nearest frame seeds the search. */
  function worldToTrack(P, hintT, out) {
    if (!out) out = { t: 0, x: 0, y: 0 };
    const F = track.frames, L = track.length, ds = L / N;
    let i = 0;
    if (hintT !== undefined && hintT !== null) i = Math.floor(wrap01(hintT) * N) % N;
    else {
      let best = Infinity;
      for (let k = 0; k < N; k++) { const d2 = F[k].position.distanceToSquared(P); if (d2 < best) { best = d2; i = k; } }
    }
    // walk whole frames until the point is within half a frame of frame i along its tangent
    let d = 0;
    for (let it = 0; it < 12; it++) {
      d = _r.subVectors(P, F[i].position).dot(F[i].tangent);
      const step = Math.round(d / ds);
      if (step === 0) break;
      i = (((i + clamp(step, -8, 8)) % N) + N) % N;
    }
    // refine on the interpolated frame: each pass shrinks the error by about |curveLat * x|
    let t = wrap01((i + d / ds) / N);
    let f = getFrameAt(t, scratch);
    for (let it = 0; it < 6; it++) {
      d = _r.subVectors(P, f.position).dot(f.tangent);
      if (Math.abs(d) < 0.001) break;
      t = wrap01(t + d / L); f = getFrameAt(t, scratch);
    }
    _r.subVectors(P, f.position);
    inverse(f.profileType, f.width, f.profileBlend, _r.dot(f.binormal), _r.dot(f.normal), f.splitLift, _inv);
    out.t = t; out.x = _inv.x; out.y = _inv.y;
    return out;
  }

  track.getFrameAt = getFrameAt;
  track.trackToWorld = trackToWorld;
  track.worldToTrack = worldToTrack;
  return track;
}
