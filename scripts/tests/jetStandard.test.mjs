// jetStandard.js: reading a jet's model files (contract set 11) into the records the jet assembler builds from. The
// rules are tested on files built in memory (scripts/lib/testJets.mjs); the last test reads the files in public/jets/.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTRACT_VERSION, STORAGE_KEYS, JET_PART_SLOTS, JET_KIT_SLOTS, JET_KIT_REMOVABLE, JET_LOOK_SLOTS, CAR_LOOK_SLOTS, JET_MOUNTS, JET_PART_NODES, JET_ENGINE_SHAPES, JET_ENGINE_MAX,
  JET_GIMBAL_MAX, JET_BRAKE_MAX, JET_SWEEP_MAX, JET_FOOTPRINT, JET_DIMENSIONS, JET_MATERIALS, jetMaterialRole, createPartLoadoutHooks,
} from '../../src/contracts.js';
import {
  NAV_LAMP, readAirframe, adoptAirframe, adoptedAirframe, dropAirframe, adoptAirframeFar, readJetPart, jetPartKind, adoptJetPart, adoptedJetPart, dropJetPart, adoptJetPartFar, mirrorJet,
} from '../../src/garage/jetStandard.js';
import { jetStandIns, JET } from '../../src/render/jetRig.js';
import { geometryFaults } from '../lib/carChecks.mjs';
import { testAirframe, testWing, testNozzle, testFin, node, box, mat } from '../lib/testJets.mjs';
import { JET_PARTS, JET_KITS, jetTakes } from '../../src/garage/jetParts.js';
import { JET_PART_FILES, jetFiles } from '../../src/garage/jetFiles.js';
import fs from 'node:fs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { withoutTextures } from '../model-info.mjs';

const DEG = Math.PI / 180, near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
/** How many vertices of a geometry carry each lamp tag on each side: { '<tag> left': n, ... }. */
function lampsOf(g) {
  const su = g.attributes.aSurf.array, p = g.attributes.position.array, out = {};
  for (let i = 0; i < su.length / 4; i++) if (su[i * 4 + 3] > 0) { const k = su[i * 4 + 3] + (p[i * 3] < 0 ? ' left' : ' right'); out[k] = (out[k] || 0) + 1; }
  return out;
}

test('contract set 11: the slots, the mounts and the material names of a jet', () => {
  assert.equal(CONTRACT_VERSION, 10);
  assert.equal(STORAGE_KEYS.jetGarage, 'slipstream.v1.jetGarage');
  assert.deepEqual([...JET_PART_SLOTS], ['airframe', 'wings', 'nozzle', 'fins']);
  assert.ok(JET_KIT_REMOVABLE.every((s) => JET_KIT_SLOTS.includes(s)) && JET_KIT_SLOTS.includes('airbrake') && !JET_KIT_REMOVABLE.includes('airbrake'));
  assert.deepEqual([...JET_LOOK_SLOTS], CAR_LOOK_SLOTS.filter((s) => s !== 'rims'), 'a jet has the car\'s looks but the rims');
  assert.deepEqual(Object.values(JET_MOUNTS).map((m) => m.slot).sort(), ['fins', 'nozzle', 'wings']);
  assert.deepEqual(Object.keys(JET_PART_NODES), ['wings', 'nozzle', 'fins']);
  // the envelope is the box every jet is hit as
  assert.ok(near(JET_FOOTPRINT.tail - JET_FOOTPRINT.nose, JET_DIMENSIONS.length) && JET_FOOTPRINT.halfSpan === JET_DIMENSIONS.halfSpan && near(2 * JET_FOOTPRINT.halfSpan, JET_DIMENSIONS.span) && near(JET_FOOTPRINT.top - JET_FOOTPRINT.belly, JET_DIMENSIONS.height));
  assert.ok(near(JET_GIMBAL_MAX, JET.NOZ_MAX) && JET_SWEEP_MAX >= JET.SWEEP_MAX && JET_BRAKE_MAX >= JET.AIRBRAKE.open, 'the built-in jet is inside the limits');
  assert.equal(jetMaterialRole('ss_lamp_nav.001'), 'lamp_nav'); assert.equal(jetMaterialRole('ss_paint'), 'paint'); assert.equal(jetMaterialRole('ss_glass_dark'), 'glass'); assert.equal(jetMaterialRole('steel'), null);
  assert.equal(JET_MATERIALS.rim, undefined); assert.equal(JET_MATERIALS.tyre, undefined);
  const stock = createPartLoadoutHooks();
  assert.equal(stock.getJetLoadout(), null); assert.deepEqual(stock.rivalJetLoadouts({ seed: 1, raceSeed: 1, count: 7, player: null }), []);
});

