import test from 'node:test';
import assert from 'node:assert/strict';
import { CatmullRomCurve3, Vector3 } from 'three';
import { curvePoint, curveTangent, buildFrames } from '../../src/engine/spline.js';
import { createTrackFrame, FRAME_COUNT } from '../../src/contracts.js';
import { circle, twisted, tilted, toTrackDef, surfaceSteps } from '../lib/synthTracks.mjs';

const N = FRAME_COUNT;
const DEGR = Math.PI / 180;
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b} (eps ${eps})`);
const nearV = (v, x, y, z, eps, msg) => { near(v.x, x, eps, msg); near(v.y, y, eps, msg); near(v.z, z, eps, msg); };
const smoothstep = (u) => u * u * (3 - 2 * u);

test('curvePoint and curveTangent match CatmullRomCurve3 (centripetal, closed)', () => {
  const P = twisted(126).map((c) => c.pos);
  const ref = new CatmullRomCurve3(P, true, 'centripetal');
  const a = new Vector3(), b = new Vector3(), ta = new Vector3(), tb = new Vector3();
  let wp = 0, wt = 0;
  for (let k = 0; k <= 5000; k++) {
    const u = k / 5000;
    curvePoint(P, u, a); ref.getPoint(u, b); wp = Math.max(wp, a.distanceTo(b));
    curveTangent(P, u, ta); ref.getTangent(u, tb); wt = Math.max(wt, ta.distanceTo(tb));
  }
  assert.ok(wp <= 1e-9, `positions ${wp}`);
  assert.ok(wt <= 1e-9, `tangents ${wt}`);
});

test('circle(300, 94): length, curvature, flat normals, start frame', () => {
  const fb = buildFrames(circle(300, 94), 0);
  assert.ok(Math.abs(fb.L - 2 * Math.PI * 300) / (2 * Math.PI * 300) <= 1e-4, `L ${fb.L}`);
  const Y = new Vector3(0, 1, 0), tmp = new Vector3();
  for (const f of fb.frames) {
    assert.ok(Math.abs(f.curveLat - 1 / 300) <= 0.02 / 300, `curveLat ${f.curveLat}`);
    assert.equal(f.curveVert, 0);
    assert.ok(f.N.distanceTo(Y) <= 1e-12, 'normal up');
    assert.ok(tmp.crossVectors(f.T, f.N).distanceTo(f.B) <= 1e-12, 'B = T x N');
  }
  const f0 = fb.frames[0];
  nearV(f0.pos, 0, 0, 0, 1e-9, 'origin');
  nearV(f0.T, 0, 0, -1, 1e-3, 'T0');
  nearV(f0.B, 1, 0, 0, 1e-3, 'B0');
});

test('twisted(126): holonomy, wrap gap, level-locked normals', () => {
  const fb = buildFrames(twisted(126), 0);
  const h = Math.abs(fb.holonomy) / DEGR;
  assert.ok(h >= 1 && h <= 4, `holonomy ${h} deg`);
  assert.ok(fb.wrapGap / DEGR < 0.1, `wrapGap ${fb.wrapGap / DEGR}`);
  const Y = new Vector3(0, 1, 0), lvl = new Vector3();
  for (const f of fb.frames) {
    lvl.copy(Y).addScaledVector(f.T, -Y.dot(f.T)).normalize();
    assert.ok(f.N.distanceTo(lvl) <= 1e-9, `level normal ${f.N.distanceTo(lvl)}`);
  }
});

test('tilted(80, 126): fill across runs steeper than 70 degrees', () => {
  const fb = buildFrames(tilted(80, 126), 0);
  for (const f of fb.frames) for (const v of [f.pos, f.T, f.N, f.B]) assert.ok(Number.isFinite(v.x + v.y + v.z));
  near(fb.pitchMax / DEGR, 80, 0.1, 'pitchMax');
  assert.ok(fb.maxStep / DEGR < 3, `maxStep ${fb.maxStep / DEGR}`);
});

test('roll loop: winding closes the loop; without it the wrap bug shows', () => {
  const M = 94;
  const cps = circle(300, M).map((c, j) => ({ ...c, roll: (2 * Math.PI * j) / M }));
  const fb = buildFrames(cps, 2 * Math.PI);
  nearV(fb.frames[200].N, 0, 0, 1, 1e-3, 'frame 200');
  nearV(fb.frames[400].N, 0, -1, 0, 1e-3, 'frame 400');
  assert.ok(fb.frames[799].N.dot(fb.frames[0].N) > 0.9999);
  assert.ok(fb.maxStep / DEGR < 1, `maxStep ${fb.maxStep / DEGR}`);
  const bad = buildFrames(cps, 0);
  assert.ok(bad.maxStep / DEGR > 30, `maxStep without winding ${bad.maxStep / DEGR}`);
});

test('discrete attributes come from the end of the span', () => {
  const cps = circle(300, 94);
  for (let j = 10; j <= 14; j++) { cps[j].profile = 'tunnel'; cps[j].width = 1.5; }
  const fb = buildFrames(cps, 0);
  const tunnel = fb.frames.map((f, i) => (f.profile === 'tunnel' ? i : -1)).filter((i) => i >= 0);
  assert.equal(tunnel[0], 77);
  assert.equal(tunnel[tunnel.length - 1], 119);
  assert.equal(tunnel.length, 119 - 77 + 1);
  const w = fb.frames[77].widthMul;
  assert.ok(w >= 1.0 && w <= 1.1, `widthMul ${w}`);
});

test('getFrameAt(frames[i].t) returns frame i (snap rule)', () => {
  const cps = circle(300, 94);
  for (let j = 10; j <= 14; j++) cps[j].profile = 'tunnel';
  for (let j = 30; j <= 34; j++) { cps[j].gap = true; cps[j].rails = false; }
  const track = toTrackDef(buildFrames(cps, 0));
  const out = createTrackFrame();
  let plainFloorWrong = 0;
  for (let i = 0; i < N; i++) {
    const a = track.frames[i];
    if (Math.floor(a.t * N) !== i) plainFloorWrong++;
    const f = track.getFrameAt(a.t, out);
    assert.equal(f.profileType, a.profileType); assert.equal(f.isGap, a.isGap); assert.equal(f.hasRails, a.hasRails);
    assert.equal(f.chunkIndex, a.chunkIndex); assert.equal(f.chunkId, a.chunkId); assert.equal(f.padType, a.padType); assert.equal(f.speedClass, a.speedClass);
    const e = Math.max(f.position.distanceTo(a.position), f.normal.distanceTo(a.normal), f.tangent.distanceTo(a.tangent), f.binormal.distanceTo(a.binormal),
      Math.abs(f.width - a.width), Math.abs(f.curveLat - a.curveLat), Math.abs(f.curveVert - a.curveVert), Math.abs(f.roll - a.roll), Math.abs(f.arcLength - a.arcLength));
    assert.ok(e <= 1e-9, `frame ${i} error ${e}`);
  }
  assert.equal(plainFloorWrong, 37);
});

test('eased morphs: loop A (tunnel, split, halfpipe, tunnel)', () => {
  const cps = circle(300, 94);
  for (let j = 10; j <= 14; j++) cps[j].profile = 'tunnel';
  for (let j = 15; j <= 19; j++) { cps[j].profile = 'split'; cps[j].split = 9; }
  for (let j = 20; j <= 24; j++) cps[j].profile = 'halfpipe';
  for (let j = 25; j <= 29; j++) cps[j].profile = 'tunnel';
  const track = toTrackDef(buildFrames(cps, 0));
  const F = track.frames;
  const firstOf = (i) => F[i].profileType !== F[i - 1].profileType;
  for (const i of [77, 120, 162, 205, 247]) assert.ok(firstOf(i), `run starts at ${i}`);
  const ds = track.length / N;
  near(ds, 2.3562, 1e-4, 'ds');
  const out = createTrackFrame();
  for (const i of [77, 162, 205]) assert.equal(track.getFrameAt(F[i].t, out).profileBlend, 0, `blend at ${i}`);
  near(F[120].splitOffset, 7.15, 0.01, 'stored splitOffset');
  near(track.getFrameAt(F[120].t, out).splitOffset, 6.25, 1e-12, 'eased splitOffset');
  for (let k = 0; k <= 20; k++) {
    const want = smoothstep(Math.min(1, Math.max(0, (k * ds) / 40)));
    near(track.getFrameAt(F[205 - k].t, out).profileBlend, want, 1e-12, `blend at ${205 - k}`);
    near(track.getFrameAt(F[205 + k].t, out).profileBlend, want, 1e-12, `blend at ${205 + k}`);
  }
  const s = surfaceSteps(track);
  assert.ok(s.worst < 0.001, `surface step ${s.worst} at ${s.at}`);
});

test('eased morphs: loop B (vertical fork) and loop C (tunnel all round)', () => {
  const b = circle(300, 94);
  for (let j = 10; j <= 19; j++) { b[j].profile = 'split'; b[j].lift = 7; }
  const tb = toTrackDef(buildFrames(b, 0));
  const first = tb.frames.findIndex((f, i) => i > 0 && f.profileType === 'split' && tb.frames[i - 1].profileType !== 'split');
  assert.equal(tb.getFrameAt(tb.frames[first].t).splitLift, 0);
  const sb = surfaceSteps(tb);
  assert.ok(sb.worst < 0.001, `surface step ${sb.worst} at ${sb.at}`);

  const c = circle(300, 94).map((p) => ({ ...p, profile: 'tunnel' }));
  const tc = toTrackDef(buildFrames(c, 0), { blend: 0.7 });
  const out = createTrackFrame();
  for (let i = 0; i < N; i++) assert.equal(tc.getFrameAt(tc.frames[i].t, out).profileBlend, tc.frames[i].profileBlend);
});

test('the surface check can fail: interpolating the stored morphs steps by metres', async () => {
  const { offset } = await import('../../src/engine/trackProfile.js');
  const loopA = () => {
    const cps = circle(300, 94);
    for (let j = 10; j <= 14; j++) cps[j].profile = 'tunnel';
    for (let j = 15; j <= 19; j++) { cps[j].profile = 'split'; cps[j].split = 9; }
    for (let j = 20; j <= 24; j++) cps[j].profile = 'halfpipe';
    for (let j = 25; j <= 29; j++) cps[j].profile = 'tunnel';
    return toTrackDef(buildFrames(cps, 0));
  };
  const track = loopA();
  const F = track.frames;
  // surface point with the STORED morphs interpolated linearly (the wrong way)
  const fr = createTrackFrame(), o = { lat: 0, up: 0 };
  const point = (t, f, out) => {
    track.getFrameAt(t, fr);
    const q = t * N, i = Math.floor(q + 1e-9) % N, j = (i + 1) % N, g = Math.min(1, Math.max(0, q - Math.floor(q + 1e-9)));
    const A = F[i], B = F[j];
    const blend = A.profileBlend + (B.profileBlend - A.profileBlend) * g;
    const so = A.splitOffset + (B.splitOffset - A.splitOffset) * g, lift = A.splitLift + (B.splitLift - A.splitLift) * g;
    const extra = A.profileType === 'split' ? so - fr.width / 4 : 0;
    const x = Math.sign(f) * (extra + Math.abs(f) * fr.width);
    offset(A.profileType, fr.width, blend, x, lift, o);
    return out.copy(fr.position).addScaledVector(fr.binormal, o.lat).addScaledVector(fr.normal, o.up);
  };
  const a = new Vector3(), b = new Vector3();
  let worst = 0;
  for (let i = 1; i < N; i++) for (const f of [-0.5, -0.25, 0.25, 0.5]) worst = Math.max(worst, point(F[i].t - 1e-9, f, a).distanceTo(point(F[i].t, f, b)));
  assert.ok(worst > 1, `stored-morph step ${worst}`);
  assert.ok(surfaceSteps(track).worst < 0.001);
});
