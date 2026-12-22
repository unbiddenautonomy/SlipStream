// The car customization standard (contract set 8): the look slots, the body kit, the mounts, and a chassis read from a
// saved model file. The file is made here, with the numbers of the first modelled car.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, Object3D, Mesh, PerspectiveCamera, BoxGeometry, CylinderGeometry, MeshStandardMaterial, Color, Float32BufferAttribute, Box3 } from 'three';
import { CAR_MOUNTS, CAR_MOUNT_IDS, CAR_LOOK_SLOTS, CAR_KIT_SLOTS, CAR_MATERIALS, CAR_PART_NODES, CAR_FOOTPRINT, carMaterialRole } from '../../src/contracts.js';
import { createCarKit, buildCarModel } from '../../src/garage/carAssembler.js';
import { MATERIAL_SURFACE, SURF, createCarMaterial, setLivery } from '../../src/garage/carMaterial.js';
import { DEFAULT_PARTS, KITS, KIT_LABEL, allBuilds, kitOptions, sanitizeKit } from '../../src/garage/carParts.js';
import { DEFAULT_LOADOUT, DEFAULT_LOOK, LIVERIES, GLOWS, LOOKS, LOOK_LABEL, liveryOf, glowOf, paintOf, trailOf, sanitizeLook, sanitizeLoadout, sameLoadout, rivalLoadouts } from '../../src/garage/loadouts.js';
import { readChassis, adoptChassis, adoptChassisFar, adoptedChassis, dropChassis, readPart, adoptPart, adoptedPart, dropPart, partKind } from '../../src/garage/partStandard.js';
import { CHASSIS_FILES, CHASSIS_FAR_FILES, PART_FILES, carFiles } from '../../src/garage/carFiles.js';
import { fileDetail } from '../../src/garage/garageHooks.js';
import { GEN, FAR } from '../../src/garage/carAssembler.js';
import fs from 'node:fs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { withoutTextures } from '../model-info.mjs';

