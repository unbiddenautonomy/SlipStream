// The stock car (Stage 2 prompt 6.11 and 8.2): hull winding, the kit, the player and ghost models.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Vector3 } from 'three';
import { hullGeometry, createStockKit, buildStockModel, RIVAL_GLOWS } from '../../src/render/shipRig.js';

const triangles = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;

test('shipModel: the hull has 256 triangles, unit normals, and every face points away from its centre', () => {
  const g = hullGeometry(), pos = g.attributes.position, nor = g.attributes.normal, idx = g.index.array;
  assert.equal(triangles(g), 256);
  for (let i = 0; i < nor.count; i++) assert.ok(Math.abs(Math.hypot(nor.getX(i), nor.getY(i), nor.getZ(i)) - 1) < 1e-4, `normal ${i} is unit`);
  const box = new Box3().setFromBufferAttribute(pos), c = box.getCenter(new Vector3());
  const a = new Vector3(), b = new Vector3(), d = new Vector3(), e1 = new Vector3(), e2 = new Vector3(), n = new Vector3(), centre = new Vector3();
  let inward = 0;
  for (let k = 0; k < idx.length; k += 3) {
    a.fromBufferAttribute(pos, idx[k]); b.fromBufferAttribute(pos, idx[k + 1]); d.fromBufferAttribute(pos, idx[k + 2]);
    n.crossVectors(e1.subVectors(b, a), e2.subVectors(d, a));                    // the winding's own normal
    centre.copy(a).add(b).add(d).divideScalar(3).sub(c);
    if (n.dot(centre) <= 0) inward++;
  }
  assert.equal(inward, 0, 'faces whose winding points toward the hull centre');
  g.dispose();
});

test('shipModel: the player car is 14 meshes and 2,228 triangles; the ghost has no flames', () => {
  const kit = createStockKit();
  const car = buildStockModel({ role: 'player', body: 0xffffff, glow: 0x22e0ff }, kit);
  let meshes = 0, tris = 0;
  car.root.traverse((o) => { if (o.isMesh) { meshes++; tris += triangles(o.geometry); } });
  assert.equal(meshes, 14); assert.equal(tris, 2228);
  assert.equal(car.wheels.length, 4); for (const w of car.wheels) assert.ok(w.children[0], 'a wheel has a spinner');
  assert.equal(car.flames.length, 2);
  assert.equal(car.glowMaterials.length, 1); assert.equal(car.bodyMaterials.length, 1);
  assert.equal(car.root.matrixAutoUpdate, false);
  assert.ok(car.glowMaterials[0].userData.glow && car.flames[0].material.userData.glow, 'emitters carry the glow flag');
  assert.ok(!car.glowMaterials.includes(car.flames[0].material) && !car.bodyMaterials.includes(car.flames[0].material), 'the flame material is in neither list');
  const ghost = buildStockModel({ role: 'ghost', body: 0x88ffff, glow: 0x88ffff }, kit);
  assert.equal(ghost.flames.length, 0); assert.deepEqual(ghost.glowMaterials, []); assert.deepEqual(ghost.bodyMaterials, []);
  let ghostMeshes = 0; ghost.root.traverse((o) => { if (o.isMesh) { ghostMeshes++; assert.ok(o.material.transparent && o.material.userData.glow); } });
  assert.equal(ghostMeshes, 12);
  car.dispose(); ghost.dispose(); kit.dispose();
  assert.equal(RIVAL_GLOWS.length, 7);
});
