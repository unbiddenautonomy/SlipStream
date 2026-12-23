// scripts/lib/testParts.mjs — a part file for tests that do not load the real ones.
//
// The green car's parts exist only as model files (src/garage/carFiles.js). Without its file a part stands in as the
// default part of its slot, so in Node every build of the catalog would be drawn as the same car. adoptTestWheel()
// adopts one small wheel of the standard's shape, which gives the builds that carry it a shape of their own, as they
// have in the game.
import assert from 'node:assert/strict';
import { Group, Object3D, Mesh, BoxGeometry, CylinderGeometry, MeshStandardMaterial } from 'three';
import { adoptPart } from '../../src/garage/partStandard.js';

export function adoptTestWheel(id = 'vortex_blades', { radius = 0.30, width = 0.24 } = {}) {
  const mat = (name) => { const m = new MeshStandardMaterial(); m.name = name; return m; };
  const root = new Group(), w = new Object3D(); w.name = 'wheel'; Object.assign(w.userData, { radius, width });
  const tyre = new Mesh(new CylinderGeometry(radius, radius, width, 24).rotateZ(Math.PI / 2), mat('ss_tyre')), spoke = new Mesh(new BoxGeometry(0.02, radius * 1.2, 0.04), mat('ss_rim'));
  tyre.name = 'tyre'; spoke.name = 'spoke'; spoke.position.set(width / 2 - 0.02, 0, 0); w.add(tyre, spoke); root.add(w);
  assert.deepEqual(adoptPart('wheels', id, root).issues.errors, []);
}
