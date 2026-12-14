// carAssembler.js and carMaterial.js: the kit owns the geometry and recycles the materials, the model has the ShipModel
// shape and animates by the rules of Stage 3 prompt 6.7. Runs in Node: the models are built, never drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ShaderLib, Color } from 'three';
import { createCarKit, buildCarModel, RIG } from '../../src/garage/carAssembler.js';
import { CAR_PATCH, CAR_GLOW } from '../../src/garage/carMaterial.js';
import { DEFAULT_PARTS } from '../../src/garage/carParts.js';
import { liveryOf, glowOf } from '../../src/garage/loadouts.js';
import { luminance } from '../../src/render/glow.js';

const LIVERY = liveryOf('arctic_silver'), GLOW_HEX = glowOf('ice');
const build = (kit, parts = DEFAULT_PARTS, role = 'player') => buildCarModel(kit, { parts: { ...DEFAULT_PARTS, ...parts }, livery: LIVERY, glow: GLOW_HEX, role });
const REST = { speed: 0, steer: 0, throttle: 0, suspension: 0, isAirborne: false, boost: 0, driftDir: 0, driftTier: 0, isLimpMode: false, time: 0 };
const cue = (more) => ({ ...REST, ...more });
/** Run update until the damped values have settled (two seconds at 60 Hz). */
function settle(model, c) { for (let i = 0; i < 120; i++) model.update(c, 1 / 60); }
const geometriesOf = (model) => { const s = new Set(); model.root.traverse((o) => { if (o.isMesh) s.add(o.geometry); }); return s; };
const materialsOf = (model) => { const s = new Set(); model.root.traverse((o) => { if (o.isMesh) s.add(o.material); }); return s; };
const lampLevels = (model) => {
  const u = model.material.userData.car;
  return { head: luminance(u.uLampA.value), tail: luminance(u.uLampB.value), accent: luminance(u.uLampC.value) };
};

test('carMaterial: every CAR_PATCH needle occurs in three\'s standard shader source', () => {
  for (const [from] of CAR_PATCH.vertex) assert.ok(ShaderLib.standard.vertexShader.includes(from), `vertex: ${from}`);
  for (const [from] of CAR_PATCH.fragment) assert.ok(ShaderLib.standard.fragmentShader.includes(from), `fragment: ${from}`);
});

test('kit: the same geometry for the same part, shared by two models of one build; unknown ids give the default part', () => {
  const kit = createCarKit({ quality: 'low' });
  assert.equal(kit.chassis('titan_rig'), kit.chassis('titan_rig'));
  assert.equal(kit.reactor('capacitor_bank').geo, kit.reactor('capacitor_bank').geo);
  assert.equal(kit.wheel('mag_claws', true, -1, 'dart_mk1'), kit.wheel('mag_claws', true, -1, 'dart_mk1'));
  const a = build(kit, { chassis: 'titan_rig', reactor: 'capacitor_bank' }), b = build(kit, { chassis: 'titan_rig', reactor: 'capacitor_bank' });
  assert.deepEqual([...geometriesOf(a)].sort((x, y) => x.id - y.id), [...geometriesOf(b)].sort((x, y) => x.id - y.id));
  const unknown = build(kit, { chassis: 'no_such_chassis', wheels: 'nope', reactor: 'x', wing: 'y' }), stock = build(kit);
  assert.deepEqual([...geometriesOf(unknown)].sort((x, y) => x.id - y.id), [...geometriesOf(stock)].sort((x, y) => x.id - y.id));
  assert.equal(kit.chassis('no_such_chassis').id, DEFAULT_PARTS.chassis);
  for (const m of [a, b, unknown, stock]) m.dispose();
  kit.dispose();
});

test('model: the ShipModel shape; flames by reactor; a ghost is one additive glow material without flames', () => {
  const kit = createCarKit({ quality: 'low' });
  const flames = { overdrive_turbine: 1, slipstream_siphon: 1, capacitor_bank: 2 };
  for (const [reactor, n] of Object.entries(flames)) {
    const m = build(kit, { reactor });
    assert.equal(m.wheels.length, 4);
    for (const w of m.wheels) { assert.equal(w.children.length, 2); assert.ok(w.children.every((c) => c.isMesh)); }
    assert.equal(m.flames.length, n, reactor);
    assert.deepEqual(m.glowMaterials, []);
    assert.equal(m.bodyMaterials.length, 1);
    assert.equal(m.bodyMaterials[0], m.material);
    for (const f of m.flames) { assert.equal(f.material.userData.glow, true); assert.equal(f.visible, false); }
    m.dispose();
  }
  const g = build(kit, { reactor: 'capacitor_bank' }, 'ghost');
  assert.equal(g.flames.length, 0);
  assert.deepEqual(g.bodyMaterials, []);
  const mats = materialsOf(g);
  assert.equal(mats.size, 1);
  const gm = [...mats][0];
  assert.equal(gm.userData.glow, true);
  assert.equal(gm.blending, 2);                                       // AdditiveBlending
  g.dispose();
  kit.dispose();
});