test('readAirframe: pieces, the air brake about its hinge, see-through glass, and one mount per marker', () => {
  const { airframe: a, issues } = readAirframe(testAirframe({ engines: [[0.6, 0, 2.2], [-0.6, 0, 2.2], [0, 0.1, 2.2]], shape: 'tri', fins: 'both', lean: 15 }));
  assert.deepEqual(issues, { errors: [], warnings: [] });
  assert.deepEqual(Object.keys(a.pieces).sort(), ['body', 'foreplanes', 'nose'], 'the air brake is not a piece of the skin');
  assert.equal(a.panes.length, 1); assert.equal(a.panes[0].piece, 'body'); assert.ok(near(a.panes[0].opacity, 0.4));
  // the brake is saved closed, in the space of its hinge
  assert.deepEqual(a.brake.pos, [0, 0.4, 0.6]); assert.equal(a.brake.rest, 0); assert.ok(near(a.brake.open, 50 * DEG));
  a.brake.geo.computeBoundingBox(); const b = a.brake.geo.boundingBox;
  assert.ok(near(b.min.z, 0, 1e-5) && near(b.max.z, 0.8, 1e-5) && near(b.min.y, 0, 1e-5), 'the brake runs back from its hinge');
  // mounts
  assert.deepEqual(a.mounts.wing, { pos: [-0.8, 0, 0.5], quat: [0, 0, 0, 1], chord: 2.0 });
  assert.equal(a.mounts.fins.length, 2);
  const [pair, single] = a.mounts.fins;
  assert.equal(pair.pair, true); assert.equal(single.pair, false); assert.equal(pair.chord, 0.9); assert.equal(single.chord, 1.1);
  assert.ok(near(pair.quat[2], Math.sin(7.5 * DEG)) && near(pair.quat[3], Math.cos(7.5 * DEG)), 'the fin\'s lean is its marker\'s rotation');
  assert.deepEqual(a.mounts.engines.map((e) => e.pos[0]), [-0.6, 0, 0.6], 'engines by x, whatever their numbers');
  assert.ok(a.mounts.engines.every((e) => e.radius === 0.3)); assert.equal(a.shape, 'tri');
  assert.deepEqual(a.ownOnly, []); assert.equal(a.far, null); assert.equal(a.panelMap, false);
  assert.ok(near(a.box.min[2], -2.9, 1e-5) && near(a.box.max[2], 2.2, 1e-5));
  for (const g of [...Object.values(a.pieces), a.brake.geo, a.panes[0].geo]) { const f = geometryFaults(g); assert.deepEqual([f.nan, f.normal, f.index, f.winding], [0, 0, 0, 0]); assert.ok(g.index && g.attributes.aSurf && g.attributes.aTint); }
});

test('readAirframe: a navigation light is red on the left and green on the right; body paint takes the decal', () => {
  const { airframe: a } = readAirframe(testAirframe());
  const lamps = lampsOf(a.pieces.body);
  assert.deepEqual(Object.keys(lamps).sort(), [`${NAV_LAMP} left`, '2 right', '3 right'], 'left light: the tag the shader reads as lamp 1; right light: lamp 2; the glow line: lamp 3');
  assert.equal(lamps[`${NAV_LAMP} left`], lamps['2 right']);
  const su = a.pieces.body.attributes.aSurf.array; let paint = 0, decal = 0;
  for (let i = 0; i < su.length; i += 4) if (su[i] === 1) { paint++; decal += su[i + 1]; }
  assert.ok(paint > 0 && decal === paint, 'airframe paint is in jet space: it takes the decal');
});

