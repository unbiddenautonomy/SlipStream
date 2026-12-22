// The car customization standard (contract set 8): the look slots, the body kit, the mounts, and a chassis read from a
// saved model file. The file is made here, with the numbers of the first modelled car.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, Object3D, Mesh, BoxGeometry, MeshStandardMaterial, Color, Float32BufferAttribute } from 'three';
import { CAR_MOUNTS, CAR_MOUNT_IDS, CAR_LOOK_SLOTS, CAR_KIT_SLOTS, CAR_MATERIALS, carMaterialRole } from '../../src/contracts.js';
import { createCarKit, buildCarModel } from '../../src/garage/carAssembler.js';
import { MATERIAL_SURFACE, SURF, createCarMaterial, setLivery } from '../../src/garage/carMaterial.js';
import { DEFAULT_PARTS, KITS, KIT_LABEL, allBuilds, kitOptions, sanitizeKit } from '../../src/garage/carParts.js';
import { DEFAULT_LOADOUT, DEFAULT_LOOK, LIVERIES, GLOWS, LOOKS, LOOK_LABEL, liveryOf, glowOf, paintOf, trailOf, sanitizeLook, sanitizeLoadout, sameLoadout, rivalLoadouts } from '../../src/garage/loadouts.js';
import { readChassis, adoptChassis, adoptedChassis, dropChassis } from '../../src/garage/partStandard.js';
import { CHASSIS_FILES } from '../../src/garage/chassisFiles.js';
import { usesFile } from '../../src/garage/garageHooks.js';
import { GEN } from '../../src/garage/carAssembler.js';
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

// ------------------------------------------------------------------------------------------------ the shipped files
async function shipped(file) {
  const { bare } = withoutTextures(fs.readFileSync(new URL('../../public/cars/' + file, import.meta.url)));
  const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  return (await loader.parseAsync(bare.buffer.slice(bare.byteOffset, bare.byteOffset + bare.length), '')).scene;
}

test('every shipped chassis file passes the standard, and KITS lists exactly its pieces', async () => {
  assert.deepEqual(fs.readdirSync(new URL('../../public/cars/', import.meta.url)).sort(), Object.values(CHASSIS_FILES).sort(), 'every file is a chassis of the table');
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

test('the white car: the player gets the file, rivals its stand-in; pieces come off; the default build is its reference look', async () => {
  const id = 'interceptor_v8'; assert.ok(adoptChassis(id, await shipped(CHASSIS_FILES[id])).chassis);
  const kit = createCarKit({ quality: 'high' }), req = (more) => ({ parts: DEFAULT_PARTS, livery: paintOf(DEFAULT_LOADOUT), glow: 0x9fe8ff, ...more });
  const file = buildCarModel(kit, req()), gen = buildCarModel(kit, req({ fileChassis: false })), bare = buildCarModel(kit, req({ pieces: { splitter: 'none', skirts: 'none', diffuser: 'none', scoop: 'none', cover: 'none', vents: 'none' } }));
  assert.ok(file.info.triangles > 250000); assert.ok(gen.info.triangles < 42000, 'the generated Interceptor is still there'); assert.equal(kit.chassis(id + GEN).file, null);
  const off = file.info.triangles - bare.info.triangles; assert.ok(off > 26000 && off < 27000, `splitter, skirts, diffuser and scoop came off (${off} triangles); cover and vents stayed`);
  assert.ok(file.info.meshes <= 24, `${file.info.meshes} draw calls`);
  assert.equal(file.corners[0].arm, null); assert.ok(gen.corners[0].arm);
  assert.deepEqual([usesFile('HIGH', 'player'), usesFile('MEDIUM', 'player'), usesFile('LOW', 'player'), usesFile('HIGH', 'rival'), usesFile('HIGH', 'ghost'), usesFile('MEDIUM', 'ghost')], [true, true, false, false, true, false]);
  const p = paintOf(DEFAULT_LOADOUT); assert.deepEqual([p.primary, p.secondary, p.accent, p.metalness], [0xe9ebee, 0x15171a, 0x12b5a6, 0.10]);
  for (const m of [file, gen, bare]) m.dispose(); kit.dispose(); dropChassis(id);
});
