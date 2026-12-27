// jetAssembler.js: a jet (a ShipModel) from a jet build. The built-in jet stands in for every part that has no model
// file; the files here are built in memory (scripts/lib/testJets.mjs): no jet has been modelled yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Vector3, Object3D } from 'three';
import { JET_FOOTPRINT, JET_FIT_SLACK, JET_PART_NONE } from '../../src/contracts.js';
import { createJetPartKit, assembleJet, stockJetPaint, BARE_FLAME, FLAME_LENGTH } from '../../src/garage/jetAssembler.js';
import { adoptAirframe, adoptAirframeFar, adoptedAirframe, dropAirframe, adoptJetPart, adoptJetPartFar, adoptedJetPart, dropJetPart } from '../../src/garage/jetStandard.js';
import { DEFAULT_JET_PARTS } from '../../src/garage/jetParts.js';
import { DEFAULT_JET_LOADOUT, jetPaintOf } from '../../src/garage/jetLoadouts.js';
import { LIVERIES } from '../../src/garage/loadouts.js';
import { createJetKit, buildJetModel, hotWhite, JET } from '../../src/render/jetRig.js';
import { testAirframe, testWing, testNozzle, testFin } from '../lib/testJets.mjs';

const DEG = Math.PI / 180, near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const close = (a, b, tol = 1e-4, msg) => { assert.equal(a.length, b.length, msg); for (let i = 0; i < a.length; i++) assert.ok(near(a[i], b[i], tol), `${msg || 'value'} ${i}: ${a[i]} is not ${b[i]}`); };
/** The box of everything a model draws but its flames, in model space; `only` narrows it to some meshes. */
function bounds(m, only = () => true) {
  m.root.updateMatrixWorld(true);
  const b = new Box3(), v = new Vector3();
  m.root.traverse((o) => { if (!o.isMesh || o.userData.effect || !only(o)) return; const p = o.geometry.attributes.position; for (let i = 0; i < p.count; i++) b.expandByPoint(v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld)); });
  return b;
}
const CUE = { speed: 60, steer: 0, throttle: 1, boost: 0, overdrive: false, pitchIn: 0, roll: 0, isLimpMode: false, time: 0 };
const fly = (m, cue, seconds = 1) => { for (let i = 0; i < Math.round(seconds * 60); i++) m.update({ ...CUE, ...cue, time: i / 60 }, 1 / 60); };
const paint = (m) => m.material.userData.car.uPaintA.value.getHex();
/** Adopts a set of test files for one test and gives the ids back; `done()` drops them. */
function files(spec) {
  const ids = {};
  for (const [slot, [id, scene]] of Object.entries(spec)) {
    const r = slot === 'airframe' ? adoptAirframe(id, scene) : adoptJetPart(slot, id, scene);
    assert.deepEqual(r.issues.errors, [], `${slot} ${id}`); ids[slot] = id;
  }
  return { ids, done() { for (const [slot, id] of Object.entries(ids)) if (slot === 'airframe') dropAirframe(id); else dropJetPart(slot, id); } };
}

test('the built-in jet from the standard\'s four parts is the built-in jet', () => {
  for (const quality of ['high', 'low']) {
    const old = createJetKit({ quality }), kit = createJetPartKit({ quality });
    const a = buildJetModel(old, { role: 'player' }), b = assembleJet(kit, { parts: DEFAULT_JET_PARTS, livery: stockJetPaint(0xc9ced6), glow: 0x22e0ff, role: 'player' });
    const A = bounds(a), B = bounds(b);
    close(B.min.toArray(), A.min.toArray(), 2e-3, quality + ' box min'); close(B.max.toArray(), A.max.toArray(), 2e-3, quality + ' box max');
    assert.equal(b.info.triangles, a.info.triangles); assert.equal(b.info.meshes, a.info.meshes + 2, 'each fin is a part of its own');
    assert.equal(b.flames.length, 2); assert.deepEqual(b.wheels, []); assert.deepEqual(b.glowMaterials, []); assert.equal(b.bodyMaterials.length, 1); assert.equal(b.detail, 'full');
    close(b.eye.toArray(), a.eye.toArray()); close(b.anchors.nozzle.flat(), a.anchors.nozzle.flat(), 1e-3, 'exits');
    for (let i = 0; i < 2; i++) close(b.tips[i].toArray(), a.tips[i].toArray(), 1e-3, 'tip at rest');
    // the same flight moves the same things as far
    for (const m of [a, b]) fly(m, { throttle: 0.2, boost: 0.5, overdrive: true, pitchIn: 1, steer: 0.5 });
    assert.ok(a.state.sweep > 0.1 && near(b.state.sweep, a.state.sweep)); close(b.state.noz, a.state.noz); assert.ok(near(b.state.brake, a.state.brake) && near(b.state.flame, a.state.flame));
    assert.ok(near(b.panels[0].rotation.y, a.panels[0].rotation.y) && near(b.panels[1].rotation.y, a.panels[1].rotation.y) && near(b.airbrake.rotation.x, a.airbrake.rotation.x, 1e-4));
    for (let i = 0; i < 2; i++) { close(b.tips[i].toArray(), a.tips[i].toArray(), 1e-3, 'tip swept'); assert.ok(near(b.nozzles[i].rotation.x, a.nozzles[i].rotation.x)); close(b.flames[i].scale.toArray(), a.flames[i].scale.toArray(), 1e-6, 'flame'); }
    assert.equal(b.flames[0].material.uniforms.uColor.value.getHex(), a.flames[0].material.uniforms.uColor.value.getHex());
    assert.equal(paint(b), paint(a));
    a.dispose(); b.dispose(); old.dispose(); kit.dispose();
  }
});