const near = (a, b, eps = 1e-6, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} is not ${b}`);
const paintUniforms = (m) => { const u = m.userData.car; return { rim: u.uRim.value.getHex(), glass: u.uGlass.value.getHex(), accent: u.uAccent.value.getHex(), mr: [...u.uPaintMR.value], trim: [...u.uTrimMR.value], pearl: u.uPearl.value[3], decal: [...u.uDecal.value], sill: [...u.uSill.value] }; };

test('looks: every slot has a table and a label; the defaults are the look a car had without them', () => {
  assert.deepEqual(Object.keys(LOOKS).sort(), [...CAR_LOOK_SLOTS].sort()); assert.deepEqual(Object.keys(LOOK_LABEL).sort(), [...CAR_LOOK_SLOTS].sort());
  assert.deepEqual(Object.keys(KIT_LABEL), [...CAR_KIT_SLOTS]);
  const a = createCarMaterial(), b = createCarMaterial();
  for (const id of Object.keys(LIVERIES)) { setLivery(a, liveryOf(id)); setLivery(b, paintOf({ liveryId: id })); assert.deepEqual(paintUniforms(a), paintUniforms(b), id); }
  assert.equal(trailOf({ liveryId: 'graphite', glowId: 'ember' }), glowOf('ember')); assert.equal(trailOf({ glowId: 'ember', look: { trail: 'lime' } }), GLOWS.lime.color);
});

test('looks: each one reaches the material, and a recycled material keeps nothing of the last car', () => {
  const m = createCarMaterial(), base = (setLivery(m, paintOf(DEFAULT_LOADOUT)), JSON.stringify(paintUniforms(m)));
  for (const slot of CAR_LOOK_SLOTS.filter((s) => s !== 'trail')) for (const id of Object.keys(LOOKS[slot])) {
    if (id === DEFAULT_LOOK[slot]) continue;
    setLivery(m, paintOf({ ...DEFAULT_LOADOUT, look: { [slot]: id } })); assert.notEqual(JSON.stringify(paintUniforms(m)), base, `${slot}.${id} changes nothing`);
    setLivery(m, paintOf(DEFAULT_LOADOUT)); assert.equal(JSON.stringify(paintUniforms(m)), base, `${slot}.${id} stays behind`);
  }
  for (const d of Object.values(LOOKS.decal)) assert.ok(d.bands.length <= 2, 'the shader has two stripes');
});

test('looks and kit in a loadout: anything unknown falls back alone, and they count when builds are compared', () => {
  const l = sanitizeLoadout({ look: { finish: 'matte', rims: 'toString', tint: 7 }, kit: { diffuser: 'none', cover: 'none', nope: 'x' } });
  assert.deepEqual(l.look, { ...DEFAULT_LOOK, finish: 'matte' }); assert.deepEqual(l.kit, { ...DEFAULT_LOADOUT.kit, diffuser: 'none' }, 'the engine cover closes a hole: it cannot come off');
  assert.deepEqual(sanitizeLoadout({ parts: { chassis: 'titan_rig' }, kit: { diffuser: 'none', scoop: 'none' } }).kit, { diffuser: 'none' }, 'a slot the chassis does not have is dropped');
  assert.deepEqual(sanitizeLoadout({ liveryId: 'graphite' }).look, { ...DEFAULT_LOOK }, 'a build from before the looks keeps the look it had');
  assert.deepEqual(sanitizeLoadout(null).look, { ...DEFAULT_LOADOUT.look }); assert.equal(DEFAULT_LOADOUT.look.finish, 'gloss');
  assert.deepEqual(sanitizeLook(null), { ...DEFAULT_LOOK });
  assert.ok(!sameLoadout(l, DEFAULT_LOADOUT)); assert.ok(sameLoadout({ ...DEFAULT_LOADOUT, look: undefined, kit: undefined }, { ...DEFAULT_LOADOUT, look: DEFAULT_LOOK }));
  for (const id of Object.keys(KITS)) for (const slot of CAR_KIT_SLOTS) { const o = kitOptions(id, slot); if (o.length) assert.equal(o[0], 'stock'); }
  const grid = rivalLoadouts({ seed: 5, raceSeed: 1 }); assert.deepEqual(rivalLoadouts({ seed: 5, raceSeed: 1 }), grid);
  for (const r of grid) assert.deepEqual(sanitizeLoadout(r), r);
});

test('body kit: a piece that is off is not in the car; the choice adds no draw call', () => {
  const kit = createCarKit({ quality: 'low' }), build = (chassis, pieces) => buildCarModel(kit, { parts: { ...DEFAULT_PARTS, chassis }, pieces, livery: paintOf(DEFAULT_LOADOUT), glow: 0x9fe8ff });
  for (const id of Object.keys(KITS)) {
    const on = build(id), off = build(id, { diffuser: 'none' });
    assert.ok(off.info.triangles < on.info.triangles, id); assert.equal(off.info.meshes, on.info.meshes);
    assert.equal(kit.chassis(id).geo, kit.chassis(id, { diffuser: 'stock' }).geo, 'one geometry for the stock car');
  }
  kit.dispose();
});

test('mounts: every generated chassis has every mount, mirrored left and right', () => {
  const kit = createCarKit({ quality: 'low' });
  for (const { chassis } of allBuilds()) {
    const M = kit.chassis(chassis).mounts; assert.deepEqual(Object.keys(M).sort(), [...CAR_MOUNT_IDS].sort());
    for (const [l, r] of [['wheel_fl', 'wheel_fr'], ['wheel_rl', 'wheel_rr'], ['side_l', 'side_r'], ['trail_l', 'trail_r']]) assert.deepEqual(M[l], [-M[r][0], M[r][1], M[r][2]], `${chassis} ${l}`);
  }
  kit.dispose();
});

test('material names: the longest prefix wins, a suffix is fine, and every role has a surface', () => {
  assert.equal(carMaterialRole('ss_paint.001'), 'paint'); assert.equal(carMaterialRole('ss_glass_quarter'), 'glass'); assert.equal(carMaterialRole('ss_lamp_tail'), 'lamp_tail'); assert.equal(carMaterialRole('Carbon'), null); assert.equal(carMaterialRole(undefined), null);
  for (const role of Object.keys(CAR_MATERIALS)) assert.ok(SURF[MATERIAL_SURFACE[role]], role);
});

// ------------------------------------------------------------------------------------------------ a saved chassis
const AT = { mount_wheel_fl: [-0.79, -0.035, -1.095], mount_wheel_fr: [0.79, -0.035, -1.095], mount_wheel_rl: [-0.77, -0.015, 1.28], mount_wheel_rr: [0.77, -0.015, 1.28], mount_reactor: [0, 0.21, 1.94], mount_wing: [0, 0.46, 1.84] };
const SEAT = { mount_wheel_fl: { radius: 0.315, width: 0.26 }, mount_wheel_fr: { radius: 0.315, width: 0.26 }, mount_wheel_rl: { radius: 0.335, width: 0.32 }, mount_wheel_rr: { radius: 0.335, width: 0.32 }, mount_reactor: { width: 0.9, height: 0.3, depth: 0.64 } };
const mat = (name, o = {}) => { const m = new MeshStandardMaterial(o); m.name = name; return m; };
function box(name, material, size, pos, grey) {
  const g = new BoxGeometry(...size); if (grey !== undefined) g.setAttribute('color', new Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(grey), 3));
  const m = new Mesh(g, material); m.name = name; m.position.set(...pos); return m;
}
function whiteCar() {
  const root = new Group(), body = new Object3D(); body.name = 'body'; root.add(body);
  body.add(box('shell', mat('ss_paint'), [1.9, 0.6, 3.9], [0, 0.1, 0], 0.5), box('canopy', mat('ss_glass', { transparent: true, opacity: 0.6 }), [0.8, 0.3, 1], [0, 0.55, 0]), box('grille', mat('Carbon', { color: 0x202020, metalness: 0.3, roughness: 0.7 }), [0.5, 0.1, 0.1], [0, 0, -1.9]));
  root.add(box('kit_splitter', mat('ss_trim.002'), [1.6, 0.03, 0.3], [0, -0.2, -1.9]), box('kit_cover', mat('ss_paint'), [0.6, 0.05, 0.8], [0, 0.5, 1.2]));
  for (const [name, p] of Object.entries(AT)) { const o = new Object3D(); o.name = name; o.position.set(...p); Object.assign(o.userData, SEAT[name]); root.add(o); }
  return root;
}

test('a saved chassis: pieces, seats, baked shading and glass are read from the file', () => {
  const { chassis: c, issues } = readChassis(whiteCar());
  assert.deepEqual(issues.errors, []); assert.ok(issues.warnings.some((w) => w.includes('Carbon')));
  assert.deepEqual(Object.keys(c.pieces).sort(), ['body', 'cover', 'splitter']);
  assert.equal(c.seats.wheel_fr.radius, 0.315); assert.deepEqual(c.seats.wing, { ...CAR_MOUNTS.wing.seat }, 'a marker without its own numbers has the standard seat');
  near(c.pieces.body.attributes.aTint.getX(0), 0.5); assert.equal(c.pieces.body.attributes.aSurf.getX(0), 1, 'paint, shaded by its vertex colour');
  near(c.pieces.splitter.attributes.aTint.getX(0), 1); assert.equal(c.pieces.splitter.attributes.aSurf.getX(0), 2);
  const n = c.pieces.body.attributes.aTint.count - 1, dark = new Color(0x202020); near(c.pieces.body.attributes.aTint.getX(n), dark.r, 1e-6, 'an unnamed material keeps its colour');
  assert.equal(c.panes.length, 1); near(c.panes[0].opacity, 0.6);
});

test('a saved chassis takes every wheel, reactor and wing: placed at its markers, scaled to its seats, standing on the road', () => {
  assert.ok(adoptChassis('test_white', whiteCar()).chassis);
  const kit = createCarKit({ quality: 'low' }), livery = paintOf(DEFAULT_LOADOUT);
  for (const { wheels, reactor, wing } of allBuilds().filter((b) => b.chassis === DEFAULT_PARTS.chassis)) {
    const m = buildCarModel(kit, { parts: { chassis: 'test_white', wheels, reactor, wing }, livery, glow: 0x9fe8ff });
    m.wheels.forEach((w, i) => {
      const c = m.corners[i], s = SEAT[i < 2 ? 'mount_wheel_fr' : 'mount_wheel_rr'], a = AT[i < 2 ? 'mount_wheel_fr' : 'mount_wheel_rr'];
      assert.ok(c.R <= s.radius + 1e-9 && c.W <= s.width + 1e-9, `${wheels} fits its seat`); near(w.position.y - c.R, -0.35, 1e-6, 'on the road'); near(w.position.z, a[2]);
      near(Math.abs(w.position.x) + c.W / 2, a[0] + s.width / 2, 1e-6, 'flush with the seat');
    });
    assert.ok(m.anchors.rearCore[2] <= 1.94); near(m.anchors.rearCore[1], 0.21); assert.deepEqual(m.anchors.wingMount, AT.mount_wing);
    m.update({ speed: 60, steer: 1, throttle: 1, suspension: 0.05, isAirborne: false, boost: 1, driftDir: 1, driftTier: 1, isLimpMode: false, time: 1 }, 1 / 60);
    m.root.updateMatrixWorld(true); m.root.traverse((o) => { for (const v of o.matrixWorld.elements) assert.ok(Number.isFinite(v)); });
    const pane = []; m.root.traverse((o) => { if (o.isMesh && o.material.userData.car && o.material !== m.material) pane.push(o); });
    assert.equal(pane.length, 1); assert.ok(pane[0].material.transparent); near(pane[0].material.opacity, 0.6); assert.equal(pane[0].material.userData.car, m.material.userData.car, 'one set of colours');
    m.dispose();
  }
  const ghost = buildCarModel(kit, { parts: { ...DEFAULT_PARTS, chassis: 'test_white' }, livery, glow: 0x9fe8ff, role: 'ghost' }); ghost.dispose();
  kit.dispose(); dropChassis('test_white'); assert.equal(adoptedChassis('test_white'), null);
});

test('a saved chassis that breaks the standard is rejected with the reason', () => {
  const fails = (change, re) => { const o = whiteCar(); change(o); const r = readChassis(o); assert.equal(r.chassis, null); assert.ok(r.issues.errors.some((e) => re.test(e)), r.issues.errors.join('; ')); };
  fails((o) => o.getObjectByName('mount_reactor').removeFromParent(), /mount_reactor is missing/);
  fails((o) => { o.getObjectByName('kit_cover').name = 'kit_hood'; }, /kit_hood is not in the standard/);
  fails((o) => { o.getObjectByName('mount_wheel_fl').position.x = 0.7; }, /left/);
  fails((o) => { o.getObjectByName('mount_wheel_fr').position.z += 0.05; }, /mirror/);
  fails((o) => { o.getObjectByName('mount_wheel_fr').userData.radius = 'big'; }, /radius must be/);
  fails((o) => o.add(box('stray', mat('ss_trim'), [1, 1, 1], [0, 0, 0])), /stray is in no piece/);
  fails((o) => o.traverse((n) => { if (n.isMesh) n.material.name = 'x'; }), /ss_paint/);
});

// ------------------------------------------------------------------------------------------------ saved wheels, reactors, wings
// Each file is saved away from the scene's origin: only the node's own origin counts.
const node = (name, pos = [0, 0, 0], data = {}) => { const o = new Object3D(); o.name = name; o.position.set(...pos); Object.assign(o.userData, data); return o; };
function wheelFile({ radius = 0.30, width = 0.24, fixed = true, props = true } = {}) {
  const root = new Group(), w = node('wheel', [3, 1, 0], props ? { radius, width } : {}), tyre = new Mesh(new CylinderGeometry(radius, radius, width, 24).rotateZ(Math.PI / 2), mat('ss_tyre')); tyre.name = 'tyre';
  w.add(tyre, box('spoke', mat('ss_rim'), [0.02, radius * 1.2, 0.04], [width / 2 - 0.02, 0, 0])); root.add(w);
  if (fixed) { const f = node('wheel_fixed', [3, 1, 0]); f.add(box('calliper', mat('ss_accent'), [0.05, 0.08, 0.15], [0, radius * 0.5, 0])); root.add(f); }
  return root;
}
function reactorFile({ width = 0.80, height = 0.26, depth = 0.30, tail = 0.12, nozzles = [[-0.2, 0.07], [0.2, 0.07]] } = {}) {
  const root = new Group(), r = node('reactor', [0, 2, 5], { width, height, depth });
  r.add(box('housing', mat('ss_trim'), [width, height, depth], [0, 0, -depth / 2]), box('pipe', mat('steel', { color: 0x888888, metalness: 1, roughness: 0.3 }), [0.5, 0.12, tail], [0, 0, tail / 2]));
  nozzles.forEach(([x, radius], i) => r.add(node('nozzle_' + i, [x, 0, tail], radius === null ? {} : { radius }))); root.add(r); return root;
}
function wingFile({ width = 0.60, length = 0.24, span = 1.5, flap = true } = {}) {
  const root = new Group(), w = node('wing', [-4, 0, 1], { width, length });
  w.add(box('plane', mat('ss_trim'), [span, 0.02, 0.25], [0, 0.22, 0.05]), box('stand_l', mat('ss_trim'), [0.03, 0.22, length], [-width / 2 + 0.015, 0.11, 0]), box('stand_r', mat('ss_trim'), [0.03, 0.22, length], [width / 2 - 0.015, 0.11, 0]));
  if (flap) { const f = node('flap', [0, 0.24, 0.14]); f.add(box('blade', mat('ss_paint'), [span, 0.01, 0.10], [0, 0, 0.05])); w.add(f); }
  root.add(w); return root;
}
const FILES = { wheels: wheelFile, reactor: reactorFile, wing: wingFile };
const extent = (o) => new Box3().setFromObject(o);

test('part files: a wheel, a reactor and a wing are read in their own space, with their sizes and markers', () => {
  assert.deepEqual(Object.keys(FILES), Object.keys(CAR_PART_NODES)); assert.equal(partKind(whiteCar()), 'chassis'); assert.equal(partKind(new Group()), null);
  for (const slot of Object.keys(FILES)) assert.equal(partKind(FILES[slot]()), slot);
  const w = readPart('wheels', wheelFile()); assert.deepEqual(w.issues.errors, []);
  near(w.part.R, 0.30); near(w.part.W, 0.24); w.part.spin.computeBoundingBox(); near(w.part.spin.boundingBox.max.y, 0.30, 1e-6, 'counted from the hub'); near(w.part.spin.boundingBox.min.x, -0.12, 1e-6);
  assert.ok(w.part.fixed && w.part.spin.attributes.aTint && w.part.spin.attributes.aSurf && w.part.spin.index);
  const bare = readPart('wheels', wheelFile({ fixed: false, props: false })).part; assert.equal(bare.fixed, null); near(bare.R, 0.30, 1e-6, 'measured'); near(bare.W, 0.24, 1e-6, 'measured');
  const r = readPart('reactor', reactorFile()); assert.deepEqual(r.issues.errors, []);
  near(r.part.exit, 0.12); assert.deepEqual([r.part.width, r.part.height, r.part.depth], [0.80, 0.26, 0.30]);
  assert.deepEqual(r.part.flames.map((f) => f.pos.map((v) => +v.toFixed(6))), [[-0.2, 0, 0.12], [0.2, 0, 0.12]]); assert.deepEqual(r.part.flames.map((f) => f.r), [0.07, 0.07]);
  assert.ok(r.issues.warnings.some((x) => /steel/.test(x)), 'a material outside the standard keeps its look and is named');
  const g = readPart('wing', wingFile()); assert.deepEqual(g.issues.errors, []);
  assert.deepEqual(g.part.flap.pos.map((v) => +v.toFixed(6)), [0, 0.24, 0.14]); near(g.part.box.max[2], 0.24, 1e-6, 'the flap counts'); near(g.part.box.max[0], 0.75); assert.equal(readPart('wing', wingFile({ flap: false })).part.flap, null);
});

test('part files: what breaks the standard is rejected or named', () => {
  const fails = (slot, change, re) => { const o = FILES[slot](); change(o); const r = readPart(slot, o); assert.equal(r.part, null); assert.ok(r.issues.errors.some((e) => re.test(e)), r.issues.errors.join('; ')); };
  const warns = (slot, o, re) => { const r = readPart(slot, o); assert.ok(r.part, r.issues.errors.join('; ')); assert.ok(r.issues.warnings.some((e) => re.test(e)), r.issues.warnings.join('; ')); };
  fails('wheels', (o) => { o.getObjectByName('wheel').name = 'tyre_group'; }, /node wheel is missing/);
  fails('wheels', (o) => { o.getObjectByName('wheel').userData.radius = -1; }, /radius must be/);
  fails('wheels', (o) => o.add(box('stray', mat('ss_rim'), [1, 1, 1], [0, 0, 0])), /stray is in no piece/);
  fails('reactor', (o) => { o.getObjectByName('nozzle_0').userData.radius = 'wide'; }, /radius must be/);
  fails('reactor', (o) => { for (let i = 2; i < 5; i++) o.getObjectByName('reactor').add(node('nozzle_' + i, [0, 0, 0.1], { radius: 0.05 })); }, /at most 4/);
  fails('wing', (o) => { const w = o.getObjectByName('wing'); for (const c of [...w.children]) if (c.isMesh) c.removeFromParent(); }, /no mesh of its own/);
  warns('wheels', (() => { const o = wheelFile(); o.getObjectByName('wheel').userData.radius = 0.25; return o; })(), /radius is saved as 0.25 but the mesh measures 0.300/);
  warns('wheels', (() => { const o = wheelFile(); o.getObjectByName('tyre').position.x = 0.1; return o; })(), /not centred/);
  warns('reactor', reactorFile({ nozzles: [] }), /no flame/); warns('reactor', reactorFile({ nozzles: [[0, null]] }), /has no radius/);
  assert.throws(() => readPart('chassis', whiteCar()), /no part files/);
});

test('part files: fitted on a saved chassis and on every generated one, scaled to the seats, mirrored, and the generated part stays behind GEN', () => {
  const ids = { wheels: 'mag_claws', reactor: 'overdrive_turbine', wing: 'tri_wing_downforce' }, livery = paintOf(DEFAULT_LOADOUT);
  assert.ok(adoptChassis('test_white', whiteCar()).chassis); for (const slot of Object.keys(ids)) assert.ok(adoptPart(slot, ids[slot], FILES[slot]()).part, slot);
  const kit = createCarKit({ quality: 'low' }), cue = { speed: 60, steer: 0, throttle: 0, suspension: 0, isAirborne: false, boost: 0, driftDir: 0, driftTier: 0, isLimpMode: false, time: 1 };
  for (const chassis of ['test_white', ...new Set(allBuilds().map((b) => b.chassis))]) {
    const m = buildCarModel(kit, { parts: { chassis, ...ids }, livery, glow: 0x9fe8ff }), ch = kit.chassis(chassis), M = ch.mounts;
    m.root.updateMatrixWorld(true);
    m.wheels.forEach((w, i) => {
      const c = m.corners[i], seat = ch.seats[i < 2 ? 'wheel_fr' : 'wheel_rr'], at = M[i < 2 ? 'wheel_fr' : 'wheel_rr'], b = extent(w.children[0]);
      near(c.R, seat.radius, 1e-9, `${chassis}: the wheel fills its seat`); near(c.W, seat.width, 1e-9); near(w.position.y - c.R, CAR_FOOTPRINT.road, 1e-6, 'on the road'); near(Math.abs(w.position.x), at[0], 1e-6);
      near(b.max.y - b.min.y, 2 * seat.radius, 1e-4, 'drawn at the seat\'s radius'); near(b.max.x - b.min.x, seat.width, 1e-4);
      assert.equal(w.children.length, 2, 'the fixed half is there');
    });
    // left and right wheels are mirror images with their faces outward
    const L = m.wheels[0].children[0].geometry, R = m.wheels[1].children[0].geometry; assert.notEqual(L, R); near(L.attributes.position.getX(5), -R.attributes.position.getX(5)); near(L.attributes.normal.getX(5), -R.attributes.normal.getX(5)); assert.equal(L.index.array[1], R.index.array[2]);
    // the reactor: on its mount, scaled to the seat, inside the footprint; a flame at each nozzle
    const seat = ch.seats.reactor, rs = Math.min(seat.width / 0.80, seat.height / 0.26), rc = m.anchors.rearCore;
    near(rc[2], Math.min(M.reactor[2], CAR_FOOTPRINT.tail - 0.01 - 0.12 * rs), 1e-6, `${chassis}: the reactor's place`); assert.equal(m.flames.length, 2);
    near(m.flames[1].position.x, 0.2 * rs, 1e-6); near(m.flames[1].position.z, rc[2] + 0.12 * rs, 1e-6); near(m.flames[1].userData.spec.r, 0.07 * rs, 1e-9);
    // the wing: on its mount, never stretched; the flap turns about its hinge
    const flap = []; m.body.traverse((o) => { if (o.isMesh && o.geometry === adoptedPart('wing', ids.wing).flap.geo) flap.push(o); });
    const k = Math.min(1, ch.seats.wing.width / 0.60, ch.seats.wing.length / 0.24); assert.equal(flap.length, 1); near(flap[0].scale.x, k); near(flap[0].position.y, M.wing[1] + 0.24 * k, 1e-6); near(flap[0].rotation.x, 0, 1e-9, 'at rest as it was saved');
    m.update(cue, 10); assert.ok(flap[0].rotation.x < -0.3, 'the air brake rises off the throttle');
    const gen = buildCarModel(kit, { parts: { chassis, ...ids }, livery, glow: 0x9fe8ff, partFiles: false }); assert.equal(gen.flames.length, 1, 'the generated turbine has one nozzle'); assert.notEqual(gen.info.triangles, m.info.triangles);
    const ghost = buildCarModel(kit, { parts: { chassis, ...ids }, livery, glow: 0x9fe8ff, role: 'ghost' });
    for (const x of [m, gen, ghost]) { x.root.updateMatrixWorld(true); x.root.traverse((o) => { for (const v of o.matrixWorld.elements) assert.ok(Number.isFinite(v)); }); x.dispose(); }
  }
  // a pad smaller than the wing's base shrinks it
  const small = whiteCar(); Object.assign(small.getObjectByName('mount_wing').userData, { width: 0.30, length: 0.24 }); assert.ok(adoptChassis('test_small', small).chassis);
  const s = buildCarModel(kit, { parts: { chassis: 'test_small', ...ids }, livery, glow: 0x9fe8ff }); let rear = null; s.body.traverse((o) => { if (o.isMesh && o.geometry === adoptedPart('wing', ids.wing).rear) rear = o; }); near(rear.scale.x, 0.5); s.dispose();
  // the parts that have no file are still the generated ones
  const other = buildCarModel(kit, { parts: { chassis: 'test_white', ...DEFAULT_PARTS, chassis: 'test_white' }, livery, glow: 0x9fe8ff }); assert.ok(other.info.triangles > 0); other.dispose();
  kit.dispose(); dropChassis('test_white'); dropChassis('test_small'); for (const slot of Object.keys(ids)) { dropPart(slot, ids[slot]); assert.equal(adoptedPart(slot, ids[slot]), null); }
});

