import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { tilt, offset, inverse, surfaceBasis } from '../../src/engine/trackProfile.js';
import { buildFrames } from '../../src/engine/spline.js';
import { createTrackFrame } from '../../src/contracts.js';
import { mulberry32 } from '../../src/engine/prng.js';
import { circle, twisted, toTrackDef } from '../lib/synthTracks.mjs';

test('offset() is the integral of tilt()', () => {
  let worst = 0;
  const o1 = { lat: 0, up: 0 }, o2 = { lat: 0, up: 0 };
  for (const p of ['tunnel', 'halfpipe']) for (const b of [0.2, 0.6, 1]) for (const W of [23, 28.75, 37.5]) for (let k = -449; k <= 449; k++) {
    const x = (k / 1000) * W, h = 1e-5;
    offset(p, W, b, x - h, 0, o1); offset(p, W, b, x + h, 0, o2);
    const th = tilt(p, W, b, x);
    worst = Math.max(worst, Math.abs((o2.lat - o1.lat) / (2 * h) - Math.cos(th)), Math.abs((o2.up - o1.up) / (2 * h) - Math.sin(th)));
  }
  assert.ok(worst <= 1e-5, `worst derivative error ${worst}`);
});

test('inverse() undoes offset() plus height on the surface normal', () => {
  const o = { lat: 0, up: 0 }, r = { x: 0, y: 0 };
  for (const p of ['open', 'split', 'tunnel', 'halfpipe']) for (const x of [-11, -4, 0, 3, 10.5]) for (const y of [0, 1.5, 3]) {
    const W = 25, b = 0.8, lift = p === 'split' ? 7 : 0;
    offset(p, W, b, x, lift, o);
    const th = tilt(p, W, b, x);
    const lat = o.lat - Math.sin(th) * y, up = o.up + Math.cos(th) * y;
    inverse(p, W, b, lat, up, lift, r);
    assert.ok(Math.abs(r.x - x) < 1e-9 && Math.abs(r.y - y) < 1e-9, `${p} x ${x} y ${y} -> ${r.x}, ${r.y}`);
  }
});

test('surfaceBasis gives the local axes', () => {
  const f = createTrackFrame({ profileType: 'halfpipe', width: 25, profileBlend: 1 });
  const eX = new Vector3(), nL = new Vector3();
  const th = surfaceBasis(f, 12.5, eX, nL);
  assert.ok(Math.abs(th - Math.PI / 2) < 1e-12);
  assert.ok(eX.distanceTo(new Vector3(0, 1, 0)) < 1e-12);
  assert.ok(nL.distanceTo(new Vector3(-1, 0, 0)) < 1e-12);
  assert.equal(surfaceBasis(createTrackFrame(), 3, eX, nL), 0);
});

function loopWith(profile, init = {}) {
  const cps = circle(300, 94);
  for (let j = 10; j <= 40; j++) Object.assign(cps[j], { profile, ...init });
  return toTrackDef(buildFrames(cps, 0));
}

test('round trip worldToTrack(trackToWorld(t, x, y)) with and without a hint', () => {
  const tracks = {
    open: toTrackDef(buildFrames(twisted(126), 0)),
    tunnel: loopWith('tunnel'),
    halfpipe: loopWith('halfpipe'),
    split: loopWith('split', { split: 9 }),
    splitLift: loopWith('split', { lift: 7 }),
  };
  const rng = mulberry32(777);
  const f = createTrackFrame(), P = new Vector3(), r = { t: 0, x: 0, y: 0 };
  for (const [name, tr] of Object.entries(tracks)) {
    const seen = new Set();
    let worst = 0;
    for (let k = 0; k < 2000; k++) {
      const t = rng(); tr.getFrameAt(t, f);
      const x = (rng() * 2 - 1) * 0.45 * f.width, y = rng() * 3;
      seen.add(f.profileType);
      tr.trackToWorld(t, x, y, P);
      for (const hint of [t, undefined]) {
        tr.worldToTrack(P, hint, r);
        let e = Math.abs(r.t - t); e = Math.min(e, 1 - e) * tr.length;
        worst = Math.max(worst, e, Math.abs(r.x - x), Math.abs(r.y - y));
      }
    }
    assert.ok(worst <= 0.05, `${name}: worst ${worst}`);
    if (name !== 'open') assert.ok(seen.has(name === 'splitLift' ? 'split' : name), `${name} sampled`);
  }
});