test('one nozzle and one flame per engine, each scaled to its engine face; a nozzle never reaches past the tail', () => {
  const f = files({
    airframe: ['t_three', testAirframe({ engines: [[-0.6, 0, 2.2], [0, 0.1, 2.2], [0.6, 0, 2.2]], shape: 'rect', radius: 0.3 })],
    nozzle: ['t_slot', testNozzle({ radius: 0.2, length: 0.5, shape: 'rect', width: 0.6, flame: { width: 0.5, height: 0.3 } })],
  });
  const kit = createJetPartKit({ quality: 'low' }), m = assembleJet(kit, { parts: { ...DEFAULT_JET_PARTS, ...f.ids }, role: 'player' }), k = 0.3 / 0.2;
  assert.equal(m.nozzles.length, 3); assert.equal(m.flames.length, 3);
  for (const t of m.nozzles) { const [shell, flame] = t.children; assert.ok(near(shell.scale.x, k) && shell.scale.x === shell.scale.z); assert.equal(flame, m.flames[m.nozzles.indexOf(t)]); }
  // the flame of a rectangular nozzle is as wide as its marker says, times the nozzle's scale
  const sp = m.flames[0].userData.spec, r = 0.15 * k;
  close([sp.rx, sp.ry, sp.len], [r * (0.5 / 0.3), r, Math.min(FLAME_LENGTH.max, Math.max(FLAME_LENGTH.min, r / JET.FLAME.r))], 1e-6, 'flame spec');
  fly(m, { throttle: 1 }); close(m.flames[1].scale.toArray(), [sp.rx, sp.ry, m.state.flame * sp.len], 1e-6, 'flame scale'); assert.equal(m.flames[1].visible, true);
  // 2.2 + 0.5 x 1.5 would end at 2.95: each nozzle goes forward into its engine
  const tail = JET_FOOTPRINT.tail + JET_FIT_SLACK;
  for (const e of m.anchors.nozzle) assert.ok(near(e[2], tail), 'the exit is at the end of the jet\'s box');
  assert.ok(bounds(m).max.z <= tail + 1e-6);
  close(m.anchors.nozzle.map((e) => e[0]), [-0.6, 0, 0.6]); assert.ok(near(m.anchors.nozzle[1][1], 0.1));
  // a rectangular nozzle is fixed unless its file says otherwise
  fly(m, { pitchIn: 1, steer: 1 }); assert.deepEqual(m.nozzles.map((t) => t.rotation.x), [0, 0, 0]);
  m.dispose(); f.done();

  // a single engine on the centre line: it tilts for pitch, and has no part in a roll
  const g = files({ airframe: ['t_one', testAirframe({ engines: [[0, 0, 2.0]], radius: 0.25 })], nozzle: ['t_round', testNozzle({ radius: 0.25, length: 0.4, flame: { radius: 0.2 }, gimbal: 10 })] });
  const one = assembleJet(kit, { parts: { ...DEFAULT_JET_PARTS, ...g.ids }, role: 'player' });
  assert.equal(one.flames.length, 1); close(one.anchors.nozzle[0], [0, 0, 2.4]);
  fly(one, { steer: 1 }); assert.equal(one.nozzles[0].rotation.x, 0);
  fly(one, { pitchIn: 1 }, 3); assert.ok(one.nozzles[0].rotation.x < -5 * DEG && one.nozzles[0].rotation.x >= -10 * DEG - 1e-9, 'within the gimbal its file gives');
  // no nozzle fitted: a bare engine still burns
  const bare = assembleJet(kit, { parts: { ...DEFAULT_JET_PARTS, airframe: 't_one', nozzle: JET_PART_NONE }, role: 'player' });
  assert.equal(bare.flames.length, 1); assert.equal(bare.nozzles[0].children.length, 1); assert.ok(near(bare.flames[0].userData.spec.rx, BARE_FLAME * 0.25)); close(bare.anchors.nozzle[0], [0, 0, 2.0]);
  assert.equal(bare.info.meshes, one.info.meshes - 1);
  one.dispose(); bare.dispose(); g.done(); kit.dispose();
});