test('readAirframe: defaults, own_only and what a file can have less of', () => {
  // a single engine on the centre line, no wings to bolt on, no fins, no air brake
  const bare = readAirframe(testAirframe({ engines: [[0, 0, 2.2]], wing: null, fins: 'none', kit: [] }));
  assert.deepEqual(bare.issues.errors, []);
  assert.equal(bare.airframe.mounts.wing, null); assert.deepEqual(bare.airframe.mounts.fins, []); assert.equal(bare.airframe.mounts.engines.length, 1);
  assert.equal(bare.airframe.brake, null); assert.equal(bare.airframe.shape, 'round'); assert.deepEqual(Object.keys(bare.airframe.pieces), ['body']);
  // a marker without its size gets the standard's seat, and says so
  const scene = testAirframe({ wing: { pos: [-0.8, 0, 0.5] } });
  for (const n of ['mount_fin_l', 'mount_engine_1', 'mount_engine_2']) for (const k of ['chord', 'radius']) delete scene.getObjectByName(n).userData[k];
  const seatless = readAirframe(scene);
  assert.deepEqual(seatless.issues.errors, []); assert.equal(seatless.issues.warnings.length, 4);
  assert.equal(seatless.airframe.mounts.wing.chord, JET_MOUNTS.wing.seat.chord); assert.equal(seatless.airframe.mounts.fins[0].chord, JET_MOUNTS.fin.seat.chord); assert.equal(seatless.airframe.mounts.engines[0].radius, JET_MOUNTS.engine.seat.radius);
  // own_only on a mount: the airframe takes only its own part there
  assert.deepEqual(readAirframe(testAirframe({ own: { wing: true, engine: true } })).airframe.ownOnly, ['wings', 'nozzle']);
  assert.deepEqual(readAirframe(testAirframe({ fins: 'both', own: { fin: true } })).airframe.ownOnly, ['fins']);
  // an air brake that opens further than the limit is held at the limit
  assert.ok(near(readAirframe(testAirframe({ brakeOpen: 35 })).airframe.brake.open, 35 * DEG));
  assert.ok(near(readAirframe(testAirframe({ brakeOpen: 80 })).airframe.brake.open, JET_BRAKE_MAX));
  // a right-hand wing marker is not needed; one that is not the mirror image is ignored with a warning
  const both = testAirframe(); both.add(node('mount_wing_r', {}, [0.8, 0, 0.5]));
  assert.deepEqual(readAirframe(both).issues, { errors: [], warnings: [] });
  const off = testAirframe(); off.add(node('mount_wing_r', {}, [0.9, 0, 0.5]));
  assert.match(readAirframe(off).issues.warnings.join(), /not the mirror image/);
});

test('readAirframe: what it rejects, with nothing left behind', () => {
  const bad = (scene, re) => { const r = readAirframe(scene); assert.equal(r.airframe, null); assert.match(r.issues.errors.join('\n'), re); };
  bad(testAirframe({ engines: [] }), /no engine/);
  bad(testAirframe({ shape: 'oval' }), /shape must be one of round, rect, tri/);
  bad(testAirframe({ engines: [[-0.5, 0, -1], [0.5, 0, -1]] }), /ahead of the middle of the body/);
  bad(testAirframe({ wing: { pos: [0.8, 0, 0.5], chord: 2 } }), /mount_wing_l must be on the left/);
  bad(testAirframe({ wing: { pos: [-0.8, 0, 0.5], chord: -1 } }), /chord must be a positive number/);
  bad(testAirframe({ brakeOpen: 'wide' }), /open must be a number of degrees/);
  const noBody = testAirframe(); noBody.remove(noBody.getObjectByName('airframe')); bad(noBody, /node airframe is missing/);
  const stray = testAirframe(); stray.add(box('loose', mat('ss_paint'), [0.1, 0.1, 0.1])); bad(stray, /is in no piece/);
  const kit = testAirframe(); kit.add(node('kit_spoiler')); bad(kit, /piece kit_spoiler is not in the jet standard/);
  const unpainted = testAirframe(); unpainted.traverse((o) => { if (o.isMesh && o.material.name === 'ss_paint') o.material = mat('plain'); }); bad(unpainted, /no material starts with ss_paint/);
  const rightOnly = testAirframe({ wing: null }); rightOnly.add(node('mount_wing_r', {}, [0.8, 0, 0.5])); bad(rightOnly, /mount_wing_r without mount_wing_l/);
  const mixed = testAirframe(); mixed.getObjectByName('mount_engine_1').userData.own_only = 1; bad(mixed, /own_only is on some nozzle mounts/);
  const glassBrake = testAirframe(); glassBrake.getObjectByName('brake').material = mat('ss_glass', { transparent: true, opacity: 0.3 }); bad(glassBrake, /glass on the air brake/);
  // warnings that do not reject: a marker that is not the standard's, a body outside the box a jet is hit as, a head lamp
  const odd = testAirframe(); odd.add(node('mount_gun')); odd.getObjectByName('airframe').add(box('spike', mat('ss_lamp_head'), [0.1, 0.1, 1.5], [0, 0, 3.0]));
  const r = readAirframe(odd);
  assert.deepEqual(r.issues.errors, []); assert.equal(r.issues.warnings.length, 3);
  assert.match(r.issues.warnings.join('\n'), /mount_gun is not in the jet standard[\s\S]*no head lamps[\s\S]*the body reaches from z/);
});

