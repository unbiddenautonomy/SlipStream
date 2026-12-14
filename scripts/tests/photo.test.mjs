// Photo Mode's numbers (src/render/photoRig.js): the first pose, the orbit in the vehicle's frame, every limit, the file name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PHOTO, createPhotoState, photoSet, photoStep, photoPose, photoFileName } from '../../src/render/photoRig.js';

const near = (a, b, eps = 1e-9) => a.every((v, k) => Math.abs(v - b[k]) <= eps);
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

test('photo: the limits of the spec', () => {
  assert.deepEqual([PHOTO.FOV, PHOTO.ROLL, PHOTO.BLOOM], [[25, 110], [-180, 180], [0, 1.5]]);
  assert.ok(PHOTO.DISTANCE[0] > 0 && PHOTO.PITCH[1] < Math.PI / 2 && PHOTO.FILE_EXT === 'png');
});

test('photo: opening does not move the picture, on a flat road, a banked wall and under a loop', () => {
  for (const [up, forward] of [[[0, 1, 0], [0, 0, 1]], [[0.8, 0.6, 0], [0, 0, 1]], [[0, -1, 0], [1, 0, 0]], [[0.3, 0.9, 0.1], [0.2, 0.1, 1]]]) {
    const target = [10, 5, -3], n = len(up), u = up.map((v) => v / n);
    const position = [target[0] + 3 * u[0] - 6.5 * forward[0] + 1, target[1] + 3 * u[1] - 6.5 * forward[1], target[2] + 3 * u[2] - 6.5 * forward[2] + 0.5];
    const s = createPhotoState({ target, up, forward, position, fov: 72, bloom: 0.65 }), p = photoPose(s);
    assert.ok(near(p.position, position, 1e-9), `camera ${p.position} for ${position}`);
    assert.ok(near(p.lookAt, target) && Math.abs(len(s.up) - 1) < 1e-12 && Math.abs(dot(s.up, s.forward)) < 1e-12 && Math.abs(len(s.right) - 1) < 1e-12);
    assert.deepEqual([s.roll, s.fov, s.bloom, s.hideHud], [0, 72, 0.65, true]);
    // a full turn of the orbit keeps the distance and stays on the road's side of the vehicle
    for (let k = 0; k < 40; k++) { photoStep(s, { orbitX: 1 }, 0.1); const q = photoPose(s); assert.ok(Math.abs(len(sub(q.position, q.lookAt)) - s.distance) < 1e-9 && dot(sub(q.position, q.lookAt), s.up) > 0); }
  }
  const d = createPhotoState({ target: [0, 0, 0], up: [0, 0, 0], forward: [0, 0, 0], position: [0, 0, 0], fov: NaN, bloom: NaN });
  assert.ok(photoPose(d).position.every(Number.isFinite) && d.fov === 60 && d.bloom === 0.65 && d.distance === 8);
});

test('photo: every control stops at its limit, and bad input changes nothing', () => {
  const s = createPhotoState({ target: [0, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], position: [0, 3, -8], fov: 60, bloom: 0.65 });
  for (let k = 0; k < 400; k++) photoStep(s, { orbitY: 1, dolly: 1, roll: 1, fov: 1 }, 0.1);
  assert.deepEqual([s.pitch, s.distance, s.roll, s.fov], [PHOTO.PITCH[1], PHOTO.DISTANCE[1], 180, 110]);
  for (let k = 0; k < 400; k++) photoStep(s, { orbitY: -1, dolly: -1, roll: -1, fov: -1 }, 0.1);
  assert.deepEqual([s.pitch, s.distance, s.roll, s.fov], [PHOTO.PITCH[0], PHOTO.DISTANCE[0], -180, 25]);
  photoStep(s, { wheel: 100000 }, 0); assert.equal(s.distance, PHOTO.DISTANCE[1]);
  photoStep(s, { dragX: 1e6, dragY: 1e6 }, 0); assert.ok(Math.abs(s.yaw) <= Math.PI && s.pitch === PHOTO.PITCH[1]);
  for (let k = 0; k < 500; k++) photoStep(s, { panX: 40, panY: -25 }, 0.016);
  assert.ok(Math.abs(len(s.pan) - PHOTO.PAN_MAX) < 1e-9);
  assert.deepEqual([photoSet(s, 'roll', 999).roll, photoSet(s, 'roll', -999).roll, photoSet(s, 'fov', 5).fov, photoSet(s, 'fov', 500).fov, photoSet(s, 'bloom', 9).bloom, photoSet(s, 'bloom', -1).bloom], [180, -180, 25, 110, 1.5, 0]);
  const before = JSON.stringify(s);
  photoStep(s, { orbitX: NaN, dolly: Infinity, roll: 'x', wheel: undefined }, NaN); photoStep(s, null, 0.016); photoSet(s, 'fov', NaN); photoSet(s, 'nothing', 3);
  assert.equal(JSON.stringify(s), before);
  const p = photoPose(photoSet(s, 'roll', 90));
  assert.ok(Math.abs(p.roll - Math.PI / 2) < 1e-12 && Math.abs(dot(p.side, p.rise)) < 1e-9 && Math.abs(dot(p.side, sub(p.position, p.lookAt))) < 1e-6);
});

test('photo: the file name is safe and carries the track and the time', () => {
  assert.equal(photoFileName('cyber_grid-novice-01', [2026, 12, 14, 9, 5, 7]), 'slipstream-cyber_grid-novice-01-20261214-090507.png');
  assert.equal(photoFileName('../Daily 2026/12 <x>', [2026, 1, 2, 3, 4, 5]), 'slipstream-daily-2026-12-x-20260102-030405.png');
  assert.equal(photoFileName('', [1, 1, 1, 0, 0, 0]), 'slipstream-track-00010101-000000.png');
});
