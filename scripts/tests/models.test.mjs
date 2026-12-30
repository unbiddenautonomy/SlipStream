// The modelled environment kit (render/modelKit.js): the static table matches the files in public/models/, every piece
// converts to a valid scenery shape, and the scenery builds with and without the pieces loaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4, ShaderLib } from 'three';
import { MODEL_INFO, MODEL_SURFACES, modelShape, modelsUsedBy, adoptModel, disposeModels } from '../../src/render/modelKit.js';
import { createScenery, surfaceMaterial, PROP_SHAPES } from '../../src/render/scenery.js';
import { bakedMaterial, glowMaterial } from '../../src/render/modelMaterials.js';
import { SURFACE } from '../../src/render/sceneryTextures.js';
import { buildCatalog, CATALOG_MASTER_SEED } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { readModels } from '../model-info.mjs';

/** The small pieces that are scattered beside the road by the thousand. */
const DRY = /^(scrub|grass|tree|rock)_/, COLD = /^(snow|frost|floe)_/, VERGE = new RegExp(`${DRY.source}|${COLD.source}`);
const TALL = /^(tree|snow_pine|snow_snag)_/;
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
    for (const s of surfaces) assert.ok(s === 'baked' || MODEL_SURFACES[s] && SURFACE[MODEL_SURFACES[s].kind] || ['glow', 'glow2', 'warn', 'lamp'].includes(s), `${m.id}: surface ${s} has a default spec`);
    let y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity, dark = 0;
    for (let i = 0; i < a.position.count; i++) { const y = a.position.getY(i), z = a.position.getZ(i); y0 = Math.min(y0, y); y1 = Math.max(y1, y); z0 = Math.min(z0, z); z1 = Math.max(z1, z); if (a.color.getX(i) + a.color.getY(i) + a.color.getZ(i) < 0.01) dark++; }
    assert.ok(dark < 0.05 * a.position.count, `${m.id}: the baked colour is not black`);
    if (m.anchor === 'ground') assert.ok(y0 <= 0.01 && y0 > -16 && y1 > (VERGE.test(m.id) ? 0.2 : 1), `${m.id}: stands on y = 0 (from ${y0.toFixed(2)} to ${y1.toFixed(2)})`);
    if (m.anchor === 'waterline') assert.ok(y0 < -0.05 * (y1 - y0) && y1 > 0.3 * (y1 - y0), `${m.id}: floats across y = 0 (from ${y0.toFixed(2)} to ${y1.toFixed(2)})`);
    if (m.anchor === 'centre') assert.ok(m.bound < 1.2 && y0 < -0.3 && y1 > 0.3, `${m.id}: unit size about the origin`);
    if (m.anchor === 'road') assert.ok(z0 >= -2.001 && z1 <= 2.001 && z1 - z0 > 3.9, `${m.id}: a 4 m segment along z`);
    if (m.anchor === 'deck') assert.ok(y1 <= 0.31, `${m.id}: hangs below the deck`);
    if (['roadside', 'span', 'surface'].includes(m.anchor) && m.id !== 'barrier_arm_boom') assert.ok(y0 >= -0.61 && y0 <= 0.01 && y1 > 0.05, `${m.id}: stands on the road surface`);
    if (m.id.endsWith('_shaft')) assert.ok(near(y0, -1, 0.01) && near(y1, 0, 0.01), `${m.id}: one metre tall, for scaling in y`);
    if (m.kind === 'building') { assert.ok(accent && rim, `${m.id}: warning light and lit trim are split out`); assert.ok(!accent.attributes.color); }
    else assert.ok(!accent && (!rim || !!MODEL_INFO[m.id].rim), `${m.id}: lights are split out only where the table says so`);
    if (rim) {                                         // hue and brightness of each strip are in its vertex colour
      const c = rim.attributes.color; let top = 0;
      for (let i = 0; i < c.count; i++) top = Math.max(top, c.getX(i), c.getY(i), c.getZ(i));
      assert.ok(top > 0.5 && top <= 1.001, `${m.id}: lit trim has a colour (brightest channel ${top.toFixed(2)})`);
    }
  }
});

test('models: the verge pieces are light enough to scatter by the thousand', () => {
  const list = files.filter((m) => VERGE.test(m.id)), count = (re) => list.filter((m) => re.test(m.id)).length;
  assert.equal(count(DRY), 15, 'dry country: three bushes, three tufts, two trees, seven rocks');
  assert.equal(count(COLD), 23, 'arctic: five trees, five frosted plants, seven pieces of sea ice, three of snow, three rocks under snow');
  for (const m of list) {
    const tall = TALL.test(m.id), snowed = m.shape.surfaces.includes('snow');
    assert.ok(m.tris <= (tall ? 800 : 345), `${m.id}: ${m.tris} triangles`);
    assert.ok(m.shape.surfaces.length <= (tall || snowed ? 2 : 1), `${m.id}: one surface (a tree, or a piece with snow on it, two), so one draw call for all of them`);
    m.shape.body.computeBoundingBox(); const b = m.shape.body.boundingBox;
    assert.ok(b.min.y > -0.5 && b.min.y < 0, `${m.id}: its foot sinks a little into the ground (${b.min.y.toFixed(2)} m)`);
  }
});