test('readJetPart: a wing, with its chord, reach, sweep, pivot and tip', () => {
  const { part: w, issues } = readJetPart('wings', testWing({ chord: 1.6, reach: 1.2, sweep: 20, pivot: [-0.1, 0, 0.2], tip: [-1.15, 0, 0.3] }));
  assert.deepEqual(issues, { errors: [], warnings: [] });
  assert.equal(w.chord, 1.6); assert.ok(near(w.reach, 1.2, 1e-5)); assert.ok(near(w.sweep, 20 * DEG)); assert.deepEqual(w.pivot, [-0.1, 0, 0.2]); assert.deepEqual(w.tip, [-1.15, 0, 0.3]);
  assert.equal(w.ownOnly, false); assert.equal(w.far, null);
  assert.deepEqual(Object.keys(lampsOf(w.geo)), [`${NAV_LAMP} left`], 'the left wing\'s light is red');
  // nothing saved: the chord is measured from the root face, the tip is the middle of the outer end
  const plain = readJetPart('wings', testWing({ chord: 1.4, reach: 2.0, save: false }));
  assert.deepEqual(plain.issues, { errors: [], warnings: [] });
  assert.ok(near(plain.part.chord, 1.4, 1e-5)); assert.equal(plain.part.sweep, 0); assert.equal(plain.part.pivot, null); assert.ok(near(plain.part.tip[0], -2.0, 1e-5) && near(plain.part.tip[2], 0, 1e-5));
  // a sweep needs a pivot; more than the limit is held at it
  const fixed = readJetPart('wings', testWing({ sweep: 25 }));
  assert.equal(fixed.part.sweep, 0); assert.match(fixed.issues.warnings.join(), /sweep without a pivot marker/);
  assert.ok(near(readJetPart('wings', testWing({ sweep: 45, pivot: [0, 0, 0] })).part.sweep, JET_SWEEP_MAX));
  // the right wing is the left one mirrored: faces outward, its light green
  const right = mirrorJet(w.geo); right.computeBoundingBox();
  assert.ok(right.boundingBox.min.x >= -1e-6 && near(right.boundingBox.max.x, 1.2, 1e-5));
  assert.deepEqual(Object.keys(lampsOf(right)), ['2 right']); assert.equal(geometryFaults(right).winding, 0);
  assert.deepEqual(Object.keys(lampsOf(w.geo)), [`${NAV_LAMP} left`], 'the left wing is not changed');
  // a right-hand wing is not a wing file
  const wrong = testWing(); wrong.getObjectByName('panel').position.x = 0.6; wrong.getObjectByName('nav').position.x = 1.2;
  assert.match(readJetPart('wings', wrong).issues.errors.join(), /save the LEFT wing/);
});

