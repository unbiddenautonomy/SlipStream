// The sun's shadow map is kept while the world stands still (sunShadow.js). Checked against a renderer that only takes notes:
// what is drawn when, and that the mended map always equals the one that drawing everything every frame would give.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, DirectionalLight, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera, REVISION, Scene, Vector3 } from 'three';
import { SUN_SHADOW, createSunShadow } from '../../src/render/sunShadow.js';

const SIZE = 64;

function stage() {
  const calls = [], renderer = { cleared: 0, clear() { renderer.cleared++; }, state: { setScissorTest() {}, scissor() {} } };
  // as WebGLShadowMap.render: binds the light's map, clears it, draws the casters
  const three = () => ({ enabled: false, autoUpdate: true, needsUpdate: false, render(lights, scene) { const c = renderer.cleared; renderer.clear(); calls.push({ map: lights[0].shadow.map, cleared: renderer.cleared > c, drawn: [...scene.children] }); } });
  renderer.shadowMap = three();
  const sun = new DirectionalLight(0xffffff, 1), scene = new Scene(), shadow = createSunShadow({ renderer, sun, scene });
  scene.add(sun);
  const lit = new MeshStandardMaterial(), hill = new Group(), actors = new Group(), box = new BoxGeometry(2, 2, 2);
  hill.add(new Mesh(box, lit)); const im = new InstancedMesh(box, lit, 2); actors.add(im); scene.add(hill, actors);
  im.setMatrixAt(0, new Matrix4().makeTranslation(0, 0, -SUN_SHADOW.ahead)); im.setMatrixAt(1, new Matrix4().makeTranslation(5000, 0, 0));
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1000), at = new Vector3(0, 5, 0);
  const picture = () => { camera.position.copy(at); camera.updateMatrixWorld(); scene.updateMatrixWorld(); shadow.update(camera); calls.length = 0; renderer.shadowMap.render([sun], scene, camera); return calls.slice(); };
  shadow.set({ dir: new Vector3(0.3, 0.8, 0.52).normalize(), size: SIZE }); shadow.mark(hill, actors); shadow.moving(actors);
  return { renderer, three, sun, scene, shadow, hill, actors, im, at, picture, calls, camera };
}

test('sun shadows: the world is drawn once and kept, the movers are drawn when they move', () => {
  const s = stage();
  let c = s.picture();
  assert.equal(c.length, 2, 'the world, then the movers');
  assert.ok(c[0].cleared && c[0].drawn.includes(s.hill) && !c[0].drawn.includes(s.actors), 'the world alone, on an empty map');
  assert.ok(!c[1].cleared && c[1].drawn.includes(s.actors) && !c[1].drawn.includes(s.hill), 'the movers, over what is there');
  assert.ok(c[0].map !== c[1].map && c[1].map === s.sun.shadow.map, 'the lights read the second map');
  assert.equal(s.renderer.clear.name, 'clear', 'the renderer has its own clear back'); assert.ok(s.hill.parent === s.scene && s.actors.parent === s.scene);
  assert.equal(s.picture().length, 0, 'nothing moved: nothing is drawn');
  s.im.setMatrixAt(0, new Matrix4().makeTranslation(1, 0, -SUN_SHADOW.ahead));
  c = s.picture(); assert.equal(c.length, 1); assert.ok(!c[0].cleared && c[0].drawn.includes(s.actors), 'a mover moved: only the movers');
  s.im.setMatrixAt(1, new Matrix4().makeTranslation(5001, 0, 0)); assert.equal(s.picture().length, 0, 'a mover far from the map does not count');
  s.at.x += 100; c = s.picture(); assert.ok(c.length === 2 && c[0].cleared, 'the square left the map: the world again');
  s.shadow.touch(); assert.equal(s.picture().length, 2, 'something still was changed');
  s.shadow.mark(s.hill); assert.equal(s.picture().length, 2, 'something was marked');
});