test('a wing is scaled to the wing face and kept inside the half span; the right wing is the mirror image', () => {
  const f = files({ airframe: ['t_frame', testAirframe()], wings: ['t_long', testWing({ chord: 1.0, reach: 3.0 })] });      // face: chord 2.0 at x = -0.8
  adoptJetPart('wings', 't_short', testWing({ chord: 1.6, reach: 1.2 })); adoptJetPart('wings', 't_swing', testWing({ chord: 2.0, reach: 1.0, sweep: 20, pivot: [-0.1, 0, 0.2], tip: [-0.95, 0, 0.3] }));
  const kit = createJetPartKit({ quality: 'low' }), build = (wings) => assembleJet(kit, { parts: { ...DEFAULT_JET_PARTS, airframe: 't_frame', wings }, role: 'player' });
  const isWing = (m) => (o) => m.panels.includes(o.parent), span = JET_FOOTPRINT.halfSpan + JET_FIT_SLACK;
  // chord 1.0 on a face of 2.0 would double it to a reach of 6: held at the half span
  const long = build('t_long'), L = bounds(long, isWing(long));
  assert.ok(near(L.min.x, -span, 1e-5) && near(L.max.x, span, 1e-5)); assert.ok(near(long.panels[0].parent.scale.x, (span - 0.8) / 3.0));
  // chord 1.6 on a face of 2.0: scaled by 1.25, the wing's root on the face
  const short = build('t_short'), S = bounds(short, isWing(short));
  assert.ok(near(short.panels[0].parent.scale.x, 1.25)); assert.ok(near(S.min.x, -0.8 - 1.5, 1e-5) && near(S.max.x, 0.8 + 1.5, 1e-5) && near(S.max.z - S.min.z, 2.0, 1e-5) && near((S.max.z + S.min.z) / 2, 0.5, 1e-5));
  close(short.tips[0].toArray(), [-2.3, 0, 0.5], 1e-6, 'left tip'); close(short.tips[1].toArray(), [2.3, 0, 0.5], 1e-6, 'right tip');
  const [lw, rw] = short.panels.map((p) => bounds(short, (o) => o.parent === p));
  assert.ok(lw.max.x <= -0.8 + 1e-6 && rw.min.x >= 0.8 - 1e-6 && near(lw.min.x, -rw.max.x, 1e-6), 'one wing each side');
  assert.notEqual(short.panels[0].children[0].geometry, short.panels[1].children[0].geometry);
  // a wing without a pivot does not swing
  fly(short, { overdrive: true }, 2); assert.equal(short.state.sweep, 0); assert.equal(short.panels[0].rotation.y, 0);
  // a wing with one swings about it, one way on the left and the other on the right; the tips follow, with nothing allocated
  const swing = build('t_swing'), tips = swing.tips, marks = swing.panels.map((p, i) => { const o = new Object3D(); o.position.set((i ? 1 : -1) * 0.85, 0, 0.1); p.add(o); return o; }), v = new Vector3();
  const check = (msg) => { swing.root.updateMatrixWorld(true); for (let i = 0; i < 2; i++) close(swing.tips[i].toArray(), marks[i].getWorldPosition(v).toArray(), 1e-6, msg); };
  check('tip at rest'); close(swing.tips[0].toArray(), [-1.75, 0, 0.8], 1e-6, 'tip at rest, in numbers');
  fly(swing, { overdrive: true }, 3);
  assert.ok(near(swing.panels[0].rotation.y, 20 * DEG) && near(swing.panels[1].rotation.y, -20 * DEG)); check('tip swept');
  assert.ok(swing.tips[0].z > 0.8 && near(swing.tips[0].x, -swing.tips[1].x) && swing.tips === tips && swing.tips[0] === tips[0]);
  fly(swing, { overdrive: false }, 3); assert.equal(swing.state.sweep, 0); check('tip back');
  // no wings: the slot left empty, or an airframe without a wing face
  const none = build(JET_PART_NONE); assert.equal(none.tips, null); assert.deepEqual(none.panels, []); assert.equal(none.info.meshes, short.info.meshes - 2); fly(none, { overdrive: true });
  adoptAirframe('t_blended', testAirframe({ wing: null }));
  const blended = assembleJet(kit, { parts: { ...DEFAULT_JET_PARTS, airframe: 't_blended', wings: 't_short' }, role: 'player' }); assert.equal(blended.tips, null);
  for (const m of [long, short, swing, none, blended]) m.dispose();
  f.done(); dropJetPart('wings', 't_short'); dropJetPart('wings', 't_swing'); dropAirframe('t_blended'); kit.dispose();
});

