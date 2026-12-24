// scripts/lib/synthTracks.mjs — synthetic control-point loops and minimal TrackDefs for unit tests (07 section 7.3).
// Every loop starts at the origin heading -Z. Width is a multiplier, as buildFrames expects.
import { Vector3 } from 'three';
import { createTrackFrame, FRAME_COUNT } from '../../src/contracts.js';
import { attachQueries } from '../../src/engine/spline.js';
import { buildCatalog } from '../../src/tracks/catalog.js';

/**
 * The catalog as version 1 of the generator laid it out. Tests with reference numbers (lap times, jumps, hashes) use these:
 * old recipes and share links still build them, and they never change.
 */
export const catalogV1 = () => buildCatalog().map((r) => ({ ...r, v: 1 }));
export const recipeV1 = (id) => catalogV1().find((r) => r.id === id);

/** A control point with the defaults of 07 section 7.3. */
export function cp(pos, init = {}) {
  return { pos, roll: 0, width: 1, profile: 'open', gap: false, rails: true, split: 0, lift: 0, chunk: 0, ...init };
}

/** A flat right-hand circle of radius R through M control points. */
export function circle(R, M) {
  const out = [];
  for (let j = 0; j < M; j++) { const th = (2 * Math.PI * j) / M; out.push(cp(new Vector3(R - R * Math.cos(th), 0, -R * Math.sin(th)))); }
  return out;
}

/** A non-planar loop: parallel transport does not close on it. */
export function twisted(M) {
  const out = [];
  for (let j = 0; j < M; j++) {
    const th = (2 * Math.PI * j) / M;
    out.push(cp(new Vector3(400 - 400 * Math.cos(th), 50 * Math.sin(th) * (1 - Math.cos(th)), -400 * Math.sin(th) * (1 + 0.3 * Math.sin(th)))));
  }
  return out;
}

/** A circle in a plane tilted by aDeg; its pitch reaches aDeg. */
export function tilted(aDeg, M) {
  const a = (aDeg * Math.PI) / 180, out = [];
  for (let j = 0; j < M; j++) {
    const th = (2 * Math.PI * j) / M;
    out.push(cp(new Vector3(400 * (1 - Math.cos(th)) * Math.cos(a), 400 * (1 - Math.cos(th)) * Math.sin(a), -400 * Math.sin(th))));
  }
  return out;
}

/**
 * Turns the result of buildFrames into a minimal TrackDef with frame queries attached.
 * opts: { baseWidth = 25, blend, rollWinding = 0 }
 */
export function toTrackDef(fb, opts = {}) {
  const baseWidth = opts.baseWidth ?? 25;
  const frames = fb.frames.map((f, i) => {
    const width = f.widthMul * baseWidth;
    const split = f.profile === 'split';
    return createTrackFrame({
      t: i / FRAME_COUNT, arcLength: (i / FRAME_COUNT) * fb.L,
      position: f.pos.clone(), tangent: f.T.clone(), normal: f.N.clone(), binormal: f.B.clone(),
      width, roll: f.roll, profileType: f.profile, isGap: f.gap, hasRails: f.rails,
      profileBlend: opts.blend ?? (f.profile === 'open' ? 0 : 1),
      splitOffset: split ? width / 4 + f.split : 0,
      splitLift: split ? f.lift : 0,
      speedClass: 4, chunkId: 'straight_sprint', chunkIndex: 0, padType: 'none', padX: 0,
      curveLat: f.curveLat, curveVert: f.curveVert,
    });
  });
  const track = {
    recipe: null, grammarVersion: 1, attempt: 0, length: fb.L, baseWidth, rollWinding: opts.rollWinding ?? 0,
    frames, chunks: [{ index: 0, chunkId: 'straight_sprint', tStart: 0, tEnd: 1, isReturn: false, hazardFree: false, role: 'outbound' }],
    pads: [], gaps: [], grid: [], obstacles: [], anchors: [],
    geometryHash: 0, attrHash: 0, exactHash: 0,
    stats: { ds: fb.L / FRAME_COUNT, kMax: fb.kMax, pitchMax: fb.pitchMax, holonomy: fb.holonomy, maxDrift: fb.maxDrift, wrapGap: fb.wrapGap, maxStep: fb.maxStep },
  };
  return attachQueries(track);
}

const FX = [-0.5, -0.4, -0.25, -0.1, 0.1, 0.25, 0.4, 0.5];
/**
 * Surface continuity (03 section 3.13; the `frames` check of 07 section 7.4): at every frame i, the distance between
 * trackToWorld(t_i - 1e-9, x, 0) and trackToWorld(t_i, x, 0), each x taken on its own side of the frame as
 * sign(f) * (extra + |f| * width). Returns { worst, at, switches }.
 */
export function surfaceSteps(track) {
  const N = FRAME_COUNT;
  const fa = createTrackFrame(), fb = createTrackFrame();
  const pa = new Vector3(), pb = new Vector3();
  let worst = 0, at = -1, switches = 0;
  for (let i = 0; i < N; i++) {
    const A = track.frames[(i + N - 1) % N], B = track.frames[i];
    if (A.profileType !== B.profileType) switches++;
    const tB = B.t, tA = (i === 0 ? 1 : tB) - 1e-9;
    track.getFrameAt(tA, fa); track.getFrameAt(tB, fb);
    const ea = fa.profileType === 'split' ? fa.splitOffset - fa.width / 4 : 0;
    const eb = fb.profileType === 'split' ? fb.splitOffset - fb.width / 4 : 0;
    const wa = fa.width, wb = fb.width;
    for (const f of FX) {
      const xa = Math.sign(f) * (ea + Math.abs(f) * wa), xb = Math.sign(f) * (eb + Math.abs(f) * wb);
      track.trackToWorld(tA, xa, 0, pa); track.trackToWorld(tB, xb, 0, pb);
      const d = pa.distanceTo(pb);
      if (d > worst) { worst = d; at = i; }
    }
  }
  return { worst, at, switches };
}
