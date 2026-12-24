// scripts/tests/debris.test.mjs — the pieces of a broken barricade (render/debris.js): cut from the model or plain boxes,
// one burst per barricade that goes down, a fixed pool, on the road and gone after a few seconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4, Vector3 } from 'three';
import { RACE_EVENTS as EV, createRaceEvent, createTrackFrame } from '../../src/contracts.js';
import { createDebris, pieceGeometry, DEBRIS } from '../../src/render/debris.js';
import { rigBase, RIG_SITE } from '../lib/impactChecks.mjs';
import { readModels } from '../model-info.mjs';

const base = rigBase(), t = RIG_SITE.frame / base.frames.length;
const track = { ...base, obstacles: [{ id: 0, t, lane: 0, kind: 'barrier_low', widthRatio: 0.36, frequency: 0, phaseOffset: 0 }] };
const car = { x: -3.6, speed: 45, vx: 0, t };
const raceAt = (time, mask, until = 9) => ({ time, obstacles: track.obstacles, panelsDown: Uint8Array.of(mask), brokenUntil: Float64Array.of(until), racers: [car] });
const PER_PANEL = 18 + 4 + 8;

test('no barricade in the race: nothing is made', () => {
  const none = createDebris({ track: { ...track, obstacles: [] } });
  assert.equal(none.group.children.length, 0);
  none.update(raceAt(1, 1), 0.016); assert.equal(none.active, 0);
  none.dispose();
});

test('a barricade that goes down flies apart once; the next one adds its own pieces', () => {
  const d = createDebris({ track });
  d.update(raceAt(1, 0, 0), 0.016);
  assert.equal(d.active, 0);
  d.onEvent(createRaceEvent(EV.OBSTACLE_BREAK, 0, 2, 0, 'barrier_low'));
  d.update(raceAt(2, 0b001), 0.016); assert.equal(d.active, PER_PANEL);
  d.update(raceAt(2.02, 0b001), 0.016); assert.equal(d.active, PER_PANEL, 'not again the next frame');
  d.update(raceAt(2.5, 0b101), 0.016); assert.equal(d.active, 2 * PER_PANEL);
  // they stay by the road, never under it, and are all gone after their life
  const m = new Matrix4(), p = new Vector3(), f = track.getFrameAt(t, createTrackFrame()), rel = new Vector3();
  let lowest = Infinity, far = 0;
  for (let k = 0; k < DEBRIS.life[1] * 60 + 30; k++) {
    d.update(raceAt(2.5 + k / 60, 0b101), 1 / 60);
    for (const mesh of d.group.children) for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m); p.setFromMatrixPosition(m); rel.subVectors(p, f.position);
      assert.ok(Number.isFinite(p.x + p.y + p.z));
      lowest = Math.min(lowest, rel.dot(f.normal)); far = Math.max(far, rel.length());
    }
  }
  assert.ok(lowest > -0.5 && far > 5 && far < 160, `${lowest} ${far}`);
  assert.equal(d.active, 0);
  assert.ok(d.group.children.every((mesh) => mesh.count === 0));
  d.dispose();
});

test('more breaks than the pool holds: the oldest pieces go, no more are drawn', () => {
  const d = createDebris({ track });
  for (let k = 0; k < 12; k++) d.smash(track.obstacles[0], 30, k % 3, car);
  d.update(null, 0.016);
  assert.equal(d.active, DEBRIS.panels * PER_PANEL);
  d.dispose();
});

test('the pieces are cut from the modelled barricade: a slat, a post and a foot, each centred', async () => {
  const shape = (await readModels()).find((m) => m.id === 'barricade_slats').shape;
  for (const [surface, box, long] of [['paint', [-1.81, 1.81, 0.33, 0.5, -0.3, -0.18], 3.6], ['concrete', [-1.76, -1.24, -0.1, 0.32, -0.64, -0.06], 0.4]]) {
    const g = pieceGeometry(shape, surface, box); assert.ok(g, surface);
    g.computeBoundingBox(); const size = g.boundingBox.getSize(new Vector3()), mid = g.boundingBox.getCenter(new Vector3());
    assert.ok(mid.length() < 1e-6 && Math.max(size.x, size.y, size.z) > long - 0.1 && g.attributes.position.count % 3 === 0, `${surface} ${size.toArray()}`);
  }
  assert.equal(pieceGeometry(shape, 'glass_nothing', [0, 1, 0, 1, 0, 1]), null);
  assert.equal(pieceGeometry(null, 'paint', [0, 1, 0, 1, 0, 1]), null);
});