test('sun shadows: another light, a pass without shadows and a renewed renderer are left to three', () => {
  const s = stage(); s.picture();
  const other = new DirectionalLight(); s.calls.length = 0;
  s.renderer.shadowMap.render([other], s.scene, s.camera); assert.ok(s.calls.length === 1 && s.calls[0].drawn.includes(s.actors), 'a light that is not ours is drawn whole');
  s.shadow.touch(); s.renderer.shadowMap.autoUpdate = false; s.calls.length = 0;
  s.renderer.shadowMap.render([s.sun], s.scene, s.camera); assert.equal(s.calls.length, 0, 'the reflections take the shadow as it is');
  s.renderer.shadowMap.autoUpdate = true; assert.equal(s.picture().length, 2);
  s.renderer.shadowMap = s.three(); s.renderer.shadowMap.enabled = true;      // what a restored context gives
  assert.equal(s.picture().length, 2, 'the new one is hooked, and both maps are drawn again');
  s.shadow.dispose(); s.calls.length = 0; s.renderer.shadowMap.render([s.sun], s.scene, s.camera); assert.equal(s.calls.length, 1, 'after dispose() three draws as ever');
});

test('sun shadows: the mended map equals a map drawn afresh, wherever the camera goes', () => {
  const s = stage(), FAR = 1; let light = null, stillId = 0, w = 0, slides = 0, redraws = 0;
  const step = (dx, dz) => {
    s.at.x += dx; s.at.z += dz;
    const calls = s.picture();
    if (calls.length && calls[0].cleared) { stillId++; redraws++; } else if (calls.length) slides++;
    const last = calls.at(-1); if (!last) return;
    w = last.map.width; if (!light) light = new Array(w * w).fill(-1);
    const patch = last.drawn[0], r = patch.geometry.attributes.rect.array, q = patch.customDepthMaterial.uniforms.uSquare.value;
    assert.equal(patch.customDepthMaterial.depthFunc, 1, 'AlwaysDepth: a patch overwrites');
    const inside = (x, y) => x + 0.5 > q.x && y + 0.5 > q.y && x + 0.5 < q.z && y + 0.5 < q.w;
    for (let i = 0; i < patch.geometry.instanceCount; i++) {
      const [x0, y0, x1, y1] = [...r.slice(i * 4, i * 4 + 4)].map((c) => (c + 1) / 2 * w);
      for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) if (x + 0.5 > x0 && x + 0.5 < x1 && y + 0.5 > y0 && y + 0.5 < y1) light[y * w + x] = inside(x, y) ? stillId + 1 : FAR;
    }
    assert.equal(q.z - q.x, SIZE, 'the square keeps its size');
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) assert.equal(light[y * w + x], inside(x, y) ? stillId + 1 : FAR, `texel ${x},${y}`);
  };
  step(0, 0);
  const walk = [[7, 0], [0, 7], [-7, -7], [3, 9], [9, 3], [0, -15], [-14, 2], [5, 5], [60, -80], [1, 1], [-8, 8], [8, -8]];
  for (let i = 0; i < 4; i++) for (const [x, z] of walk) step(x, z);
  assert.ok(slides > 8 && redraws > 4, `both ways were seen: ${slides} slides, ${redraws} redraws`);
});

test('sun shadows: the square lies where it did when it was drawn every frame', () => {
  const s = stage(), texel = 2 * SUN_SHADOW.half / SIZE, right = new Vector3().crossVectors(new Vector3(0, 1, 0), new Vector3(0.3, 0.8, 0.52)).normalize();
  for (let i = 0; i < 40; i++) {
    s.at.x += 3.7; s.at.z -= 2.1; s.shadow.touch(); const calls = s.picture(), q = calls.at(-1).drawn[0].customDepthMaterial.uniforms.uSquare.value, exact = s.sun.target.position.dot(right) / texel;
    s.at.x += 4; const c2 = s.picture().at(-1); if (!c2) continue;
    const q2 = c2.drawn[0].customDepthMaterial.uniforms.uSquare.value, w = c2.map.width;
    const want = Math.round(new Vector3().copy(s.at).add(new Vector3(0, 0, -SUN_SHADOW.ahead)).dot(right) / texel), got = Math.round(s.sun.target.position.dot(right) / texel) + q2.x + SIZE / 2 - w / 2;
    assert.equal(got, want, 'snapped to the texel nearest the wanted centre'); assert.ok(Number.isFinite(exact) && q);
  }
});

test('sun shadows: the reuse was written against this three', () => {
  // it stands in for WebGLShadowMap.render and counts on it calling renderer.clear() once for a map and drawing the scene
  // argument's children: read WebGLShadowMap.js again before raising this number
  assert.equal(REVISION, '187');
});
