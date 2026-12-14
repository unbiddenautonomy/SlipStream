// The road mesh mathematics (Stage 2 prompt 6.3 and 8.2). Exact numbers of the three tour tracks as the generator makes
// them, built with no curated overrides so that curation never changes them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { buildCatalog, CATALOG_MASTER_SEED } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { mulberry32 } from '../../src/engine/prng.js';
import * as RP from '../../src/render/roadProfile.js';

const TOUR = {
  'cyber_grid-pro-04': { length: 5685.0, rings: 2138, deck: 51000, trim: 46750, forkCaps: 0, lips: 2, capTris: 44, canopy: 14560, runs: 1, median: 0, vo: [-0.12, 0.1238] },
  'arctic_overdrive-hyper-01': { length: 7325.1, rings: 1968, deck: 47208, trim: 43698, forkCaps: 4, lips: 0, capTris: 0, canopy: 0, runs: 0, median: 2496, vo: [-0.12, 0.0] },
  'cyber_grid-pro-03': { length: 5220.3, rings: 1901, deck: 45600, trim: 41800, forkCaps: 0, lips: 0, capTris: 0, canopy: 15328, runs: 1, median: 0, vo: [-0.12, 0.1238] },
};
const N = RP.FRAME_COUNT, S = RP.RING_SLOTS, DV = 2 * RP.DECK_SLOTS;

const cat = buildCatalog(CATALOG_MASTER_SEED, {});
const built = new Map();
function tour(id) {
  if (!built.has(id)) {
    const tr = buildTrack(cat.find((c) => c.id === id));
    const prep = RP.prepFrames(tr), rings = RP.buildRings(tr, prep);
    built.set(id, {
      tr, prep, rings, buf: RP.buildRoadBuffers(rings), caps: RP.buildGapCaps(rings), canopy: RP.buildCanopy(rings), median: RP.buildMedian(rings),
    });
  }
  return built.get(id);
}

test('roadProfile: slot order and constants', () => {
  assert.equal(RP.slotIndex(-1, 0), 11);
  assert.equal(RP.slotIndex(1, 0), 12);
  assert.equal(RP.slotIndex(-1, 11), 0);
  assert.equal(RP.slotIndex(1, 11), 23);
  assert.equal(RP.FRAME_COUNT, 800);
  assert.equal(RP.RING_SLOTS, 2 * RP.HALF_SLOTS);
  assert.equal(RP.DECK_FRACS.length, RP.DECK_SLOTS);
  assert.ok(Object.isFrozen(RP.DIM));
});