// ------------------------------------------------------------------------------------------------ the shipped files
async function shipped(file) {
  const { bare } = withoutTextures(fs.readFileSync(new URL('../../public/cars/' + file, import.meta.url)));
  const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  return (await loader.parseAsync(bare.buffer.slice(bare.byteOffset, bare.byteOffset + bare.length), '')).scene;
}

test('every shipped chassis file passes the standard, and KITS lists exactly its pieces', async () => {
  assert.deepEqual(fs.readdirSync(new URL('../../public/cars/', import.meta.url)).sort(), carFiles().flatMap((f) => [f.file, f.far]).filter(Boolean).sort(), 'every file is in a table, and every table entry has its file');
  assert.ok(Object.keys(CHASSIS_FAR_FILES).every((id) => CHASSIS_FILES[id]), 'a reduced copy belongs to a chassis file');
  for (const slot of Object.keys(PART_FILES)) for (const [id, file] of Object.entries(PART_FILES[slot])) { assert.ok(allBuilds().some((b) => b[slot] === id), `${slot} ${id} is a part of the game`); const r = readPart(slot, await shipped(file)); assert.deepEqual(r.issues.errors, [], file); }
  for (const [id, file] of Object.entries(CHASSIS_FILES)) {
    const { chassis: c, issues } = readChassis(await shipped(file));
    assert.deepEqual(issues.errors, [], file);
    assert.deepEqual(Object.keys(c.pieces).filter((k) => k !== 'body').sort(), Object.keys(KITS[id]).sort(), `${id}: KITS and the file's kit_ nodes`);
    assert.deepEqual(Object.keys(c.mounts).sort(), [...CAR_MOUNT_IDS].sort(), `${id}: every marker`);
    let tris = 0; for (const g of [...Object.values(c.pieces), ...c.panes.map((p) => p.geo)]) { tris += g.index.count / 3; g.dispose(); }
    assert.ok(tris < 300000, `${id}: ${tris} triangles`);
    for (const m of ['wheel_fr', 'wheel_rr']) { assert.ok(c.seats[m].radius <= CAR_MOUNTS[m].seat.radius && c.seats[m].width <= CAR_MOUNTS[m].seat.width, `${id}: ${m} is no larger than the standard seat`); assert.ok(c.mounts[m][0] + c.seats[m].width / 2 < 1.0); }
  }
});

