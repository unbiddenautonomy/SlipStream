// The four theme tables and the sky shader (Stage 2 prompt 6.10 and 8.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { BackSide } from 'three';
import { THEME_IDS, THEME_PALETTES } from '../../src/contracts.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { SKY_VERT, SKY_FRAG, createSkyMaterial } from '../../src/themes/skyShader.js';
import { MODEL_INFO } from '../../src/render/modelKit.js';
import { PROP_SHAPES } from '../../src/render/scenery.js';

const COLOUR_FIELDS = ['fog', 'zenith', 'nadir', 'horizon', 'floor', 'accent', 'accent2', 'sunColor', 'hemiSky', 'hemiGround', 'signColor', 'landmarkGlow'];
const isColour = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffff;

test('themes: one frozen table per theme id, palette taken from the contract by identity', () => {
  assert.deepEqual(Object.keys(THEME_DEFS), [...THEME_IDS]);
  assert.ok(Object.isFrozen(THEME_DEFS));
  for (const id of THEME_IDS) {
    const def = THEME_DEFS[id];
    assert.equal(def.id, id);
    assert.equal(def.palette, THEME_PALETTES[id], `${id}: palette is the contract object`);
    assert.ok(Object.isFrozen(def) && Object.isFrozen(def.deck) && Object.isFrozen(def.trim) && Object.isFrozen(def.envPanels), `${id}: frozen`);
  }
  const labels = THEME_IDS.map((id) => THEME_DEFS[id].label), modes = THEME_IDS.map((id) => THEME_DEFS[id].mode);
  assert.equal(new Set(labels).size, 4, 'labels distinct');
  assert.deepEqual([...modes].sort(), [0, 1, 2, 3], 'modes distinct, 0..3');
  assert.deepEqual(labels, ['CYBER GRID', 'ASTRAL VORTEX', 'SOLAR RUINS', 'ARCTIC OVERDRIVE']);
});

test('themes: every colour is a 24-bit integer, directions are unit, numbers are finite', () => {
  for (const def of Object.values(THEME_DEFS)) {
    for (const k of COLOUR_FIELDS) assert.ok(isColour(def[k]), `${def.id}.${k}`);
    for (const k of ['base', 'alt', 'line', 'glow']) assert.ok(isColour(def.deck[k]), `${def.id}.deck.${k}`);
    for (const k of ['metal', 'dark', 'glow']) assert.ok(isColour(def.trim[k]), `${def.id}.trim.${k}`);
    assert.equal(def.envPanels.length, 3);
    for (const p of def.envPanels) {
      assert.ok(isColour(p.color) && p.power > 0 && p.pos.length === 3 && p.size.length === 3, `${def.id} env panel`);
      assert.ok(Math.hypot(...p.pos) > 20, `${def.id}: panel away from the capture point`);
    }
    for (const k of ['featureDir', 'sunDir']) assert.ok(Math.abs(def[k].length() - 1) < 1e-12, `${def.id}.${k} unit`);
    for (const k of ['fogDensity', 'sunI', 'hemiI', 'envI']) assert.ok(Number.isFinite(def[k]) && def[k] > 0, `${def.id}.${k}`);
    for (const k of ['panelsV', 'plateU', 'wear', 'seed']) assert.ok(Number.isFinite(def.deck[k]), `${def.id}.deck.${k}`);
    assert.ok(Number.isInteger(def.trim.seed));
  }
});

test('themes: the sky shader has the four mode branches and sound smoothstep edges', () => {
  for (const branch of ['#if MODE == 0', '#elif MODE == 1', '#elif MODE == 2', '#else', '#if MODE != 0']) assert.ok(SKY_FRAG.includes(branch), branch);
  assert.ok(SKY_VERT.includes('mat3(viewMatrix)'), 'the dome follows the eye: only the rotation of the view matrix');
  for (const m of SKY_FRAG.matchAll(/smoothstep\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,/g)) {
    assert.ok(Number(m[1]) < Number(m[2]), `smoothstep(${m[1]}, ${m[2]}, ...): edge0 must be below edge1`);
  }
});

test('themes: createSkyMaterial', () => {
  for (const def of Object.values(THEME_DEFS)) {
    const m = createSkyMaterial(def);
    assert.equal(m.defines.MODE, def.mode);
    assert.equal(m.side, BackSide);
    assert.equal(m.depthTest, false); assert.equal(m.depthWrite, false); assert.equal(m.fog, false);
    assert.equal(m.userData.glow, true);
    for (const u of ['uZenith', 'uNadir', 'uHorizon', 'uFloor', 'uAccent', 'uAccent2', 'uFeature', 'uTime']) assert.ok(u in m.uniforms, u);
    assert.notEqual(m.uniforms.uFeature.value, def.featureDir, 'the feature direction is copied, not shared');
    m.dispose();
  }
});

test('themes: each theme carries a scenery kit of props with positive weights; each is a modelled piece or a built-in shape', () => {
  for (const def of Object.values(THEME_DEFS)) {
    const k = def.scenery;
    assert.ok(k && Object.isFrozen(k), `${def.id}.scenery frozen`);
    assert.ok(Number.isInteger(k.seed) && k.fill > 0 && k.fill <= 1, `${def.id}.scenery seed and fill`);
    assert.ok(isColour(k.body.color) && k.body.metalness >= 0 && k.body.roughness > 0, `${def.id}.scenery body`);
    assert.ok(k.props.length >= 3, `${def.id}: at least three props`);
    for (const p of k.props) {
      assert.ok(MODEL_INFO[p.id] || PROP_SHAPES[p.id], `${def.id}.${p.id}: a piece or a shape`);
      assert.ok(!p.place || (MODEL_INFO[p.id] && (p.place === 'sea') === (MODEL_INFO[p.id].anchor === 'waterline')), `${def.id}.${p.id}: placed by its anchor`);
      if (p.far) assert.ok(MODEL_INFO[p.id] && p.place && p.count > 0 && p.dMin > 0 && p.dMax >= p.dMin && p.sMin > 0 && p.sMax >= p.sMin, `${def.id}.${p.id}: a backdrop piece`);
      else assert.ok(p.weight > 0 && (MODEL_INFO[p.id] || p.radius > 0) && p.sMin > 0 && p.sMax >= p.sMin && p.yMax >= p.yMin, `${def.id}.${p.id}`);
      assert.ok(!p.far || !k.props.some((q) => q !== p && q.id === p.id), `${def.id}.${p.id}: a backdrop id is not also a near prop (createScenery draws by id)`);
      assert.ok(p.glow === undefined || isColour(p.glow), `${def.id}.${p.id}.glow`);
    }
  }
});