test('models: the space debris is light enough to drift by the hundred', () => {
  const list = files.filter((m) => m.id.startsWith('debris_'));
  assert.equal(list.length, 8, 'five stones, three with crystals');
  for (const m of list) { assert.ok(m.tris <= 300, `${m.id}: ${m.tris} triangles`); assert.deepEqual(m.shape.surfaces, ['baked'], `${m.id}: one draw call`); }
});

test('models: a baked piece carries its four textures inside its own file', () => {
  const baked = files.filter((m) => m.shape.surfaces.includes('baked'));
  assert.deepEqual(baked.map((m) => m.id), ['asteroid_a', 'asteroid_b', 'asteroid_c', 'asteroid_d', 'debris_a', 'debris_b', 'debris_c', 'debris_d', 'debris_e',
    'debris_quartz_a', 'debris_quartz_b', 'debris_quartz_c', 'quartz_a', 'quartz_b', 'quartz_c']);
  for (const { id, json } of baked) {
    const mat = json.materials.find((x) => x.name === 'baked'), pbr = mat.pbrMetallicRoughness;
    for (const t of [pbr.baseColorTexture, pbr.metallicRoughnessTexture, mat.normalTexture, mat.emissiveTexture]) assert.ok(t, `${id}: colour, relief, gloss and glow maps`);
    assert.ok(json.images.every((im) => im.bufferView !== undefined && !im.uri), `${id}: no file beside the model`);
  }
});

/** Runs a material's shader patch on three's own source and returns the patched shader. */
function patched(mat) {
  const { vertexShader, fragmentShader } = ShaderLib[mat.isMeshBasicMaterial ? 'basic' : 'standard'], shader = { uniforms: {}, vertexShader, fragmentShader };
  mat.onBeforeCompile(shader, null); return shader;
}

test('models: materials of the baked pieces, the lit trim and the tower walls', () => {
  const whole = /outgoingLight \*= min\( 1\.0, uBloomGuard/;
  const b = bakedMaterial({ map: null, normalMap: null, orm: null, emissiveMap: null }, MODEL_SURFACES.baked);
  assert.ok(patched(b).uniforms.uFill && !b.userData.glow, 'a baked piece is lit by a fill light and is no emitter'); assert.match(patched(b).fragmentShader, whole, 'its own light and the lit light together stay under the bloom threshold'); b.dispose();
  const g = glowMaterial(1.2); assert.ok(g.userData.glow && g.vertexColors && !g.depthWrite, 'lit trim is an emitter');
  assert.match(patched(g).fragmentShader, /fogColor \* fogFactor/, 'fog dims light, it does not tint it'); g.dispose();
  const keys = new Set();
  for (const k of ['curtain', 'slit', 'fin', 'concrete']) {
    const m = surfaceMaterial(MODEL_SURFACES[k], true), s = patched(m), f = s.fragmentShader, wall = !!MODEL_SURFACES[k].windows; keys.add(m.customProgramCacheKey());
    assert.equal(!!s.uniforms.uOffice, wall, `${k}: offices are lit on window walls only`); assert.equal(!!s.uniforms.uCitySky, k !== 'concrete', `${k}: city light`);
    assert.equal(whole.test(f), k !== 'concrete', `${k}: a wall that gives off light stays under the bloom threshold`);
    if (wall) assert.ok(f.indexOf('uOfficeLit *') < f.indexOf('uCitySky + uCityStreet *'), `${k}: the city's light is added after the windows are switched`);
    m.dispose();
  }
  assert.equal(keys.size, 3, 'one shader program per variant');
});

test('models: the scenery builds without the pieces, then with them', () => {
  const cat = buildCatalog(CATALOG_MASTER_SEED, {}), rec = cat.find((c) => c.themeId === 'solar_ruins'), track = buildTrack(rec), def = THEME_DEFS.solar_ruins;
  const kit = def.scenery;                             // the desert kit lists mesa_a and boulder_b among its pieces
  assert.deepEqual(modelsUsedBy([{ props: [{ id: 'mesa_a' }, { id: 'column' }, { id: 'boulder_b' }] }, { props: [{ id: 'mesa_a' }], models: ['rail_wbeam', 'no_such_piece'] }, undefined]), ['mesa_a', 'boulder_b', 'rail_wbeam'], 'the pieces the kits ask for, once each');
  disposeModels();
  assert.equal(modelShape('mesa_a'), null, 'nothing is loaded');
  const bare = createScenery({ track, kit, density: 1, groundY: -400 });
  const builtIn = def.scenery.props.filter((p) => PROP_SHAPES[p.id]).length;
  assert.ok(bare.group.children.length >= builtIn, 'the built-in props are drawn'); const n0 = bare.group.children.length; bare.dispose();
  for (const id of ['mesa_a', 'boulder_b']) adoptModel(id, cloneNode(id));
  const full = createScenery({ track, kit, density: 1, groundY: -400 });
  const drawn = (id) => full.group.children.filter((c) => c.geometry === modelShape(id).body);
  assert.ok(drawn('mesa_a').length && drawn('boulder_b').length, 'each loaded piece is drawn');
  assert.equal(full.group.children.length, n0 + drawn('mesa_a').length + drawn('boulder_b').length, 'and adds nothing but its own instanced meshes');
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
