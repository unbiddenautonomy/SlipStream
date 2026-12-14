// The obstacle poses (Stage 2 prompt 6.6 and 8.2): the loop of reference run-obstacles.mjs on three tour tracks,
// the obstacle counts and deck markings of the table, and the crusher's lift.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, CATALOG_MASTER_SEED } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { prepFrames, buildRings } from '../../src/render/roadProfile.js';
import { obstacleParts, STRIDE, MAX_PARTS, POSE, GEO } from '../../src/render/obstaclePose.js';
import { createArtAccumulator, measureObstacles, POSES_PER_OBSTACLE } from '../lib/artMeasure.mjs';

const TOUR = {
  'cyber_grid-pro-04': { kinds: { pylon: 1, barrier_low: 5, laser_sweep: 1 }, items: 1, tris: 48 },
  'arctic_overdrive-hyper-01': { kinds: { barrier_low: 9, pylon: 10, pulse_ring: 5, laser_sweep: 3, crusher: 1 }, items: 10, tris: 324 },
  'cyber_grid-pro-03': { kinds: { pylon: 6, barrier_low: 2 }, items: 0, tris: 0 },
};
const cat = buildCatalog(CATALOG_MASTER_SEED, {});
const built = {};
const trackOf = (id) => (built[id] ??= buildTrack(cat.find((c) => c.id === id)));

for (const [id, want] of Object.entries(TOUR)) {
  test(`obstaclePose: ${id}`, () => {
    const tr = trackOf(id), acc = createArtAccumulator();
    const kinds = {};
    for (const d of tr.obstacles) kinds[d.kind] = (kinds[d.kind] || 0) + 1;
    assert.deepEqual(kinds, want.kinds, 'obstacle counts by kind');
    const paint = measureObstacles(id, tr, acc, buildRings(tr, prepFrames(tr)));
    assert.equal(acc.samples, tr.obstacles.length * POSES_PER_OBSTACLE);
    assert.equal(acc.hitMismatch, 0, 'HIT parts equal blockedIntervals');
    assert.equal(acc.intrusion, 0, `no part intrudes: ${JSON.stringify(acc.bad)}`);
    assert.equal(acc.overCount, 0, 'no count above PARTS_PER_KIND');
    assert.ok(acc.maxParts <= MAX_PARTS);
    assert.equal(acc.paintBad, 0, 'obstacle paint items are inside the lap and finite');
    assert.deepEqual(paint, { items: want.items, tris: want.tris }, 'obstacle paint items / triangles');
  });
}

test('obstaclePose: the crusher block lands, lifts to 6.5 m and falls', () => {
  const d = trackOf('arctic_overdrive-hyper-01').obstacles.find((o) => o.kind === 'crusher');
  assert.ok(d, 'the tour track has a crusher');
  const out = new Float32Array(MAX_PARTS * STRIDE), W = 24;
  const underside = (p) => {
    const time = (p - d.phaseOffset) / d.frequency + 10 / d.frequency;     // fract(frequency * time + phaseOffset) = p
    obstacleParts(d, W, time, out);
    const o = 3 * STRIDE;
    assert.equal(out[o], GEO.BOX);
    return out[o + 3] - out[o + 5] / 2;
  };
  assert.ok(Math.abs(underside(0.2)) < 1e-4, 'on the deck while it blocks');
  assert.ok(Math.abs(underside(0.7) - POSE.crusherLift) < 1e-4, 'at 6.5 m when up');
  let prev = Infinity;
  for (let k = 0; k <= 30; k++) {
    const p = 0.85 + 0.15 * (k / 30) - (k === 30 ? 1e-6 : 0), y = underside(p);
    assert.ok(y <= prev + 1e-6, `falls monotonically (p ${p.toFixed(4)}: ${y} after ${prev})`);
    prev = y;
  }
  assert.ok(prev < 0.01, 'down at the end of the cycle');
});
