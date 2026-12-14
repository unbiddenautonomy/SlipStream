// aeroFlow.js and fitDistance: the aero lab's numbers (Stage 3 prompt 6.8, 6.11; tests of 8.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3, Matrix4 } from 'three';
import { createVehicleSpec } from '../../src/contracts.js';
import { FLOW, THERMAL, seeds, silhouette, section, streamlines, forces, driftTest, stepTemperature } from '../../src/garage/aeroFlow.js';
import { DEFAULT_PARTS, AERO_BALANCE, resolveSpec } from '../../src/garage/carParts.js';
import { createCarKit, buildCarModel } from '../../src/garage/carAssembler.js';
import { liveryOf, glowOf } from '../../src/garage/loadouts.js';
import { fitDistance } from '../../src/garage/aeroLabScene.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} is not within ${tol} of ${b}`);
const spec = () => resolveSpec(DEFAULT_PARTS, createVehicleSpec());

test('aeroFlow: 36 seeds in the fixed order (twelve centre, then each flank column left and right)', () => {
  const s = seeds();
  assert.equal(s.length, 36);
  assert.deepEqual(s.slice(0, 12), FLOW.centre.map((y) => [0, y]));
  let k = 12;
  for (const x of FLOW.flankX) for (const sx of [-1, 1]) for (const y of FLOW.flank) assert.deepEqual(s[k++], [sx * x, y]);
});

test('aeroFlow: forces of the default build', () => {
  const F = forces(spec(), AERO_BALANCE[DEFAULT_PARTS.wing]);
  near(F.front + F.rear, 28800, 0.5, 'downforce');
  near(F.front, 14688, 0.5, 'front'); near(F.rear, 14112, 0.5, 'rear');
  near(F.drag, 8393.4, 0.05, 'drag');
  near(F.efficiency, 3.431, 0.0005, 'efficiency');
});

test('aeroFlow: drift test of the default build', () => {
  const T = driftTest(spec());
  near(T.slip, 0.4575, 0.00005, 'slip');
  near(T.rear, 760.3, 0.05, 'rear temperature');
  near(T.front, 507.1, 0.05, 'front temperature');
});

test('aeroFlow: stepTemperature reaches 90% after heatTime x ln 10 rising and coolTime x ln 10 falling', () => {
  const dt = 1 / 60;
  const steps = (from, to) => { let t = from, n = 0; while (Math.abs(to - t) > 0.1 * Math.abs(to - from)) { t = stepTemperature(t, to, dt); n++; } return n; };
  const up = steps(300, 900), down = steps(900, 300);
  near(up * dt, THERMAL.heatTime * Math.LN10, 2 * dt, 'rise');
  near(down * dt, THERMAL.coolTime * Math.LN10, 2 * dt, 'fall');
  near(THERMAL.heatTime * Math.LN10, 3.68, 0.005, 'rise time'); near(THERMAL.coolTime * Math.LN10, 6.45, 0.005, 'fall time');
});

test('aeroFlow: silhouette counts a long triangle in every slice it crosses', () => {
  // one flat triangle from the nose to the tail with vertices only at its ends
  const position = new Float32Array([-0.5, 0.2, -2.0, 0.5, 0.2, -2.0, 0, 0.2, 2.0]);
  const sil = silhouette([{ position, index: null }]);
  let covered = 0, inside = 0;
  for (let i = 0; i < FLOW.slices; i++) {
    const z = FLOW.z0 + (FLOW.z1 - FLOW.z0) * (i + 0.5) / FLOW.slices;
    if (z <= -1.98 || z >= 1.98) continue;
    inside++;
    if (sil.top[i] > 0 && sil.half[i] > 0) covered++;
  }
  assert.ok(inside > 50, `${inside} slices between the ends`);
  assert.equal(covered, inside, 'every slice the triangle crosses has height and width');
});

test('aeroFlow: streamlines of the default build are finite, clear of the body and repeatable', () => {
  const kit = createCarKit({ quality: 'high' });
  const model = buildCarModel(kit, { parts: DEFAULT_PARTS, livery: liveryOf('arctic_silver'), glow: glowOf('ice') });
  model.root.updateWorldMatrix(true, true);
  const inv = new Matrix4().copy(model.root.matrixWorld).invert(), m = new Matrix4(), v = new Vector3(), meshes = [];
  model.root.traverse((o) => {
    if (!o.isMesh || o.material.userData.glow) return;
    const src = o.geometry.attributes.position, p = new Float32Array(src.count * 3);
    m.multiplyMatrices(inv, o.matrixWorld);
    for (let i = 0; i < src.count; i++) { v.fromBufferAttribute(src, i).applyMatrix4(m); p[i * 3] = v.x; p[i * 3 + 1] = v.y; p[i * 3 + 2] = v.z; }
    meshes.push({ position: p, index: o.geometry.index ? o.geometry.index.array : null });
  });
  const sil = silhouette(meshes), s = streamlines(sil, spec()), again = streamlines(sil, spec());
  assert.equal(s.count, 36); assert.equal(s.points, 96);
  assert.equal(s.position.length, 36 * 96 * 3);
  let inside = 0;
  for (let l = 0; l < s.count; l++) for (let i = 0; i < s.points; i++) {
    const k = (l * s.points + i) * 3, x = s.position[k], y = s.position[k + 1] + 0.35, z = s.position[k + 2];
    assert.ok(Number.isFinite(x + y + z + s.load[l * s.points + i]), `line ${l} point ${i} is finite`);
    if (z <= sil.zNose || z >= sil.zTail) continue;
    const [h, a] = section(sil, z, 1);
    if (a < 1e-4 || h < 1e-4) continue;
    const e = FLOW.exponent, q = Math.pow(Math.pow(Math.abs(x) / a, e) + Math.pow(Math.abs(y) / h, e), 1 / e);
    if (q < 1) inside++;
  }
  assert.equal(inside, 0, 'no point inside the body');
  assert.deepEqual(again.position, s.position); assert.deepEqual(again.load, s.load);
  model.dispose(); kit.dispose();
});

test('aeroLabScene: fitDistance gives the four reference values of 6.11', () => {
  near(fitDistance(584, 636, 720, 0.95), 9.715, 0.0005, '584 x 636 in 720');
  near(fitDistance(1224, 996, 1080, 0.95), 7.129, 0.0005, '1224 x 996 in 1080');
  near(fitDistance(1864, 996, 1080, 1.75), 6.465, 0.0005, '1864 x 996 in 1080');
  near(fitDistance(596, 556, 640, 1.75), 8.534, 0.0005, '596 x 556 in 640');
});