test('the white car: its file and its generated stand-in; pieces come off; the default build is its reference look', async () => {
  const id = 'interceptor_v8'; assert.ok(adoptChassis(id, await shipped(CHASSIS_FILES[id])).chassis);
  const kit = createCarKit({ quality: 'high' }), req = (more) => ({ parts: DEFAULT_PARTS, livery: paintOf(DEFAULT_LOADOUT), glow: 0x9fe8ff, ...more });
  const file = buildCarModel(kit, req()), gen = buildCarModel(kit, req({ partFiles: false })), bare = buildCarModel(kit, req({ pieces: { splitter: 'none', skirts: 'none', diffuser: 'none', scoop: 'none', cover: 'none', vents: 'none' } }));
  assert.ok(file.info.triangles > 250000); assert.ok(gen.info.triangles < 42000, 'the generated Interceptor is still there'); assert.equal(kit.chassis(id + GEN).file, null);
  const off = file.info.triangles - bare.info.triangles; assert.ok(off > 26000 && off < 27000, `splitter, skirts, diffuser and scoop came off (${off} triangles); cover and vents stayed`);
  assert.ok(file.info.meshes <= 24, `${file.info.meshes} draw calls`);
  assert.equal(file.corners[0].arm, null); assert.ok(gen.corners[0].arm);
  const p = paintOf(DEFAULT_LOADOUT); assert.deepEqual([p.primary, p.secondary, p.accent, p.metalness], [0xe9ebee, 0x15171a, 0x12b5a6, 0.10]);
  for (const m of [file, gen, bare]) m.dispose(); kit.dispose(); dropChassis(id);
});

