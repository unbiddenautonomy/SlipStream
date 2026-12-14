// jetRig.js: the jet model's size at both sweep angles, its budgets, clean geometry, the moving parts and the kit's
// ownership (Stage 4 prompt 8.1 and 10.2). Runs in Node: the models are built, never drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Box3, Vector3 } from 'three';
import { createJetKit, buildJetModel, panelHeights, fuselagePoint, JET } from '../../src/render/jetRig.js';
import { geometryFaults } from '../lib/carChecks.mjs';

const REST = { speed: 0, steer: 0, throttle: 1, boost: 0, overdrive: false, pitchIn: 0, roll: 0, isLimpMode: false, time: 0 };
const cue = (more) => ({ ...REST, ...more });
const run = (m, c, seconds, dt = 1 / 60) => { for (let i = 0; i < Math.round(seconds / dt); i++) m.update(c, dt); };
const DEG = Math.PI / 180;

/** The exact box of every vertex of the model's solid meshes (flames are effects and left out). */
function boxOf(model) {
  model.root.updateMatrixWorld(true);
  const box = new Box3(), v = new Vector3();
  model.root.traverse((o) => {
    if (!o.isMesh || o.userData.effect) return;
    const p = o.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) box.expandByPoint(v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld));
  });
  return box;
}

test('size: 5.40 x 4.80 x 1.30 m at rest; at 28 degrees of sweep the span is 4.17 m and nothing passes z = 2.60', () => {
  for (const quality of ['high', 'low']) {
    const kit = createJetKit({ quality }), m = buildJetModel(kit, { role: 'player' });
    const b = boxOf(m);
    assert.ok(Math.abs(b.max.z - b.min.z - 5.40) <= 0.02, `${quality}: length ${(b.max.z - b.min.z).toFixed(3)}`);
    assert.ok(Math.abs(b.max.x - b.min.x - 4.80) <= 0.02, `${quality}: span ${(b.max.x - b.min.x).toFixed(3)}`);
    assert.ok(Math.abs(b.max.y - b.min.y - 1.30) <= 0.02, `${quality}: height ${(b.max.y - b.min.y).toFixed(3)}`);
    assert.ok(Math.abs(b.min.z - JET.NOSE) < 1e-3, 'the nose is at z = -2.90');
    run(m, cue({ overdrive: true }), 1);
    const s = boxOf(m);
    assert.ok(Math.abs(s.max.x - s.min.x - 4.17) <= 0.02, `${quality}: swept span ${(s.max.x - s.min.x).toFixed(3)}`);
    assert.ok(s.max.z <= 2.60, `${quality}: swept tail ${s.max.z.toFixed(3)}`);
    assert.ok(Math.abs(m.tips[1].x - -m.tips[0].x) < 1e-12 && m.tips[1].x > 1.8 && m.tips[1].x < 2.09, 'the tips follow the sweep');
    m.dispose(); kit.dispose();
  }
});

test('budgets: at most 9,000 triangles and 10 meshes per jet at high, 3,500 and 8 at low; the ghost is lighter still', () => {
  for (const quality of ['high', 'low']) {
    const kit = createJetKit({ quality }), B = JET.BUDGET[quality];
    for (const role of ['player', 'rival', 'ghost']) {
      const m = buildJetModel(kit, { role });
      assert.ok(m.info.triangles <= B.triangles, `${quality} ${role}: ${m.info.triangles} triangles`);
      assert.ok(m.info.meshes <= B.meshes, `${quality} ${role}: ${m.info.meshes} meshes`);
      if (role === 'ghost') { assert.equal(m.flames.length, 0); assert.deepEqual(m.bodyMaterials, []); assert.equal(m.material.userData.glow, true); }
      else assert.equal(m.flames.length, 2);
      m.dispose();
    }
    kit.dispose();
  }
});

test('geometry: finite, unit normals, indices in range and no inside-out triangle in any part of either kit', () => {
  for (const quality of ['high', 'low']) {
    const kit = createJetKit({ quality });
    for (const [name, g] of Object.entries(kit.geo)) {
      const f = geometryFaults(g);
      assert.deepEqual([f.nan, f.normal, f.index, f.winding], [0, 0, 0, 0], `${quality} ${name}: ${JSON.stringify(f)}`);
      for (const key of ['uv', 'aTint', 'aSurf']) assert.ok(g.attributes[key], `${quality} ${name} has ${key}`);
    }
    kit.dispose();
  }
  // at z = 1.30 the section is two nacelles joined by a shallow tunnel: 34 cm down under the nacelles, 20 cm on the centre line
  let low = 0; for (let k = 0; k < 720; k++) low = Math.min(low, fuselagePoint(1.30, (k / 720) * 2 * Math.PI)[1]);
  assert.ok(Math.abs(low - -0.34) < 1e-4, `belly ${low}`);
  assert.ok(Math.abs(fuselagePoint(1.30, -Math.PI / 2)[1] - -0.20) < 1e-6 && Math.abs(fuselagePoint(-1.50, -Math.PI / 2)[1] - (0.04 - 0.30)) < 1e-6);
  const h = panelHeights(64).height; assert.ok(h.every(Number.isFinite) && Math.min(...h) < 0.5 && Math.max(...h) > 0.5, 'the panel map has lines and rivets');
});