for (const [id, want] of Object.entries(TOUR)) {
  test(`roadProfile: ${id} mesh counts`, () => {
    const { tr, rings, buf, caps, canopy, median } = tour(id);
    assert.equal(tr.length.toFixed(1), want.length.toFixed(1));
    assert.equal(rings.count, want.rings, 'rings');
    assert.equal(buf.deck.index.length / 3, want.deck, 'deck triangles');
    assert.equal(buf.trim.index.length / 3, want.trim, 'trim triangles');
    assert.equal(buf.trim.forkCaps, want.forkCaps, 'fork cap triangles');
    assert.equal(caps.lips.length, want.lips, 'gap lips');
    assert.equal(caps.index.length / 3, want.capTris, 'gap cap triangles');
    assert.equal(canopy.index.length / 3, want.canopy, 'canopy triangles');
    assert.equal(canopy.runs.length, want.runs, 'canopy runs');
    assert.equal(median.index.length / 3, want.median, 'median triangles');
  });

  test(`roadProfile: ${id} buffers are finite, indexed in range, with unit normals`, () => {
    const { rings, buf, caps, canopy, median } = tour(id);
    const arrays = { ringsPos: rings.pos, ringsPlane: rings.plane, basis: rings.basis, deckPos: buf.deck.position, deckNor: buf.deck.normal, deckUv: buf.deck.uv,
      trimPos: buf.trim.position, trimNor: buf.trim.normal, trimUv: buf.trim.uv, capPos: caps.position, capNor: caps.normal,
      canopyPos: canopy.position, canopyAcs: canopy.arcCloseS, medianPos: median.position, medianNor: median.normal, medianUv: median.uv };
    for (const [name, a] of Object.entries(arrays)) assert.ok(a.every(Number.isFinite), `${name} holds a non-finite number`);
    for (const [name, g] of Object.entries({ deck: buf.deck, trim: buf.trim, caps, canopy, median })) {
      const nv = g.position.length / 3;
      let bad = 0; for (const i of g.index) if (i >= nv) bad++;
      assert.equal(bad, 0, `${name}: indices out of range`);
    }
    for (const [name, g] of Object.entries({ deck: buf.deck, trim: buf.trim, median, caps })) {
      const Nn = g.normal; let bad = 0;
      for (let i = 0; i < Nn.length; i += 3) if (!(Math.abs(Math.hypot(Nn[i], Nn[i + 1], Nn[i + 2]) - 1) < 1e-3)) bad++;
      assert.equal(bad, 0, `${name}: normals off unit length`);
    }
  });

  test(`roadProfile: ${id} closing ring and deck conformance`, () => {
    const { tr, rings } = tour(id), C = rings.count;
    let same = 0; for (let i = 0; i < S * 3; i++) same = Math.max(same, Math.abs(rings.pos[i] - rings.pos[(C - 1) * S * 3 + i]));
    assert.equal(same, 0, 'the last ring repeats ring 0');
    assert.equal(rings.arc[0], 0);
    assert.ok(Math.abs(rings.arc[C - 1] - tr.length) < 1e-3, 'last arc is the lap length');
    // run-road.mjs part 1: every deck slot of every ring is the physics surface point, lowered by the crown
    const w = new Vector3();
    let worst = 0;
    for (let r = 0; r < C - 1; r++) {
      const t = rings.t[r];
      for (let k = 0; k < DV; k++) {
        let x = rings.deckX[r * DV + k];
        const side = k < RP.DECK_SLOTS ? -1 : 1;
        if (x === 0) x = side * 1e-9;
        const slot = k < RP.DECK_SLOTS ? RP.HALF_SLOTS - RP.DECK_SLOTS + k : RP.HALF_SLOTS + (k - RP.DECK_SLOTS);
        tr.trackToWorld(t, x, -RP.crownDrop(rings, r, x - side * (rings.type[r] === 3 ? Math.abs(rings.deckX[r * DV + RP.DECK_SLOTS]) : 0)), w);
        const o = (r * S + slot) * 3;
        worst = Math.max(worst, Math.hypot(w.x - rings.pos[o], w.y - rings.pos[o + 1], w.z - rings.pos[o + 2]));
      }
    }
    assert.ok(worst <= 0.001, `deck conformance ${worst} m`);
  });

  test(`roadProfile: ${id} visualOffset and contactOffset`, () => {
    const { tr, prep, rings } = tour(id), C = rings.count;
    // run-tour.mjs sampling: every ring but the closing one, both sides, centre, edge and the middle of each facet; split rings apart
    const fr = [0]; for (let k = 0; k < RP.DECK_SLOTS - 1; k++) fr.push((RP.DECK_FRACS[k] + RP.DECK_FRACS[k + 1]) / 2); fr.push(0.5);
    let lo = Infinity, hi = -Infinity, splitMax = 0, contactBelow = 0;
    for (let r = 0; r < C - 1; r++) {
      const t = rings.t[r], W = rings.width[r];
      for (const a of fr) for (const s of [-1, 1]) {
        const x = s * a * W, v = RP.visualOffset(tr, prep, t, x);
        if (rings.type[r] === 3) splitMax = Math.max(splitMax, Math.abs(v)); else { lo = Math.min(lo, v); hi = Math.max(hi, v); }
        if (RP.contactOffset(tr, prep, t, x, 0.9) < v) contactBelow++;
      }
    }
    assert.ok(Math.abs(lo - want.vo[0]) < 1e-3 && Math.abs(hi - want.vo[1]) < 1e-3, `visualOffset range ${lo} … ${hi}`);
    assert.equal(splitMax, 0, 'visualOffset on split rings');
    assert.equal(contactBelow, 0);
    // a frame whose crown weight is 1 (and its successor's): 0 on the centre line, -0.12 at both edges
    let crowned = 0, splits = 0;
    for (let i = 0; i < N; i++) {
      const F = tr.frames[i], t = i / N;
      if (F.profileType === 'open' && prep.crownW[i] === 1 && prep.crownW[(i + 1) % N] === 1) {
        crowned++;
        assert.ok(Math.abs(RP.visualOffset(tr, prep, t, 0)) < 1e-12, `centre of frame ${i}`);
        for (const s of [-1, 1]) assert.ok(Math.abs(RP.visualOffset(tr, prep, t, s * F.width / 2) + RP.DIM.crown) < 1e-9, `edge of frame ${i}`);
      }
      if (F.profileType === 'split') {
        splits++;
        for (const x of [-F.width / 2, -1, 0, 1, F.width / 2]) assert.equal(RP.visualOffset(tr, prep, t, x), 0, `split frame ${i} x ${x}`);
      }
    }
    assert.ok(crowned > 100, 'fully crowned frames exist');
    if (want.median > 0) assert.ok(splits > 0, 'the fork track has split frames');
    // contactOffset is never below visualOffset at 500 seeded random points
    const rng = mulberry32(0x5eed + rings.count);
    for (let q = 0; q < 500; q++) {
      const t = rng(), f = tr.getFrameAt(t), x = (rng() - 0.5) * f.width;
      assert.ok(RP.contactOffset(tr, prep, t, x) >= RP.visualOffset(tr, prep, t, x), `contactOffset below visualOffset at t ${t} x ${x}`);
    }
  });
}

test('roadProfile: triangulate keeps the area of a concave outline', () => {
  const poly = [0, 0, 4, 0, 4, 3, 2, 1, 0, 3];
  const tris = RP.triangulate(poly);
  assert.equal(tris.length, 9);
  let area = 0;
  for (let q = 0; q < tris.length; q += 3) {
    const [a, b, c] = [tris[q], tris[q + 1], tris[q + 2]];
    area += ((poly[b * 2] - poly[a * 2]) * (poly[c * 2 + 1] - poly[a * 2 + 1]) - (poly[b * 2 + 1] - poly[a * 2 + 1]) * (poly[c * 2] - poly[a * 2])) / 2;
  }
  assert.ok(Math.abs(area - 8) < 1e-12, `area ${area}`);
});
