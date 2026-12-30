// The groups of neighbours that the road furniture and the scenery are drawn in (cells.js): nothing may be lost, doubled or left out of sight.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, Frustum, InstancedMesh, Matrix4, MeshBasicMaterial, PerspectiveCamera, Sphere, Vector3 } from 'three';
import { buildCatalog, CATALOG_MASTER_SEED } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { createScenery } from '../../src/render/scenery.js';
import { CELL, cellSize, cellsOf, bounded } from '../../src/render/cells.js';

const ring = (n, r = 500) => Array.from({ length: n }, (_, i) => [Math.cos((i / n) * 2 * Math.PI) * r, 0, Math.sin((i / n) * 2 * Math.PI) * r]);

test('cells: every instance is in one cell, in rising order, and no cell is over its size', () => {
  for (const [n, most] of [[1, 5], [5, 5], [6, 5], [997, 40], [64, 1]]) {
    const cells = cellsOf(ring(n), most);
    assert.deepEqual(cells.flat().sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i), `${n} by ${most}: each index once`);
    for (const c of cells) { assert.ok(c.length > 0 && c.length <= most); assert.deepEqual(c, [...c].sort((a, b) => a - b)); }
  }
  assert.deepEqual(cellsOf([], 4), []);
  const same = Array.from({ length: 50 }, () => [1, 2, 3]);
  assert.equal(cellsOf(same, 8).flat().length, 50, 'points in one place are still split');
});

test('cells: a cell is a neighbourhood', () => {
  const pts = ring(1024), cells = cellsOf(pts, 32);
  for (const c of cells) { const w = Math.max(...c.map((i) => pts[i][0])) - Math.min(...c.map((i) => pts[i][0])); assert.ok(w < 260, `a cell of a 1000 m ring is ${w} m wide`); }
});

test('cells: the size follows the triangles and the draw calls, and a short list stays whole', () => {
  assert.equal(cellSize(5000, 200), CELL.triangles / 200);
  assert.equal(cellSize(5000, 200, 2), CELL.triangles / 100);
  assert.equal(cellSize(CELL.fewest, 1e9), CELL.fewest); assert.equal(cellSize(100, 1e9), 1);
  assert.equal(cellSize(200, 200), 200, 'less than a few cells: one mesh');
});

test('cells: a mesh is culled by where its instances are, not by its shape at the origin', () => {
  const im = new InstancedMesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial(), 2);
  im.setMatrixAt(0, new Matrix4().makeTranslation(100, 0, 0)); im.setMatrixAt(1, new Matrix4().makeTranslation(110, 0, 0));
  bounded(im); im.updateMatrixWorld(true);
  const cam = new PerspectiveCamera(60, 1, 0.1, 1000), f = new Frustum(), m = new Matrix4();
  const sees = (x) => { cam.lookAt(x, 0, 0); cam.updateMatrixWorld(true); f.setFromProjectionMatrix(m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); return im.intersectsFrustum(f); };
  assert.ok(sees(1)); assert.ok(!sees(-1), 'behind the camera');
});

test('cells: the scenery keeps every piece, its density and its bounds', () => {
  for (const themeId of Object.keys(THEME_DEFS)) {
    const kit = THEME_DEFS[themeId].scenery; if (!kit) continue;
    const track = buildTrack(buildCatalog(CATALOG_MASTER_SEED, {}).find((c) => c.themeId === themeId)), s = createScenery({ track, kit, density: 1, groundY: -400 });
    const count = () => s.group.children.reduce((n, im) => n + im.count, 0), all = count(), m = new Matrix4(), p = new Vector3();
    for (const im of s.group.children) {
      assert.ok(im.frustumCulled && im.boundingSphere, 'culled by its instances');
      const near = new Sphere(im.boundingSphere.center, im.boundingSphere.radius + 1e-3);
      for (let i = 0; i < im.count; i++) { im.getMatrixAt(i, m); assert.ok(near.containsPoint(p.setFromMatrixPosition(m)), 'an instance outside the bounds'); }
      assert.ok(im.boundingSphere.radius < 6000);
    }
    s.setDensity(0); assert.equal(count(), 0, 'none at density 0'); s.setDensity(1); assert.equal(count(), all, 'and all of them back');
    s.dispose();
  }
});
