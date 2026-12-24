// The realism pass: road skins, the ground under each world, and the scenery shapes fitted to the planner's radii.
import test from 'node:test';
import assert from 'node:assert/strict';
import { THEME_IDS, THEME_PALETTES } from '../../src/contracts.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { ROAD_SKIN_IDS, DEFAULT_ROAD_SKIN, resolveRoadSkin, skinDef, asphaltDeckLayers, kerbTrimLayers } from '../../src/render/roadSkins.js';
import { groundHeight, GROUND } from '../../src/render/ground.js';
import { PROP_SHAPES, PROP_FIT, propBound } from '../../src/render/scenery.js';
import { SURFACE, SURFACE_LAYERS } from '../../src/render/sceneryTextures.js';
import { MODEL_INFO } from '../../src/render/modelKit.js';

test('road skins: asphalt by default, unknown values fall back to it', () => {
  assert.deepEqual([...ROAD_SKIN_IDS], ['asphalt', 'neon']);
  assert.equal(DEFAULT_ROAD_SKIN, 'asphalt');
  for (const v of [undefined, null, '', 'chrome', 42]) assert.equal(resolveRoadSkin(v), 'asphalt');
  assert.equal(resolveRoadSkin('neon'), 'neon');
});

test('road skins: neon is the theme table itself; asphalt emits nothing on the road; the palette is the contract object', () => {
  for (const id of THEME_IDS) {
    const def = THEME_DEFS[id], neon = skinDef(def, 'neon'), asph = skinDef(def, 'asphalt');
    assert.equal(skinDef(def, 'neon'), neon, 'cached');
    assert.ok(Object.isFrozen(neon) && Object.isFrozen(asph));
    assert.equal(neon.deck, def.deck); assert.equal(neon.trim, def.trim);
    assert.equal(neon.palette, THEME_PALETTES[id]); assert.equal(asph.palette, THEME_PALETTES[id]);
    assert.equal(asph.roadGlow.deck, 0); assert.equal(asph.roadGlow.rail, 0);
    assert.ok(neon.roadGlow.rail > 0.85, 'neon rails bloom');
    for (const k of ['metal', 'dark', 'glow']) assert.ok(Number.isInteger(asph.trim[k]), `asphalt trim.${k} (read by signs, landmarks, mines, visor)`);
  }
});

test('road skins: the asphalt painters are deterministic and leave the emissive layer black', () => {
  const style = skinDef(THEME_DEFS.cyber_grid, 'asphalt');
  for (const [fn, st] of [[asphaltDeckLayers, style.deck], [kerbTrimLayers, style.trim]]) {
    const a = fn(32, st), b = fn(32, st);
    assert.deepEqual(a.albedo, b.albedo);
    assert.ok(a.emissive.every((x) => x === 0));
    assert.ok(a.albedo.every(Number.isFinite) && a.height.every(Number.isFinite));
  }
});

test('ground: every theme but open space has one, below the lowest road point by its drop', () => {
  const frames = [{ position: { y: 12 } }, { position: { y: -40 } }, { position: { y: 90 } }];
  for (const id of THEME_IDS) {
    const g = THEME_DEFS[id].ground;
    if (id === 'astral_vortex') { assert.equal(g, null); continue; }
    // far below the road, or (a theme with land and a sea: terrain.js) the water the land rises out of, just under the lowest road
    assert.ok(g.kind in GROUND.kinds && (THEME_DEFS[id].terrain?.sea === g.drop ? g.drop >= 8 : g.drop > 100), `${id}.ground`);
    assert.equal(groundHeight({ frames }, g), -40 - g.drop);
  }
});

test('scenery: each shape is fitted to its planner radius, and every surface it uses is in its kit', () => {
  for (const def of Object.values(THEME_DEFS)) {
    for (const p of def.scenery.props) {
      if (MODEL_INFO[p.id]) continue;                   // modelled pieces: models.test.mjs
      const shape = PROP_SHAPES[p.id]();
      assert.ok(Math.abs(propBound(shape) - PROP_FIT[p.id]) < 1e-4, `${p.id} fitted`);
      assert.equal(shape.surfaces.length, Math.max(1, shape.body.groups.length), `${p.id}: one group per surface`);
      for (const s of shape.surfaces) {
        const spec = def.scenery.surfaces[s];
        assert.ok(spec && SURFACE[spec.kind] && SURFACE_LAYERS[spec.kind], `${def.id}.${p.id}: surface ${s}`);
      }
      if (shape.base) assert.ok(def.scenery.surfaces[shape.base.surface], `${p.id}: base surface`);
      shape.body.dispose(); if (shape.accent) shape.accent.dispose();
    }
  }
});

test('road furniture: rails are 4 m orthonormal segments on open road; piers stand on the ground and miss other road', async () => {
  const { buildCatalog, CATALOG_MASTER_SEED } = await import('../../src/tracks/catalog.js');
  const { buildTrack } = await import('../../src/engine/trackGrammar.js');
  const { prepFrames, buildRings } = await import('../../src/render/roadProfile.js');
  const { planRails, planPiers, furnitureSet, FURNITURE, FURNITURE_MODELS } = await import('../../src/render/roadFurniture.js');
  const cat = buildCatalog(CATALOG_MASTER_SEED, {}), rec = cat.find((c) => c.id === 'solar_ruins-pro-01'), tr = buildTrack(rec);
  const rings = buildRings(tr, prepFrames(tr)), def = THEME_DEFS.solar_ruins;
  const rails = planRails(rings);
  assert.ok(rails.length > 200, `rails placed (${rails.length})`);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const s of rails) {
    assert.ok(s.len > 0.4 * FURNITURE.railStep && s.len < 1.05 * FURNITURE.railStep, `segment length ${s.len}`);
    for (const v of [s.x, s.y, s.z]) assert.ok(Math.abs(dot(v, v) - 1) < 1e-6);
    assert.ok(Math.abs(dot(s.x, s.y)) < 1e-6 && Math.abs(dot(s.y, s.z)) < 1e-6 && Math.abs(dot(s.x, s.z)) < 1e-6);
  }
  assert.deepEqual(planPiers(tr, rings, null), [], 'no ground, no piers');
  const gy = groundHeight(tr, def.ground), piers = planPiers(tr, rings, gy);
  assert.ok(piers.length > 10, `piers placed (${piers.length})`);
  for (const q of piers) assert.ok(q.height >= FURNITURE.minHeight && Math.abs(q.p[1] - q.height - gy) < 1e-6);
  assert.deepEqual(furnitureSet(skinDef(def, 'neon')), { rail: 'rail_neon', cap: 'pylon_cap', shaft: 'pylon_shaft', foot: 'pier_footing', lamp: null });
  assert.equal(furnitureSet(skinDef(THEME_DEFS.cyber_grid, 'asphalt')).lamp, 'lamp_post', 'street lamps on the night city asphalt');
  assert.equal(furnitureSet(skinDef(def, 'asphalt')).rail, 'rail_wbeam');
  for (const id of THEME_IDS) for (const skin of ROAD_SKIN_IDS) for (const piece of Object.values(furnitureSet(skinDef(THEME_DEFS[id], skin))).filter(Boolean)) {
    assert.ok(MODEL_INFO[piece], `${id}/${skin}: ${piece} is a modelled piece`);
    assert.ok(FURNITURE_MODELS.includes(piece), `${id}/${skin}: ${piece} is fetched at boot`);
  }
});
