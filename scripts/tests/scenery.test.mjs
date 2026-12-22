// Macro scenery (Stage 2 prompt 6.9 and 8.2): prop counts of the tour table, the rank rule, determinism, clearance, radii.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, CATALOG_MASTER_SEED } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { planScenery, PROP_SHAPES, propBound, propClearance } from '../../src/render/scenery.js';
import { MODEL_INFO } from '../../src/render/modelKit.js';

const TOUR = { 'cyber_grid-pro-04': [66, 130, 197], 'arctic_overdrive-hyper-01': [54, 103, 157], 'cyber_grid-pro-03': [70, 122, 189] };
const cat = buildCatalog(CATALOG_MASTER_SEED, {});
const key = (p) => `${p.prop},${p.x},${p.y},${p.z},${p.scale},${p.yaw},${p.tiltX},${p.tiltZ}`;

for (const [id, want] of Object.entries(TOUR)) {
  test(`scenery: ${id}`, () => {
    const rec = cat.find((c) => c.id === id), tr = buildTrack(rec), kit = THEME_DEFS[rec.themeId].scenery;
    const plans = [0.35, 0.7, 1.0].map((d) => planScenery(tr, kit, d));
    assert.deepEqual(plans.map((p) => p.length), want, 'props at density 0.35 / 0.7 / 1.0');
    for (const [k, d] of [[0, 0.35], [1, 0.7]]) {
      assert.equal(plans[k].map(key).join('|'), plans[2].filter((p) => p.rank < d).map(key).join('|'), `density ${d} = density 1 filtered by rank`);
    }
    assert.equal(JSON.stringify(planScenery(tr, kit, 1)), JSON.stringify(plans[2]), 'two calls give identical output');
    let worst = Infinity;
    for (const p of plans[2]) {
      const def = kit.props.find((q) => q.id === p.prop);
      for (const f of tr.frames) worst = Math.min(worst, propClearance(def, p, f));
    }
    assert.ok(worst >= 40, `every prop keeps 40 m + W/2 from all 800 frames (closest ${worst.toFixed(1)} m)`);
  });
}

test('scenery: every kit radius covers its unit shape by at most 2 cm', () => {
  let n = 0;
  for (const def of Object.values(THEME_DEFS)) for (const p of def.scenery.props) {
    if (MODEL_INFO[p.id]) continue;                     // a modelled piece is placed at its own size (models.test.mjs)
    const shape = PROP_SHAPES[p.id](), b = propBound(shape);
    assert.ok(p.radius >= b - 1e-6 && p.radius <= b + 0.02, `${p.id}: radius ${p.radius}, shape ${b.toFixed(4)}`);
    for (const g of [shape.body, shape.accent]) if (g) g.dispose();
    n++;
  }
  assert.ok(n >= 3, 'the built-in shapes still in a kit (the ruins, the mast, the monolith)');
  assert.deepEqual(Object.keys(PROP_SHAPES).sort(), ['antenna', 'arch', 'column', 'crystal', 'iceberg', 'mast', 'mesa', 'monolith', 'orb', 'slab', 'spire', 'tower']);
});