test('a fin is scaled to its base and kept under the top of the envelope; it stands as its mount stands', () => {
  const f = files({ airframe: ['t_fins', testAirframe({ fins: 'both', lean: 15 })], fins: ['t_tall', testFin({ chord: 0.45, height: 2.0 })] });      // pair: chord 0.9 at (-0.5, 0.4, 1.7); single: chord 1.1
  adoptJetPart('fins', 't_low', testFin({ chord: 0.8, height: 0.4 }));
  const kit = createJetPartKit({ quality: 'low' }), build = (fins, airframe = 't_fins') => assembleJet(kit, { parts: { ...DEFAULT_JET_PARTS, airframe, wings: JET_PART_NONE, fins }, role: 'player' });
  const finsOf = (m) => m.frame.children.filter((g) => !g.isMesh && g.children.length === 1 && g.children[0].isMesh && Math.abs(g.position.z - 1.7) < 1e-6 && g.position.y === 0.4);
  const top = JET_FOOTPRINT.top + JET_FIT_SLACK;
  // chord 0.45 on a base of 0.9 would double it to 4 m: held under the top
  const tall = build('t_tall'), seats = finsOf(tall);
  assert.equal(seats.length, 3, 'a pair and one on the centre line');
  assert.deepEqual(seats.map((g) => Math.sign(g.position.x)), [-1, 1, 0]);
  assert.ok(near(seats[0].scale.x, (top - 0.4) / (2.0 * Math.cos(15 * DEG)), 1e-6) && near(seats[2].scale.x, (top - 0.4) / 2.0, 1e-6));
  assert.ok(bounds(tall, (o) => seats.includes(o.parent)).max.y <= top + 0.01);
  // each fin of the pair leans outward; the middle one stands straight
  const tips = seats.map((g) => bounds(tall, (o) => o.parent === g)).map((b) => (b.min.x + b.max.x) / 2);
  assert.ok(tips[0] < -0.5 - 0.05 && near(tips[0], -tips[1], 1e-6) && near(tips[2], 0, 1e-6));
  assert.equal(seats[0].children[0].geometry, seats[2].children[0].geometry, 'the single fin is the left fin');
  assert.notEqual(seats[0].children[0].geometry, seats[1].children[0].geometry);
  // a short fin is scaled by its base alone
  const low = build('t_low'), ls = finsOf(low);
  assert.ok(near(ls[0].scale.x, 0.9 / 0.8) && near(ls[2].scale.x, 1.1 / 0.8));
  const none = build(JET_PART_NONE); assert.equal(finsOf(none).length, 0); assert.equal(none.info.meshes, low.info.meshes - 3);
  adoptAirframe('t_finless', testAirframe({ fins: 'none' })); assert.equal(finsOf(build('t_low', 't_finless')).length, 0);
  for (const m of [tall, low, none]) m.dispose();
  f.done(); dropJetPart('fins', 't_low'); dropAirframe('t_finless'); kit.dispose();
});