test('update: wheel heights, body height, steering and roll', () => {
  const kit = createCarKit({ quality: 'low' }), m = build(kit);
  for (const s of [-0.22, 0, 0.08]) {
    settle(m, cue({ suspension: s, speed: 30, throttle: 0.5 }));
    m.corners.forEach((c, i) => assert.ok(Math.abs(m.wheels[i].position.y - (c.R - 0.35 - s)) < 1e-6, `wheel ${i} at suspension ${s}`));
    assert.ok(Math.abs(m.body.position.y - -0.65 * s) < 1e-12);
  }
  settle(m, cue({ isAirborne: true, speed: 30 }));
  m.corners.forEach((c, i) => assert.ok(Math.abs(m.wheels[i].position.y - (c.R - 0.35 - RIG.droop)) < 1e-6, `wheel ${i} in the air`));
  settle(m, cue({ steer: 1, speed: 90, throttle: 1 }));
  assert.ok(Math.abs(m.wheels[0].rotation.y - -RIG.steerLock) < 1e-12 && Math.abs(m.wheels[1].rotation.y - -RIG.steerLock) < 1e-12);
  assert.equal(m.wheels[2].rotation.y, 0); assert.equal(m.wheels[3].rotation.y, 0);
  const lean = m.body.rotation.z;
  assert.ok(Math.abs(lean) <= RIG.lean + 1e-12 && Math.abs(lean - -RIG.lean) < 1e-6);
  for (const steer of [-1, -0.4, 0.3, 1]) for (const speed of [0, 20, 60, 120]) {
    for (let i = 0; i < 30; i++) { m.update(cue({ steer, speed }), 1 / 60); assert.ok(Math.abs(m.body.rotation.z) <= RIG.lean + 1e-12); }
  }
  settle(m, cue({ steer: 1, speed: 90, bank: 0.045 }));
  assert.ok(Math.abs(m.body.rotation.z - (-RIG.lean + 0.045)) < 1e-6);
  m.dispose(); kit.dispose();
});

test('update: flames hidden at rest and shown under throttle; lamps by luminance; Limp Mode', () => {
  const kit = createCarKit({ quality: 'low' }), m = build(kit, { reactor: 'capacitor_bank' });
  settle(m, cue());
  assert.ok(m.flames.every((f) => !f.visible));
  let L = lampLevels(m);
  assert.ok(Math.abs(L.tail - CAR_GLOW.tail) < 1e-6, `tail at rest ${L.tail}`);
  assert.ok(Math.abs(L.head - CAR_GLOW.head) < 1e-6);
  settle(m, cue({ throttle: 1, speed: 50 }));
  assert.ok(m.flames.every((f) => f.visible));
  settle(m, cue({ throttle: 0, speed: 50 }));
  L = lampLevels(m);
  assert.ok(Math.abs(L.tail - CAR_GLOW.brake) < 1e-6, `tail braking ${L.tail}`);
  // Limp Mode: head lamps off, tail and accent flash amber at 3 Hz between 1 and 0.12
  m.update(cue({ isLimpMode: true, throttle: 1, speed: 50, time: 0.05 }), 1 / 60);
  L = lampLevels(m);
  assert.equal(L.head, 0);
  assert.ok(Math.abs(L.tail - CAR_GLOW.hazard) < 1e-6 && Math.abs(L.accent - CAR_GLOW.hazard) < 1e-6);
  m.update(cue({ isLimpMode: true, throttle: 1, speed: 50, time: 0.25 }), 1 / 60);
  L = lampLevels(m);
  assert.ok(Math.abs(L.tail - CAR_GLOW.hazard * RIG.hazardLow) < 1e-6);
  m.dispose(); kit.dispose();
});

test('setLivery and setGlow recolour in place and create no material', () => {
  const kit = createCarKit({ quality: 'low' }), m = build(kit);
  const before = materialsOf(m), flames = m.flames.map((f) => f.material), pool = kit.stats().materials;
  m.setLivery(liveryOf('racing_red'));
  m.setGlow(glowOf('amber'));
  assert.deepEqual([...materialsOf(m)], [...before]);
  assert.deepEqual(m.flames.map((f) => f.material), flames);
  assert.equal(kit.stats().materials, pool);
  assert.ok(m.material.userData.car.uPaintA.value.equals(new Color(liveryOf('racing_red').primary)));
  m.dispose(); kit.dispose();
});

test('dispose hands the materials back once, frees nothing; the next model takes the same objects; kit.dispose frees all', () => {
  const kit = createCarKit({ quality: 'low' }), m = build(kit, { reactor: 'capacitor_bank' });
  const disposed = new Set(), watch = (x) => x.addEventListener('dispose', () => disposed.add(x));
  const geos = geometriesOf(m), mats = [m.material, ...m.flames.map((f) => f.material)];
  for (const g of geos) watch(g);
  for (const x of mats) watch(x);
  const pool = kit.stats().materials;
  m.dispose();
  assert.equal(disposed.size, 0);
  assert.equal(kit.stats().materials, pool + mats.length);
  m.dispose();                                                       // a second dispose hands nothing back twice
  assert.equal(kit.stats().materials, pool + mats.length);
  const n = build(kit, { reactor: 'capacitor_bank' });
  assert.equal(n.material, m.material);
  assert.deepEqual(new Set(n.flames.map((f) => f.material)), new Set(mats.slice(1)));
  assert.equal(kit.stats().materials, pool);
  n.dispose();
  // kit.dispose: every geometry (and the flame geometry) and every waiting material fires dispose
  const all = [];
  for (const id of ['dart_mk1', 'interceptor_v8', 'titan_rig']) { const g = kit.chassis(id).geo; all.push(g); watch(g); }
  watch(kit.flameGeo);
  kit.dispose();
  for (const g of geos) assert.ok(disposed.has(g), 'a kit geometry was not disposed');
  for (const g of all) assert.ok(disposed.has(g), 'a chassis geometry was not disposed');
  assert.ok(disposed.has(kit.flameGeo));
  for (const x of mats) assert.ok(disposed.has(x), 'a waiting material was not disposed');
  assert.equal(kit.stats().materials, 0);
  // a material handed back after kit.dispose is freed at once
  const late = { disposed: false, dispose() { this.disposed = true; } };
  kit.give('lit', late);
  assert.equal(late.disposed, true);
});