test('the white car\'s reduced copy: the same pieces and markers; full near the camera, the copy far away and on LOW', async () => {
  const id = 'interceptor_v8', far = () => shipped(CHASSIS_FAR_FILES[id]);
  assert.equal(adoptChassisFar(id, await far()).ok, false, 'not before its chassis');
  assert.ok(adoptChassis(id, await shipped(CHASSIS_FILES[id])).chassis);
  const moved = await far(); moved.getObjectByName('mount_wing').position.y += 0.05; assert.match(adoptChassisFar(id, moved).issues.errors.join(), /mount_wing|wing is not where/);
  const fewer = await far(); fewer.getObjectByName('kit_scoop').removeFromParent(); assert.match(adoptChassisFar(id, fewer).issues.errors.join(), /same pieces/); assert.equal(adoptedChassis(id).far, null);
  const r = adoptChassisFar(id, await far()); assert.deepEqual(r.issues.errors, []); assert.ok(r.ok);
  const kit = createCarKit({ quality: 'high' }), req = (more) => ({ parts: DEFAULT_PARTS, livery: paintOf(DEFAULT_LOADOUT), glow: 0x9fe8ff, ...more });
  const full = buildCarModel(kit, req()), swap = buildCarModel(kit, req({ detail: 'swap', role: 'rival' })), low = buildCarModel(kit, req({ detail: 'far' })), ghost = buildCarModel(kit, req({ detail: 'swap', role: 'ghost' }));
  const gen = buildCarModel(kit, req({ detail: 'swap', partFiles: false })), bare = buildCarModel(kit, req({ detail: 'far', pieces: { splitter: 'none', skirts: 'none', diffuser: 'none', scoop: 'none' } }));
  assert.deepEqual([full.detail, swap.detail, low.detail, gen.detail], ['full', 'swap', 'far', 'full'], 'a chassis without a copy is drawn in full');
  assert.equal(full.lod, null); assert.equal(low.lod, null); assert.equal(swap.info.triangles, full.info.triangles); assert.equal(swap.info.meshes, full.info.meshes);
  assert.equal(swap.farInfo.triangles, low.info.triangles); assert.equal(full.farInfo, null); assert.ok(low.info.triangles < full.info.triangles / 2.5, `${low.info.triangles} of ${full.info.triangles}`); assert.equal(low.info.meshes, full.info.meshes);
  assert.ok(low.info.triangles - bare.info.triangles > 14000, 'the kit pieces come off the copy as well');
  // three's LOD picks the level for the camera that draws
  const cam = new PerspectiveCamera(), levels = swap.lod.levels.map((l) => l.object), see = (z) => { cam.position.set(0, 2, z); cam.updateMatrixWorld(true); swap.root.updateMatrixWorld(true); swap.lod.update(cam); return levels.map((o) => o.visible); };
  assert.equal(levels.length, 2); assert.deepEqual(see(6), [true, false]); assert.deepEqual(see(FAR.distance + 3), [false, true]);
  assert.deepEqual(see(FAR.distance * (1 - FAR.hysteresis / 2)), [false, true], 'coming back, the copy stays a little longer'); assert.deepEqual(see(FAR.distance * (1 - FAR.hysteresis) - 1), [true, false]);
  // both levels carry the car's colours and its see-through glass
  for (const lv of levels) { const ms = []; lv.traverse((o) => { if (o.isMesh) ms.push(o); }); assert.equal(ms.length, 2); assert.equal(ms[0].material, swap.material); assert.ok(ms[1].material.transparent); assert.equal(ms[1].material.userData.car, swap.material.userData.car); }
  assert.deepEqual([fileDetail('HIGH', 'player'), fileDetail('MEDIUM', 'player'), fileDetail('LOW', 'player'), fileDetail('HIGH', 'rival'), fileDetail('MEDIUM', 'rival'), fileDetail('LOW', 'rival'), fileDetail('HIGH', 'ghost')], ['full', 'full', 'far', 'swap', 'swap', 'far', 'swap']);
  for (const m of [full, swap, low, ghost, gen, bare]) m.dispose(); kit.dispose(); dropChassis(id); assert.equal(adoptedChassis(id), null);
});