test('readJetPart: a nozzle, with its radius, shape, flame and gimbal', () => {
  const round = readJetPart('nozzle', testNozzle({ radius: 0.2, length: 0.5, flame: { radius: 0.15 } }));
  assert.deepEqual(round.issues.errors, []); assert.match(round.issues.warnings.join(), /keep their saved look: burnt_metal/);
  const n = round.part;
  assert.equal(n.radius, 0.2); assert.ok(near(n.length, 0.5, 1e-5)); assert.equal(n.shape, 'round'); assert.ok(near(n.gimbal, JET_GIMBAL_MAX), 'a round nozzle tilts unless its file says otherwise');
  assert.deepEqual(n.flame, { pos: [0, 0, 0.47], r: 0.15, sx: 1, sy: 1 });
  // a rectangular nozzle: fixed, with a flame as wide as its marker says
  const rect = readJetPart('nozzle', testNozzle({ radius: 0.2, shape: 'rect', width: 0.6, flame: { width: 0.5, height: 0.3 } })).part;
  assert.equal(rect.shape, 'rect'); assert.equal(rect.gimbal, 0); assert.ok(near(rect.flame.r, 0.15) && near(rect.flame.sx, 0.5 / 0.3) && rect.flame.sy === 1);
  assert.ok(near(readJetPart('nozzle', testNozzle({ shape: 'rect', width: 0.6, gimbal: 8 })).part.gimbal, 8 * DEG));
  assert.ok(near(readJetPart('nozzle', testNozzle({ gimbal: 40 })).part.gimbal, JET_GIMBAL_MAX));
  // no marker: the flame leaves the exit as measured, and the file says so
  const bare = readJetPart('nozzle', testNozzle({ radius: 0.25, length: 0.4, shape: 'rect', width: 0.8, save: false }));
  assert.match(bare.issues.warnings.join(), /no flame marker/);
  assert.ok(near(bare.part.radius, 0.25, 1e-5) && near(bare.part.flame.sx, 0.8 / 0.5, 1e-4) && near(bare.part.flame.r, 0.375 * 0.5, 1e-5) && near(bare.part.flame.pos[2], 0.38, 1e-5));
  assert.match(readJetPart('nozzle', testNozzle({ shape: 'hex' })).issues.errors.join(), /shape must be one of/);
  assert.match(readJetPart('nozzle', testNozzle({ flame: { width: 0.5 } })).issues.errors.join(), /width and height must both be positive numbers/);
});

test('readJetPart: a fin; own_only; what a file is', () => {
  const { part: f, issues } = readJetPart('fins', testFin({ chord: 0.8, height: 0.7 }));
  assert.deepEqual(issues, { errors: [], warnings: [] });
  assert.equal(f.chord, 0.8); assert.ok(near(f.height, 0.7, 1e-5)); assert.equal(f.ownOnly, false);
  assert.ok(near(readJetPart('fins', testFin({ chord: 1.1, save: false })).part.chord, 1.1, 1e-5));
  assert.equal(readJetPart('fins', testFin({ own: true })).part.ownOnly, true);
  const flat = testFin(); flat.getObjectByName('blade').position.y = -0.5; flat.getObjectByName('band').position.y = -0.5;
  assert.match(readJetPart('fins', flat).issues.errors.join(), /save the LEFT fin upright/);
  const flag = testWing(); flag.getObjectByName('jet_wing').userData.own_only = 'yes';
  assert.equal(readJetPart('wings', flag).part, null);
  assert.equal(jetPartKind(testAirframe()), 'airframe'); assert.equal(jetPartKind(testWing()), 'wings'); assert.equal(jetPartKind(testNozzle()), 'nozzle'); assert.equal(jetPartKind(testFin()), 'fins');
  assert.equal(jetPartKind(node('body')), null, 'a car chassis is not a jet part');
  assert.equal(readJetPart('fins', testWing()).part, null, 'a wing file is not a fin');
  assert.throws(() => readJetPart('airframe', testAirframe()), /no jet part files for slot airframe/);
});