test('update: sweep at 70 deg/s to 28 deg, nozzles to their targets within 16 deg, air-brake to 50 deg x (1 - throttle)', () => {
  const kit = createJetKit({ quality: 'low' }), m = buildJetModel(kit, { role: 'player' });
  // sweep: a fixed rate, never past its limits
  run(m, cue({ overdrive: true }), 0.2);
  assert.ok(Math.abs(m.state.sweep - 14 * DEG) < 1e-9, `after 0.2 s: ${m.state.sweep / DEG}`);
  run(m, cue({ overdrive: true }), 2);
  assert.equal(m.state.sweep, JET.SWEEP_MAX);
  assert.equal(m.panels[1].rotation.y, -JET.SWEEP_MAX); assert.equal(m.panels[0].rotation.y, JET.SWEEP_MAX);
  run(m, cue(), 2); assert.equal(m.state.sweep, 0);
  // nozzles: nose-up stick tilts both exits up (a negative turn about X), steer splits them, the total stays in 16 deg
  run(m, cue({ pitchIn: 0.5 }), 2);
  for (const n of m.nozzles) assert.ok(Math.abs(n.rotation.x - -6 * DEG) < 1e-6);
  run(m, cue({ pitchIn: 1, steer: 1 }), 2);
  assert.ok(Math.abs(m.nozzles[0].rotation.x - -4 * DEG) < 1e-6 && Math.abs(m.nozzles[1].rotation.x - -16 * DEG) < 1e-6, 'right exit up for a right roll, clamped');
  run(m, cue({ pitchIn: -1, steer: -1 }), 0.05);
  for (const n of m.nozzles) assert.ok(Math.abs(n.rotation.x) <= JET.NOZ_MAX + 1e-12);
  // a barrel roll is read from the roll rate: the differential gimbal follows its direction
  const spin = (dir) => { let roll = 0; for (let i = 0; i < 27; i++) { roll += dir * 2 * Math.PI / 27; m.update(cue({ roll: roll - 2 * Math.PI * Math.round(roll / (2 * Math.PI)) }), 1 / 60); } };
  run(m, cue(), 2); spin(1);
  assert.equal(m.state.rollDir, 1); assert.ok(m.nozzles[1].rotation.x < -4 * DEG && m.nozzles[0].rotation.x > 4 * DEG);
  // air-brake: 50 deg at no thrust, closed at full thrust, never past
  const closed = m.airbrake.rotation.x + m.state.brake;
  run(m, cue({ throttle: 0 }), 3);
  assert.ok(Math.abs(m.state.brake - JET.AIRBRAKE.open) < 1e-6 && m.state.brake <= JET.AIRBRAKE.open);
  assert.ok(Math.abs(m.airbrake.rotation.x - (closed - JET.AIRBRAKE.open)) < 1e-6);
  run(m, cue({ throttle: 0.5 }), 3); assert.ok(Math.abs(m.state.brake - 25 * DEG) < 1e-4);
  run(m, cue({ throttle: 1 }), 3); assert.ok(m.state.brake < 1e-4 && m.state.brake >= 0);
  // flames: longer with thrust and boost, hidden half the time in Limp Mode
  run(m, cue({ throttle: 0 }), 2); const idle = m.flames[0].scale.z;
  run(m, cue({ throttle: 1, boost: 1 }), 2); assert.ok(Math.abs(idle - JET.FLAME.base) < 1e-3 && Math.abs(m.flames[0].scale.z - (JET.FLAME.base + JET.FLAME.throttle + JET.FLAME.boost)) < 1e-3);
  const shown = []; for (let i = 0; i < 60; i++) { m.update(cue({ isLimpMode: true, time: i / 60 }), 1 / 60); shown.push(m.flames[0].visible); }
  assert.ok(shown.includes(true) && shown.includes(false), 'the flames flicker in Limp Mode');
  m.dispose(); kit.dispose();
});

test('update allocates nothing that it keeps: the same objects before and after', () => {
  const kit = createJetKit({ quality: 'low' }), m = buildJetModel(kit, { role: 'rival', glow: 0xff5a5a });
  const tips = m.tips, t0 = m.tips[0], col = m.flames[0].material.uniforms.uColor.value;
  run(m, cue({ overdrive: true, steer: 1, pitchIn: 1, boost: 1 }), 1);
  assert.equal(m.tips, tips); assert.equal(m.tips[0], t0); assert.equal(m.flames[0].material.uniforms.uColor.value, col);
  m.dispose(); kit.dispose();
});

test('dispose: a model hands its materials back once, the kit frees every geometry it made', () => {
  const kit = createJetKit({ quality: 'high' });
  const a = buildJetModel(kit, { role: 'player' });
  const mats = new Set([a.material, ...a.flames.map((f) => f.material)]);
  a.dispose(); a.dispose();
  assert.equal(kit.stats().materials, 3);
  const b = buildJetModel(kit, { role: 'rival' });
  assert.ok(mats.has(b.material), 'the next model takes a recycled material');
  b.dispose();
  const disposed = new Set(), all = [...Object.values(kit.geo), kit.flameGeo];
  for (const g of all) g.addEventListener('dispose', () => disposed.add(g));
  const freedMats = new Set(); for (const mm of mats) mm.addEventListener('dispose', () => freedMats.add(mm));
  kit.dispose();
  assert.equal(disposed.size, all.length);
  assert.equal(freedMats.size, mats.size);
});

test('no file or URL is referenced by the jet model', () => {
  const src = fs.readFileSync(new URL('../../src/render/jetRig.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\.(glb|gltf|obj|fbx|png|jpe?g|webp|hdr|exr|mp3|wav)\b/i);
  assert.doesNotMatch(src, /https?:|url\(|Loader\b|fetch\(/);
});