test('body pieces come off, a part without its file is the built-in one, and far jets are drawn from the reduced copies', () => {
  const f = files({ airframe: ['t_kit', testAirframe({ kit: ['nose', 'foreplanes', 'belly', 'airbrake'] })], wings: ['t_w', testWing()], nozzle: ['t_n', testNozzle({ radius: 0.3, length: 0.2, flame: { radius: 0.2 } })], fins: ['t_f', testFin({ height: 0.4 })] });
  const kit = createJetPartKit({ quality: 'low' }), parts = { ...f.ids }, build = (more = {}) => assembleJet(kit, { parts, role: 'player', ...more });
  const all = build(), skin = (m) => m.frame.children[0].geometry;
  assert.ok(all.airbrake && near(all.airbrake.position.z, 0.6)); assert.equal(all.frame.children[1].material.transparent, true, 'the canopy is see-through');
  assert.equal(all.frame.children[1].material.opacity, 0.4); assert.equal(all.material.normalMap, null, 'the panel lines are the built-in airframe\'s');
  // the air brake opens about its hinge as the thrust comes back
  fly(all, { throttle: 0 }, 3); assert.ok(near(all.airbrake.rotation.x, -50 * DEG, 1e-3)); fly(all, { throttle: 0, airBrake: 0 }, 3); assert.ok(near(all.airbrake.rotation.x, 0, 1e-3), 'coasting: no thrust, brake shut');
  fly(all, { throttle: 0, airBrake: 1 }, 3); assert.ok(near(all.airbrake.rotation.x, -50 * DEG, 1e-3)); fly(all, { throttle: 1 }, 3); assert.ok(near(all.airbrake.rotation.x, 0, 1e-3));
  // foreplanes and belly pieces can be left off; the nose cannot; an unknown choice is the airframe's own piece
  const bare = build({ pieces: { foreplanes: 'none', belly: 'none', nose: 'none', airbrake: 'none' } });
  assert.ok(skin(bare).index.count < skin(all).index.count); assert.ok(bare.airbrake, 'the air brake stays');
  const B = bounds(bare, (o) => o === bare.frame.children[0]), A = bounds(all, (o) => o === all.frame.children[0]);
  assert.ok(near(A.max.x, 1.25, 1e-5) && near(B.max.x, 0.84, 1e-5) && near(A.min.y, -0.4, 1e-5) && near(B.min.y, -0.3, 1e-5) && near(B.min.z, -2.9, 1e-5));
  assert.equal(skin(build({ pieces: { foreplanes: 'chrome' } })), skin(all)); assert.equal(skin(build()), skin(all), 'one geometry per choice of pieces');
  assert.equal(skin(build({ pieces: { foreplanes: 'none' } })).index.count, skin(all).index.count - 2 * 36);
  // an id with no file, and every part when partFiles is false, is the built-in jet's
  const stock = assembleJet(kit, { parts: DEFAULT_JET_PARTS, role: 'player' });
  assert.deepEqual(build({ partFiles: false }).info, stock.info); assert.deepEqual(assembleJet(kit, { parts: { airframe: 'nobody', wings: 'x', nozzle: 'y', fins: 'z' }, role: 'player' }).info, stock.info);
  assert.deepEqual(assembleJet(kit, { role: 'player' }).info, stock.info, 'no parts named: the default jet');
  assert.ok(stock.material.normalMap === kit.normalMap);
  // far: only where a reduced copy has been adopted
  assert.equal(build({ detail: 'far' }).frame.children[0].geometry, skin(all)); assert.equal(build({ detail: 'far' }).detail, 'far');
  assert.equal(adoptAirframeFar('t_kit', testAirframe({ kit: ['nose', 'foreplanes', 'belly', 'airbrake'] })).ok, true);
  assert.equal(adoptJetPartFar('wings', 't_w', testWing()).ok, true); assert.equal(adoptJetPartFar('nozzle', 't_n', testNozzle({ radius: 0.3, length: 0.2, flame: { radius: 0.2 } })).ok, true);
  const kit2 = createJetPartKit({ quality: 'low' }), near2 = assembleJet(kit2, { parts, role: 'rival' }), far = assembleJet(kit2, { parts, role: 'rival', detail: 'far', pieces: { belly: 'none' } });
  assert.notEqual(skin(far), skin(near2)); assert.equal(far.airbrake.geometry, adoptedAirframe('t_kit').far.brake.geo); assert.equal(near2.airbrake.geometry, adoptedAirframe('t_kit').brake.geo);
  assert.equal(far.panels[0].children[0].geometry, adoptedJetPart('wings', 't_w').far.geo); assert.equal(near2.panels[0].children[0].geometry, adoptedJetPart('wings', 't_w').geo);
  assert.equal(far.nozzles[0].children[0].geometry, adoptedJetPart('nozzle', 't_n').far.geo);
  assert.equal(far.info.meshes, near2.info.meshes); assert.equal(far.info.triangles, near2.info.triangles - 12, 'the same jet, less its belly piece');
  f.done(); kit.dispose(); kit2.dispose();
});

