import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, nextSeed, seedFromText, trackKey, getRecipe, recipesFor, makeRandomRecipe, CATALOG_MASTER_SEED } from '../../src/tracks/catalog.js';
import { hash32 } from '../../src/engine/prng.js';

const FIRST = [
  ['cyber_grid-novice-01', 'Binary Conduit', 3722767242], ['cyber_grid-pro-01', 'Hex Circuit', 1552085762],
  ['cyber_grid-master-01', 'Vector Conduit', 3769162906], ['cyber_grid-hyper-01', 'Vector Switchback', 3509426637],
  ['astral_vortex-novice-01', 'Zenith Passage', 994462379], ['astral_vortex-pro-01', 'Photon Cascade', 3118748195],
  ['astral_vortex-master-01', 'Halo Transit', 948066715], ['astral_vortex-hyper-01', 'Nebula Slingshot', 2293143724],
  ['solar_ruins-novice-01', 'Molten Forum', 589442376], ['solar_ruins-pro-01', 'Dust Terrace', 2713728192],
  ['solar_ruins-master-01', 'Fallen Rampart', 635838040], ['solar_ruins-hyper-01', 'Fallen Necropolis', 1461442511],
  ['arctic_overdrive-novice-01', 'Icefall Summit', 2156104809], ['arctic_overdrive-pro-01', 'Icefall Shelf', 4280390625],
  ['arctic_overdrive-master-01', 'Whiteout Pass', 2109709145], ['arctic_overdrive-hyper-01', 'Glacier Chute', 245159598],
];

test('120 recipes, 30 per theme, tier slots 8 8 7 7, unique ids and names, frozen', () => {
  const cat = buildCatalog();
  assert.equal(cat.length, 120);
  assert.equal(new Set(cat.map((r) => r.id)).size, 120);
  assert.equal(new Set(cat.map((r) => r.name)).size, 120);
  for (const th of ['cyber_grid', 'astral_vortex', 'solar_ruins', 'arctic_overdrive']) {
    const rs = cat.filter((r) => r.themeId === th);
    assert.equal(rs.length, 30);
    assert.deepEqual([0, 1, 2, 3].map((t) => rs.filter((r) => r.tier === t).length), [8, 8, 7, 7]);
  }
  assert.ok(Object.isFrozen(cat));
  assert.ok(Object.isFrozen(cat[0]));
  assert.equal(buildCatalog(), cat, 'memoised');
  assert.ok(!Object.isFrozen(buildCatalog(CATALOG_MASTER_SEED)));
  assert.equal(getRecipe('cyber_grid-pro-03').name, cat.find((r) => r.id === 'cyber_grid-pro-03').name);
  assert.equal(recipesFor('solar_ruins', 2).length, 7);
  assert.equal(recipesFor('solar_ruins').length, 30);
});

test('names and seeds of the first slot of each tier', () => {
  for (const [id, name, seed] of FIRST) {
    const r = getRecipe(id);
    assert.equal(r.name, name, id); assert.equal(r.seed, seed, id);
  }
});

test('overrides', () => {
  const base = buildCatalog(CATALOG_MASTER_SEED, {});
  const ov = buildCatalog(CATALOG_MASTER_SEED, { 'cyber_grid-pro-03': { seed: 12345 } });
  for (let i = 0; i < 120; i++) {
    if (base[i].id === 'cyber_grid-pro-03') assert.equal(ov[i].seed, 12345);
    else assert.equal(ov[i].seed, base[i].seed);
  }
  assert.equal(new Set(ov.map((r) => r.name)).size, 120);
  // an explicit name is reserved first: a generated name equal to it moves instead
  const taken = base.find((r) => r.id === 'cyber_grid-novice-01').name;
  const ov2 = buildCatalog(CATALOG_MASTER_SEED, { 'cyber_grid-hyper-07': { seed: 7, name: taken } });
  assert.equal(ov2.find((r) => r.id === 'cyber_grid-hyper-07').name, taken);
  assert.notEqual(ov2.find((r) => r.id === 'cyber_grid-novice-01').name, taken);
  assert.equal(new Set(ov2.map((r) => r.name)).size, 120);
  const seq = ['sweeping_bank_left', 'straight_sprint'];
  const ov3 = buildCatalog(CATALOG_MASTER_SEED, { 'solar_ruins-master-02': { seed: 99, chunkSequence: seq } });
  const r3 = ov3.find((r) => r.id === 'solar_ruins-master-02');
  assert.deepEqual(r3.chunkSequence, seq);
  assert.notEqual(r3.chunkSequence, seq, 'a copy');
});

test('seeds and keys', () => {
  assert.equal(nextSeed(5), hash32(5, 0x9E3779B9));
  assert.equal(seedFromText('42'), 42);
  assert.equal(seedFromText(' 0x2A '), 42);
  assert.equal(seedFromText('0x2A'), 42);
  assert.equal(seedFromText('4294967297'), 1);
  assert.equal(seedFromText('slipstream'), 2610882371);
  const r = makeRandomRecipe('arctic_overdrive', 2, 0xabc);
  assert.equal(r.id, 'custom-00000abc');
  assert.equal(r.source, 'random');
  assert.equal(trackKey(r), 'g2-arctic_overdrive-2-00000abc-0');
  assert.equal(trackKey({ ...r, v: 1 }), 'g1-arctic_overdrive-2-00000abc-0');           // an older recipe keeps its layout and its key
  const k = trackKey({ ...r, chunkSequence: ['straight_sprint'] });
  // a hand-built sequence is laid out as before, so its key does not move
  assert.match(k, /^g1-arctic_overdrive-2-00000abc-[0-9a-f]{8}$/);
});
