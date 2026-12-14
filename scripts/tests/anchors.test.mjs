// Landmarks (Stage 2 prompt 6.7 and 8.2): beacon reach, the landmark numbers of the tour table, part bases, hoop phases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, CATALOG_MASTER_SEED } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { planLandmarks, beaconReach, BEACONS, LGEO } from '../../src/render/anchors.js';
import { basisOk } from '../lib/artMeasure.mjs';

const TOUR = {
  'cyber_grid-pro-04': { beacons: 7, hoops: 9, gantries: 2, masts: 0, parts: 70, dropped: 0 },
  'arctic_overdrive-hyper-01': { beacons: 7, hoops: 23, gantries: 1, masts: 4, parts: 90, dropped: 0 },
  'cyber_grid-pro-03': { beacons: 7, hoops: 11, gantries: 1, masts: 4, parts: 81, dropped: 0 },
};
const cat = buildCatalog(CATALOG_MASTER_SEED, {});

test('anchors: every beacon kind stays inside the 30 m clear sphere', () => {
  assert.deepEqual(Object.keys(BEACONS).sort(), ['bridge', 'canyon', 'corkscrew', 'drop', 'fork', 'inversion', 'jump', 'spire', 'start']);
  for (const [kind, rows] of Object.entries(BEACONS)) assert.ok(beaconReach(rows) < 30, `${kind} reaches ${beaconReach(rows)}`);
});

for (const [id, want] of Object.entries(TOUR)) {
  test(`anchors: ${id}`, () => {
    const tr = buildTrack(cat.find((c) => c.id === id)), lm = planLandmarks(tr);
    const { beacons, hoops, gantries, masts, dropped } = lm;
    assert.deepEqual({ beacons, hoops, gantries, masts, parts: lm.parts.length, dropped }, want);
    for (const p of lm.parts) {
      assert.ok(basisOk(p), `part of anchor ${p.anchor}: unit, perpendicular, right-handed`);
      const { X, Y, Z } = p, c = [X[1] * Y[2] - X[2] * Y[1], X[2] * Y[0] - X[0] * Y[2], X[0] * Y[1] - X[1] * Y[0]];
      assert.ok(c[0] * Z[0] + c[1] * Z[1] + c[2] * Z[2] > 0.999, 'dot(cross(X, Y), Z) > 0.999');
    }
    // the hoops of one chunk: phases rise from 0 toward 1, so the light runs ahead of the cars
    const byAnchor = new Map();
    for (const p of lm.parts) if (p.geo === LGEO.HOOP) { if (!byAnchor.has(p.anchor)) byAnchor.set(p.anchor, []); byAnchor.get(p.anchor).push(p.phase); }
    for (const [a, ph] of byAnchor) {
      for (let k = 1; k < ph.length; k++) assert.ok(ph[k] > ph[k - 1], `anchor ${a}: hoop phases rise`);
      assert.ok(ph[0] >= 0 && ph[ph.length - 1] < 1, `anchor ${a}: phases in [0, 1)`);
    }
    // every beacon stands upright in the world: its level ring's Y axis is world up
    for (const p of lm.parts) if (p.geo === LGEO.RING) assert.ok(Math.abs(p.Y[1] - 1) < 1e-12, 'a beacon ring is level');
  });
}
