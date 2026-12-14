// The static deck paint of a track (Stage 2 prompt 6.4 and 8.2): items in the order of 6.4 and their triangle counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, CATALOG_MASTER_SEED } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { prepFrames, buildRings, buildGapCaps, buildPaint } from '../../src/render/roadProfile.js';
import { staticPaintItems } from '../../src/render/roadBuilder.js';

const TOUR = {
  'cyber_grid-pro-04': { pads: 10, bands: 0, items: 21, tris: 1428, byKind: [4, 4, 2, 2, 1, 0, 8] },
  'arctic_overdrive-hyper-01': { pads: 9, bands: 1, items: 19, tris: 1284, byKind: [3, 5, 1, 0, 1, 1, 8] },
  'cyber_grid-pro-03': { pads: 9, bands: 1, items: 19, tris: 1076, byKind: [4, 4, 1, 0, 1, 1, 8] },
};
const cat = buildCatalog(CATALOG_MASTER_SEED, {});

for (const [id, want] of Object.entries(TOUR)) {
  test(`roadPaint: ${id}`, () => {
    const tr = buildTrack(cat.find((c) => c.id === id)), rings = buildRings(tr, prepFrames(tr)), caps = buildGapCaps(rings);
    const items = staticPaintItems(tr, rings, caps), L = tr.length;
    assert.equal(tr.pads.length, want.pads);
    assert.equal(items.length, want.items);
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((k) => items.filter((i) => i.kind === k).length), want.byKind);
    assert.equal(items.filter((i) => i.kind === 5).length, want.bands, 'railless edge bands');
    // the order of 6.4: the pad runs in track.pads order, then gap lips, the start line, railless bands, grid boxes
    tr.pads.forEach((p, k) => assert.equal(items[k].kind, p.type === 'boost' ? 0 : p.type === 'weapon' ? 1 : 2, `pad ${k}`));
    const rest = items.slice(tr.pads.length).map((i) => i.kind);
    assert.deepEqual(rest, [...rest].sort((a, b) => a - b), 'lips, start line, bands, grid boxes in order');
    assert.ok(rest.every((k) => k >= 3));
    for (const it of items) {
      assert.ok(it.s0 >= 0 && it.s0 < L, `s0 ${it.s0} in [0, ${L})`);
      assert.ok(it.s1 > it.s0, 's1 > s0');
      assert.ok(it.halfWidth > 0, 'halfWidth > 0');
      assert.equal(it.edge === true, it.kind === 5, 'only the railless bands are edge items');
    }
    const paint = buildPaint(rings, items);
    assert.equal(paint.index.length / 3, want.tris, 'static paint triangles');
    const nv = paint.position.length / 3;
    assert.ok(paint.index.every((i) => i < nv));
    for (const a of [paint.position, paint.local, paint.size, paint.kind, paint.anim]) assert.ok(a.every(Number.isFinite));
  });
}