test('adopting: an id is drawn from its file; a reduced copy must be the same part', () => {
  assert.equal(adoptedAirframe('t_frame'), null);
  assert.deepEqual(adoptAirframe('t_frame', testAirframe()).issues.errors, []);
  const a = adoptedAirframe('t_frame'); assert.ok(a && a.far === null);
  assert.equal(adoptAirframe('t_frame', testAirframe({ engines: [] })).airframe, null); assert.equal(adoptedAirframe('t_frame'), a, 'a file that fails leaves the adopted one');
  // the copy: the same pieces, the same brake, the same mounts
  assert.equal(adoptAirframeFar('t_frame', testAirframe()).ok, true); assert.deepEqual(Object.keys(a.far.pieces).sort(), Object.keys(a.pieces).sort()); assert.ok(a.far.brake);
  assert.match(adoptAirframeFar('t_frame', testAirframe({ kit: ['nose', 'airbrake'] })).issues.errors.join(), /does not have the same pieces/);
  assert.match(adoptAirframeFar('t_frame', testAirframe({ kit: ['nose', 'foreplanes'] })).issues.errors.join(), /does not have the same pieces/);
  assert.match(adoptAirframeFar('t_frame', testAirframe({ engines: [[-0.4, 0, 2.2], [0.4, 0, 2.2]] })).issues.errors.join(), /mounts are not where the airframe has them/);
  assert.match(adoptAirframeFar('t_frame', testAirframe({ fins: 'none' })).issues.errors.join(), /mounts are not where/);
  assert.match(adoptAirframeFar('nobody', testAirframe()).issues.errors.join(), /no airframe is adopted as nobody/);
  dropAirframe('t_frame'); assert.equal(adoptedAirframe('t_frame'), null); dropAirframe('t_frame');
  // parts
  for (const [slot, make, other] of [['wings', () => testWing(), () => testWing({ chord: 1.2 })], ['nozzle', () => testNozzle(), () => testNozzle({ shape: 'rect', width: 0.4 })], ['fins', () => testFin(), () => testFin({ height: 0.4 })]]) {
    assert.deepEqual(adoptJetPart(slot, 't_part', make()).issues.errors, []);
    const p = adoptedJetPart(slot, 't_part'); assert.ok(p && p.far === null);
    assert.equal(adoptJetPartFar(slot, 't_part', make()).ok, true); assert.ok(p.far && p.far.geo !== p.geo);
    assert.match(adoptJetPartFar(slot, 't_part', other()).issues.errors.join(), /not the same part/);
    assert.match(adoptJetPartFar(slot, 'nobody', make()).issues.errors.join(), /no .* part is adopted as nobody/);
    assert.equal(adoptedJetPart('wings' === slot ? 'fins' : 'wings', 't_part'), null, 'an id is adopted per slot');
    dropJetPart(slot, 't_part'); assert.equal(adoptedJetPart(slot, 't_part'), null);
  }
});

test('the built-in jet as the standard\'s four parts: the same records a file gives', () => {
  for (const quality of ['high', 'low']) {
    const s = jetStandIns(quality), a = s.airframe;
    assert.deepEqual(Object.keys(a.pieces), ['body']); assert.deepEqual(a.panes, []); assert.equal(a.shape, 'round'); assert.equal(a.panelMap, true);
    assert.ok(a.brake.rest > 0 && near(a.brake.open, JET.AIRBRAKE.open));
    // its mounts are where the built-in jet has its parts, and their seats are the standard's
    assert.ok(near(a.mounts.wing.chord, JET_MOUNTS.wing.seat.chord, 0.005) && near(a.mounts.fins[0].chord, JET_MOUNTS.fin.seat.chord) && near(a.mounts.engines[0].radius, JET_MOUNTS.engine.seat.radius));
    assert.ok(a.mounts.wing.pos[0] < 0 && a.mounts.fins[0].pos[0] < 0 && a.mounts.fins[0].pair === true);
    assert.deepEqual(a.mounts.engines.map((e) => Math.sign(e.pos[0])), [-1, 1]);
    // each part is in its own space: root face in x = 0, base in y = 0, front face in z = 0
    for (const g of [s.wings.geo, s.nozzle.geo, s.fins.geo, a.pieces.body, a.brake.geo]) { const f = geometryFaults(g); assert.deepEqual([f.nan, f.normal, f.index, f.winding], [0, 0, 0, 0]); g.computeBoundingBox(); }
    const w = s.wings.geo.boundingBox, n = s.nozzle.geo.boundingBox, f = s.fins.geo.boundingBox;
    assert.ok(near(w.max.x, 0, 1e-4) && near(-w.min.x, s.wings.reach, 1e-4) && near(w.max.z - w.min.z, s.wings.chord, 1e-3) && near(w.max.z + w.min.z, 0, 1e-3));
    assert.ok(near(n.min.z, 0, 1e-4) && near(n.max.z, s.nozzle.length, 0.01) && near(n.max.y, s.nozzle.radius, 0.005));
    assert.ok(near(f.max.y, s.fins.height, 1e-4) && near(f.max.z - f.min.z, s.fins.chord, 1e-3) && f.min.y < 0, 'the fin goes a little into the body');
    assert.deepEqual(Object.keys(lampsOf(s.wings.geo)).filter((k) => k.startsWith(String(NAV_LAMP))), [`${NAV_LAMP} left`], 'its navigation light takes its side from the wing it is on');
    assert.deepEqual(Object.keys(lampsOf(mirrorJet(s.wings.geo))).filter((k) => k.startsWith('2')), ['2 right']);
    assert.ok(near(s.wings.sweep, JET.SWEEP_MAX) && s.wings.pivot && near(s.nozzle.gimbal, JET.NOZ_MAX) && s.nozzle.shape === 'round');
    assert.ok(JET_ENGINE_SHAPES.includes(a.shape) && a.mounts.engines.length <= JET_ENGINE_MAX);
  }
});

