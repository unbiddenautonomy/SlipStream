// src/render/sunShadow.js — the sun's cast shadows (environment rebuild).
//
// createSunShadow({ renderer, sun, scene }) -> { enabled, set({ dir, size }), mark(...roots), receive(...roots), update(camera), dispose() }
//
// One shadow map for the one directional light, over a square of land that travels with the camera: SUN_SHADOW.half
// metres to each side of a point SUN_SHADOW.ahead metres in front of it. The square moves in whole texels, so a shadow's
// edge never crawls while the camera moves. Beyond the square nothing is shadowed by the map: there the land carries its
// own baked sun visibility (terrain.js), which is what tells at that distance.
// A theme turns it on with ThemeDef.sunShadow, a quality level with QualityProfile.shadowMap (0: none). Only lit,
// opaque meshes cast and receive: an emitter, a transparent sheet or a shader effect neither casts nor takes a shadow.
import { PCFShadowMap, Vector3 } from 'three';

export const SUN_SHADOW = Object.freeze({
  half: 220,            // metres: half the side of the shadowed square
  ahead: 150,           // metres from the camera to the square's centre, along its view on the level
  depth: 1600,          // metres the map sees along the sun's rays: a mesa a kilometre up-sun still casts into the square
  bias: -0.00005, normalBias: 0.12, radius: 1.5,
});

const Y = new Vector3(0, 1, 0);

/** May this mesh cast and take a shadow? Lit, opaque, depth-written materials only. */
export function shadowable(o) {
  if (!o.isMesh || !o.material) return false;
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  return mats.every((m) => (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial) && !m.transparent && m.depthWrite !== false && !(m.userData && m.userData.glow));
}

/**
 * @param {{renderer: Object, sun: Object, scene: Object}} opts  the WebGLRenderer, the scene's one DirectionalLight and the Scene.
 */
export function createSunShadow({ renderer, sun, scene }) {
  const dir = new Vector3(0, 1, 0), right = new Vector3(1, 0, 0), up = new Vector3(0, 0, -1), centre = new Vector3(), fwd = new Vector3();
  let enabled = false, size = 0;
  renderer.shadowMap.type = PCFShadowMap;
  scene.add(sun.target);

  /**
   * Every lit, opaque mesh under each root casts and receives (one flagged userData.thin only receives); the land keeps
   * the flags terrain.js gave it. Roots are the world's groups: nothing bound to the camera is ever passed.
   */
  function flag(roots, cast) {
    for (const root of roots) if (root) root.traverse((o) => {
      if (!o.isMesh || (o.name && o.name.startsWith('terrain'))) return;
      const ok = enabled && shadowable(o);
      o.castShadow = ok && cast && !o.userData.thin; o.receiveShadow = ok;
    });
  }
  function mark(...roots) { flag(roots, true); }
  /** The same, but nothing under these roots casts: for what has a shadow of its own (a car's blob) or is too costly to draw twice. */
  function receive(...roots) { flag(roots, false); }

  return {
    get enabled() { return enabled; },
    /**
     * The sun's direction (unit, toward the sun) and the map's size in texels (0 turns the shadows off). Changing
     * whether there are shadows relinks the lit programs: call at load or look time, before the scene is compiled.
     */
    set({ dir: d, size: n }) {
      const on = n > 0 && !!d;
      if (d) { dir.copy(d).normalize(); right.crossVectors(Y, dir).normalize(); up.crossVectors(dir, right); }
      if (on !== enabled || (on && n !== size)) {
        enabled = on; size = on ? n : 0;
        renderer.shadowMap.enabled = on; sun.castShadow = on;
        if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
        if (on) {
          const S = SUN_SHADOW, c = sun.shadow.camera;
          sun.shadow.mapSize.set(n, n); sun.shadow.bias = S.bias; sun.shadow.normalBias = S.normalBias; sun.shadow.radius = S.radius;
          c.left = -S.half; c.right = S.half; c.top = S.half; c.bottom = -S.half; c.near = 1; c.far = S.depth; c.updateProjectionMatrix();
        }
        scene.traverse((o) => { if (o.material) for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.needsUpdate = true; });
      }
      if (!on) { sun.target.position.set(0, 0, 0); sun.target.updateMatrixWorld(); }
    },
    mark, receive,
    /** Each frame: the square follows the camera, a whole texel at a time. */
    update(camera) {
      if (!enabled) return;
      const S = SUN_SHADOW, texel = 2 * S.half / size;
      camera.getWorldDirection(fwd); fwd.y = 0;
      if (fwd.lengthSq() > 1e-6) fwd.normalize();
      centre.setFromMatrixPosition(camera.matrixWorld).addScaledVector(fwd, S.ahead);
      const u = centre.dot(right), v = centre.dot(up);
      centre.addScaledVector(right, Math.round(u / texel) * texel - u).addScaledVector(up, Math.round(v / texel) * texel - v);
      sun.target.position.copy(centre); sun.target.updateMatrixWorld();
      sun.position.copy(centre).addScaledVector(dir, S.depth / 2);
    },
    dispose() {
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
      sun.castShadow = false; renderer.shadowMap.enabled = false; enabled = false;
      sun.target.removeFromParent();
    },
  };
}