test('paint, glow and flame colour; a ghost; materials are recycled and a kit builds each geometry once', () => {
  const kit = createJetPartKit({ quality: 'high' }), env = { isTexture: true };
  const mine = { ...DEFAULT_JET_LOADOUT, liveryId: 'racing_red' };
  const m = assembleJet(kit, { parts: mine.parts, pieces: mine.kit, livery: jetPaintOf(mine), glow: 0x9fe8ff, role: 'player', envMap: env, envMapIntensity: 0.7 });
  assert.equal(paint(m), LIVERIES.racing_red.primary); assert.equal(m.material.envMap, env); assert.equal(m.material.envMapIntensity, 0.7);
  // the flames follow the glow colour until the build has a flame colour of its own
  assert.equal(m.state.flameHex, hotWhite(0x9fe8ff)); m.setGlow(0xffb347); assert.equal(m.state.flameHex, hotWhite(0xffb347));
  m.setTrail(0x9dff6a); m.setGlow(0x4aa8ff); assert.equal(m.state.flameHex, hotWhite(0x9dff6a)); assert.equal(m.state.glow, 0x4aa8ff);
  m.setTrail(null); assert.equal(m.state.flameHex, hotWhite(0x4aa8ff));
  const own = assembleJet(kit, { parts: mine.parts, glow: 0x9fe8ff, trail: 0xff5a3c, role: 'rival' }); own.setGlow(0xffffff); assert.equal(own.state.flameHex, hotWhite(0xff5a3c));
  assert.equal(paint(own), 0xc9ced6, 'no livery: the built-in jet\'s silver'); assert.equal(own.material.envMap, null);
  m.setLivery({ primary: 0x123456 }); assert.equal(paint(m), 0x123456); m.setLivery(jetPaintOf({ ...mine, liveryId: 'cobalt_blue' })); assert.equal(paint(m), LIVERIES.cobalt_blue.primary);
  // a flame flickers in Limp Mode
  const seen = new Set(); for (let i = 0; i < 30; i++) { m.update({ ...CUE, isLimpMode: true, time: i / 60 }, 1 / 60); seen.add(m.flames[0].visible); } assert.equal(seen.size, 2);
  // a ghost: one flat material, no flames, the same shape
  const ghost = assembleJet(kit, { parts: mine.parts, glow: 0x9fe8ff, role: 'ghost' });
  assert.deepEqual(ghost.flames, []); assert.deepEqual(ghost.bodyMaterials, []); assert.equal(ghost.info.meshes, m.info.meshes - 2); assert.notEqual(ghost.material, m.material);
  assert.equal(ghost.anchors.nozzle.length, 2); ghost.setGlow(0xff0000); ghost.setLivery({ primary: 1 }); fly(ghost, { overdrive: true });
  ghost.root.traverse((o) => { if (o.isMesh) assert.equal(o.material, ghost.material); });
  // recycling
  const geos = kit.stats().geometries, lit = [m.material, own.material];
  assert.equal(kit.stats().materials, 0);
  for (const x of [m, own, ghost]) { x.dispose(); x.dispose(); }
  assert.equal(kit.stats().materials, 2 + 1 + 4, 'two lit materials, the ghost\'s and four flames wait in the kit');
  const again = assembleJet(kit, { parts: mine.parts, livery: jetPaintOf(mine), glow: 0x9fe8ff, role: 'player' });
  assert.ok(lit.includes(again.material)); assert.equal(paint(again), LIVERIES.racing_red.primary); assert.equal(again.material.envMap, null, 'a recycled material does not keep the last reflection map');
  assert.equal(kit.stats().geometries, geos, 'the same jet again: no new geometry'); assert.equal(kit.stats().materials, 4);
  assert.equal(again.frame.children[0].geometry, m.frame.children[0].geometry);
  // a model disposed after its kit frees its materials itself
  kit.dispose(); again.dispose(); assert.equal(kit.stats().materials, 0);
});
