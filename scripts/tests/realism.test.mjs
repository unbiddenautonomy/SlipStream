// The realism pass: road skins, the ground under each world, and the scenery shapes fitted to the planner's radii.
import test from 'node:test';
import assert from 'node:assert/strict';
import { THEME_IDS, THEME_PALETTES } from '../../src/contracts.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { ROAD_SKIN_IDS, DEFAULT_ROAD_SKIN, resolveRoadSkin, skinDef, asphaltDeckLayers, kerbTrimLayers } from '../../src/render/roadSkins.js';
import { groundHeight, GROUND } from '../../src/render/ground.js';
import { PROP_SHAPES, PROP_FIT, propBound } from '../../src/render/scenery.js';
import { SURFACE, SURFACE_LAYERS } from '../../src/render/sceneryTextures.js';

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
    assert.ok(g.kind in GROUND.kinds && g.drop > 100, `${id}.ground`);
    assert.equal(groundHeight({ frames }, g), -40 - g.drop);
  }
});

test('scenery: each shape is fitted to its planner radius, and every surface it uses is in its kit', () => {
  for (const def of Object.values(THEME_DEFS)) {
    for (const p of def.scenery.props) {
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
