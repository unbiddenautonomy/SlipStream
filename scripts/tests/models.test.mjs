// The modelled environment kit (render/modelKit.js): the static table matches the files in public/models/, every piece
// converts to a valid scenery shape, and the scenery builds with and without the pieces loaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4 } from 'three';
import { MODEL_INFO, MODEL_SURFACES, modelShape, modelsUsedBy, adoptModel, disposeModels } from '../../src/render/modelKit.js';
import { createScenery, PROP_SHAPES } from '../../src/render/scenery.js';
import { SURFACE } from '../../src/render/sceneryTextures.js';
import { buildCatalog, CATALOG_MASTER_SEED } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { readModels } from '../model-info.mjs';

const files = await readModels(), IDENT = new Matrix4();
const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test('models: MODEL_INFO matches the files', () => {
  assert.deepEqual(files.map((m) => m.id).sort(), Object.keys(MODEL_INFO).sort(), 'one table entry per piece, no more');
  for (const m of files) {
    const t = MODEL_INFO[m.id];
    assert.equal(t.file, m.file); assert.equal(t.node ?? null, m.node); assert.equal(t.kind, m.kind); assert.equal(t.anchor, m.anchor);
    assert.ok(near(t.bound, m.bound, 0.01), `${m.id}: bound ${t.bound} vs file ${m.bound.toFixed(3)}`);
    for (let k = 0; k < 3; k++) assert.ok(near(t.size[k], m.size[k], 0.01), `${m.id}: size[${k}] ${t.size[k]} vs file ${m.size[k].toFixed(3)}`);
    assert.equal(t.tris, m.tris, `${m.id}: triangles`); assert.deepEqual([...t.surfaces], m.surfaces, `${m.id}: surfaces`);
  }
});

test('models: every piece is a valid shape, in metres, anchored as the table says', () => {
  for (const m of files) {
    const { body, accent, rim, surfaces } = m.shape, a = body.attributes;
    assert.ok(body.index, `${m.id}: indexed`);
    assert.deepEqual(Object.keys(a).sort(), ['color', 'normal', 'position', 'uv'], `${m.id}: attributes`);
    for (const k of Object.keys(a)) for (const v of a[k].array) if (!Number.isFinite(v)) assert.fail(`${m.id}: ${k} has a non-finite value`);
    if (surfaces.length > 1) {
      assert.equal(body.groups.length, surfaces.length, `${m.id}: one group per surface`);
      assert.equal(body.groups.reduce((s, g) => s + g.count, 0), body.index.count, `${m.id}: groups cover the body`);
    }
    for (const s of surfaces) assert.ok(MODEL_SURFACES[s] && SURFACE[MODEL_SURFACES[s].kind] || ['glow', 'glow2', 'warn', 'lamp'].includes(s), `${m.id}: surface ${s} has a default spec`);
    let y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity, dark = 0;
    for (let i = 0; i < a.position.count; i++) { const y = a.position.getY(i), z = a.position.getZ(i); y0 = Math.min(y0, y); y1 = Math.max(y1, y); z0 = Math.min(z0, z); z1 = Math.max(z1, z); if (a.color.getX(i) + a.color.getY(i) + a.color.getZ(i) < 0.01) dark++; }
    assert.ok(dark < 0.05 * a.position.count, `${m.id}: the baked colour is not black`);
    if (m.anchor === 'ground') assert.ok(y0 <= 0.01 && y0 > -16 && y1 > 1, `${m.id}: stands on y = 0 (from ${y0.toFixed(2)} to ${y1.toFixed(2)})`);
    if (m.anchor === 'waterline') assert.ok(y0 < -0.1 * (y1 - y0) && y1 > 0.3 * (y1 - y0), `${m.id}: floats across y = 0 (from ${y0.toFixed(2)} to ${y1.toFixed(2)})`);
    if (m.anchor === 'centre') assert.ok(m.bound < 1.2 && y0 < -0.3 && y1 > 0.3, `${m.id}: unit size about the origin`);
    if (m.anchor === 'road') assert.ok(z0 >= -2.001 && z1 <= 2.001 && z1 - z0 > 3.9, `${m.id}: a 4 m segment along z`);
    if (m.anchor === 'deck') assert.ok(y1 <= 0.31, `${m.id}: hangs below the deck`);
    if (['roadside', 'span', 'surface'].includes(m.anchor) && m.id !== 'barrier_arm_boom') assert.ok(y0 >= -0.61 && y0 <= 0.01 && y1 > 0.05, `${m.id}: stands on the road surface`);
    if (m.id.endsWith('_shaft')) assert.ok(near(y0, -1, 0.01) && near(y1, 0, 0.01), `${m.id}: one metre tall, for scaling in y`);
    if (m.kind === 'building') { assert.ok(accent && rim, `${m.id}: warning light and lit trim are split out`); assert.ok(!accent.attributes.color); }
    else assert.ok(!accent && !rim, `${m.id}: no lights split out`);
  }
});

test('models: the scenery builds without the pieces, then with them', () => {
  const cat = buildCatalog(CATALOG_MASTER_SEED, {}), rec = cat.find((c) => c.themeId === 'solar_ruins'), track = buildTrack(rec), def = THEME_DEFS.solar_ruins;
  const kit = { ...def.scenery, props: [...def.scenery.props, { id: 'mesa_a', weight: 3, radius: MODEL_INFO.mesa_a.bound, sMin: 0.6, sMax: 1.2, yMin: -300, yMax: -200 }, { id: 'boulder_b', weight: 2, radius: MODEL_INFO.boulder_b.bound, sMin: 10, sMax: 30, yMin: -200, yMax: -100 }] };
  assert.deepEqual(modelsUsedBy([kit, { props: [{ id: 'mesa_a' }], models: ['rail_wbeam', 'no_such_piece'] }, undefined]), ['mesa_a', 'boulder_b', 'rail_wbeam'], 'the pieces the kits ask for, once each');
  disposeModels();
  assert.equal(modelShape('mesa_a'), null, 'nothing is loaded');
  const bare = createScenery({ track, kit, density: 1, groundY: -400 });
  const builtIn = def.scenery.props.filter((p) => PROP_SHAPES[p.id]).length;
  assert.ok(bare.group.children.length >= builtIn, 'the built-in props are drawn'); const n0 = bare.group.children.length; bare.dispose();
  for (const id of ['mesa_a', 'boulder_b']) adoptModel(id, cloneNode(id));
  const full = createScenery({ track, kit, density: 1, groundY: -400 });
  assert.equal(full.group.children.length, n0 + 2, 'each loaded piece adds one instanced mesh');
  const mesa = full.group.children.find((c) => c.geometry === modelShape('mesa_a').body);
  assert.ok(mesa && mesa.count > 0, 'mesas are placed'); assert.ok([mesa.material].flat().every((m) => m.vertexColors), 'their material multiplies the baked colour in');
  const tower = full.group.children.find((c) => !c.geometry.attributes.color && Array.isArray(c.material));
  if (tower) assert.ok(tower.material.every((m) => !m.vertexColors), 'built-in props keep plain materials');
  full.dispose(); disposeModels();
});

/** A stand-in glTF node carrying a converted piece's geometry again (the loader's output is not kept by readModels). */
function cloneNode(id) {
  const m = files.find((f) => f.id === id);
  return { updateWorldMatrix() {}, traverse(fn) { fn({ isMesh: true, geometry: m.shape.body, material: { name: m.shape.surfaces[0] }, matrixWorld: IDENT }); } };
}