// ------------------------------------------------------------------------------------------------ the shipped files
async function shipped(file) {
  const { bare } = withoutTextures(fs.readFileSync(new URL('../../public/jets/' + file, import.meta.url)));
  const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  return (await loader.parseAsync(bare.buffer.slice(bare.byteOffset, bare.byteOffset + bare.length), '')).scene;
}

test('every shipped jet file passes the standard and says what JET_PARTS and JET_KITS say; its reduced copy is the same part', async () => {
  assert.deepEqual(fs.readdirSync(new URL('../../public/jets/', import.meta.url)).sort(), jetFiles().flatMap((f) => [f.file, f.far]).filter(Boolean).sort(), 'every file is in a table, and every table entry has its file');
  for (const f of jetFiles()) {
    const p = JET_PARTS[f.id], id = 'shipped_' + f.id;
    if (f.slot === 'airframe') {
      const { airframe: a, issues } = adoptAirframe(id, await shipped(f.file));
      assert.deepEqual(issues.errors, [], f.file);
      assert.deepEqual(Object.keys(a.pieces).filter((k) => k !== 'body').concat(a.brake ? ['airbrake'] : []).sort(), Object.keys(JET_KITS[f.id]).sort(), `${f.id}: JET_KITS and the file's kit_ nodes`);
      for (const [slot, ids] of Object.entries(JET_KITS[f.id])) assert.equal(ids.length, JET_KIT_REMOVABLE.includes(slot) ? 2 : 1, `${f.id} ${slot}`);
      assert.equal(a.shape, p.shape, `${f.id}: the shape of the engine faces`);
      assert.equal(!!a.mounts.wing, jetTakes(f.id, 'wings'), `${f.id}: wings`); assert.equal(a.mounts.fins.length > 0, jetTakes(f.id, 'fins'), `${f.id}: fins`); assert.ok(a.mounts.engines.length >= 1 && jetTakes(f.id, 'nozzle'));
      assert.deepEqual([...a.ownOnly].sort(), [...(p.ownOnly || [])].sort(), `${f.id}: own_only on the mounts`);
      // the model stays inside the box a jet is hit as, and its parts' files exist
      const F = JET_FOOTPRINT; assert.ok(a.box.min[2] >= F.nose - 0.05 && a.box.max[2] <= F.tail + 0.05 && a.box.max[1] <= F.top + 0.05 && a.box.min[1] >= F.belly - 0.05 && Math.max(-a.box.min[0], a.box.max[0]) <= F.halfSpan + 0.05, f.file + ' is inside the footprint');
      for (const slot of p.takes) assert.ok(Object.keys(JET_PART_FILES[slot]).some((pid) => JET_PARTS[pid].of === f.id), `${f.id} has its own ${slot} file`);
      if (f.far) assert.deepEqual(adoptAirframeFar(id, await shipped(f.far)).issues.errors, [], f.far);
      dropAirframe(id);
    } else {
      const { part, issues } = adoptJetPart(f.slot, id, await shipped(f.file));
      assert.deepEqual(issues.errors, [], f.file);
      assert.equal(part.ownOnly, p.ownOnly === true, `${f.id}: JET_PARTS.ownOnly and the file's own_only`);
      if (f.slot === 'nozzle') assert.equal(part.shape, p.shape, `${f.id}: shape`);
      assert.ok(jetFiles().some((x) => x.slot === 'airframe' && x.id === p.of), `${f.id}: made for an airframe that has a file`);
      if (f.far) assert.deepEqual(adoptJetPartFar(f.slot, id, await shipped(f.far)).issues.errors, [], f.far);
      dropJetPart(f.slot, id);
    }
  }
});
