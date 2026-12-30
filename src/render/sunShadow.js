// src/render/sunShadow.js — the sun's cast shadows (environment rebuild).
//
// createSunShadow({ renderer, sun, scene }) -> { enabled, set({ dir, size }), mark(...roots), receive(...roots), moving(...roots),
//                                                touch(), update(camera), stats, dispose() }
//
// One shadow map for the one directional light, over a square of land that travels with the camera: SUN_SHADOW.half
// metres to each side of a point SUN_SHADOW.ahead metres in front of it. The square moves in whole texels, so a shadow's
// edge never crawls while the camera moves. Beyond the square nothing is shadowed by the map: there the land carries its
// own baked sun visibility (terrain.js), which is what tells at that distance.
//
// The world stands still, so its shadows are not drawn again every frame. The map is SUN_SHADOW.margin metres larger than
// the square on each side and stays where it is until the square has crossed that margin, or until something was marked
// again; what moves (`moving`: the obstacles, and the jets of a jet race) is drawn every frame. Two maps make that possible.
// `still` holds the world alone. The light's own map is a copy of it with the movers drawn in and with nothing outside the
// square; each frame it is mended (`patch`) where the square's border passed and where a mover stood or stands, and the
// movers are drawn again. So the picture is the one that drawing everything every frame gives, and the programs and the
// lights see one ordinary shadow map.
//
// A theme turns it on with ThemeDef.sunShadow, a quality level with QualityProfile.shadowMap (0: none). Only lit,
// opaque meshes cast and receive: an emitter, a transparent sheet or a shader effect neither casts nor takes a shadow.
import {
  AlwaysDepth, BufferAttribute, DepthFormat, DepthTexture, DoubleSide, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, LessEqualCompare,
  LinearFilter, Matrix4, Mesh, MeshBasicMaterial, NearestFilter, Object3D, PCFShadowMap, RedFormat, ShaderMaterial, Sphere, UnsignedIntType, Vector3, Vector4, WebGLRenderTarget,
} from 'three';

export const SUN_SHADOW = Object.freeze({
  half: 220,            // metres: half the side of the shadowed square
  ahead: 150,           // metres from the camera to the square's centre, along its view on the level
  depth: 1600,          // metres the map sees along the sun's rays: a mesa a kilometre up-sun still casts into the square
  margin: 12,           // metres the square travels before the world's shadows are drawn again: more margin, a larger map
  patches: 256,         // places in the map mended in one frame; with more movers than that the whole map is copied
  bias: -0.00005, normalBias: 0.12, radius: 1.5,
});

const Y = new Vector3(0, 1, 0);

const PATCH_VERT = 'attribute vec4 rect;\nvoid main() {\n\tgl_Position = vec4( mix( rect.xy, rect.zw, position.xy ), 0.0, 1.0 );\n}';
const PATCH_FRAG = 'uniform highp sampler2D tStill;\nuniform vec4 uSquare;\nvoid main() {\n\tbvec4 on = bvec4( greaterThan( gl_FragCoord.xy, uSquare.xy ), lessThan( gl_FragCoord.xy, uSquare.zw ) );\n\tgl_FragColor = vec4( 1.0 );\n\tgl_FragDepth = all( on ) ? texelFetch( tStill, ivec2( gl_FragCoord.xy ), 0 ).r : 1.0;\n}';

/**
 * WebGLRenderer calls `shadowMap.render(lights, scene, camera)` once per picture, after the matrices and before the lights
 * are read. A light of `owners` draws its map itself at that point; every other light keeps three's own way. When a lost
 * context comes back the renderer has a new shadowMap, and update() hooks that one.
 */
const owners = new WeakMap(), hooked = new WeakSet();
function hook(renderer) {
  const maps = renderer.shadowMap;
  if (hooked.has(maps) || !maps.render) return false;
  const draw = maps.render; hooked.add(maps);
  maps.render = (lights, scene, camera) => {
    const own = lights.length === 1 ? owners.get(lights[0]) : null;
    if (own && maps.enabled) { if (maps.autoUpdate || maps.needsUpdate) own(draw.bind(maps), lights, scene, camera); } else draw.call(maps, lights, scene, camera);
  };
  return true;
}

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
  const held = new Vector3(), stats = { still: 0, moving: 0 };      // how often the world's shadows and the movers' have been drawn
  let enabled = false, size = 0, texel = 1, rim = 0, full = 0;       // texels: a side of the square, the margin, a side of the map
  let dirty = true, still = null, movers = [];
  renderer.shadowMap.type = PCFShadowMap;
  scene.add(sun.target);

  // the patches: rectangles of the map, in clip space, that take the depth of `still`. Drawn before the movers
  const quad = new InstancedBufferGeometry(), rects = new InstancedBufferAttribute(new Float32Array(SUN_SHADOW.patches * 4), 4).setUsage(DynamicDrawUsage);
  quad.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3)); quad.setIndex([0, 1, 2, 0, 2, 3]); quad.setAttribute('rect', rects);
  const square = new Vector4(), drawn = new Vector4(), clip = new Vector4();      // the square's borders in the map, in texels: wanted now, and as the light's map was last drawn
  const copy = new ShaderMaterial({ name: 'shadowPatch', uniforms: { tStill: { value: null }, uSquare: { value: square } }, vertexShader: PATCH_VERT, fragmentShader: PATCH_FRAG, depthFunc: AlwaysDepth, colorWrite: false });
  const patch = new Mesh(quad, new MeshBasicMaterial({ side: DoubleSide }));
  patch.castShadow = true; patch.frustumCulled = false; patch.customDepthMaterial = copy;
  patch.onAfterShadow = () => { renderer.state.setScissorTest(true); renderer.state.scissor(clip.set(square.x, square.y, size, size)); };      // the movers stay inside the square; the next setRenderTarget puts the scissor back
  // stand-ins for the scene while a map is drawn: they list some of the scene's children, whose parent stays the scene
  const world = new Object3D(), actors = new Object3D(), keep = () => {};
  const ball = new Sphere(), at = new Matrix4();
  let now = { list: [], sum: 0 }, was = { list: [], sum: 0 };       // the movers' places in the map, four texel numbers each, and a number that changes when one of them moves

  /** Fills `out` with where the movers stand in the map. */
  function places(out) {
    const u0 = held.dot(right), v0 = held.dot(up), mid = full / 2;
    out.list.length = 0; out.sum = 0;
    const add = (geometry, matrix) => {
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      ball.copy(geometry.boundingSphere).applyMatrix4(matrix);
      const u = mid + (ball.center.dot(right) - u0) / texel, v = mid + (ball.center.dot(up) - v0) / texel, r = ball.radius / texel + 1;      // a texel to spare
      if (!(ball.radius > 1e-4) || u + r < 0 || v + r < 0 || u - r > full || v - r > full) return;      // broken (scaled to nothing), or outside the map
      for (let i = 0; i < 16; i++) out.sum = (out.sum * 31.7 + matrix.elements[i]) % 65521;
      out.list.push(u - r, v - r, u + r, v + r);
    };
    for (const root of movers) root.traverseVisible((o) => {
      if (!o.isMesh || !o.castShadow) return;
      if (!o.isInstancedMesh) { add(o.geometry, o.matrixWorld); return; }
      for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, at); add(o.geometry, at.premultiply(o.matrixWorld)); }
    });
  }
  /** What the square's borders passed since the light's map was drawn: a strip at each side of it. */
  function strips() {
    const a = drawn, b = square, x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y), x1 = Math.max(a.z, b.z), y1 = Math.max(a.w, b.w), out = [];
    if (a.x !== b.x) out.push(x0, y0, Math.max(a.x, b.x), y1, Math.min(a.z, b.z), y0, x1, y1);
    if (a.y !== b.y) out.push(x0, y0, x1, Math.max(a.y, b.y), x0, Math.min(a.w, b.w), x1, y1);
    return out;
  }
  const mapOf = (compare) => {
    const map = new WebGLRenderTarget(full, full, { format: RedFormat, minFilter: NearestFilter, magFilter: NearestFilter }), d = new DepthTexture(full, full, UnsignedIntType);      // the colour is never read: the smallest there is
    d.format = DepthFormat;
    if (compare) { d.compareFunction = LessEqualCompare; d.minFilter = d.magFilter = LinearFilter; }      // as three makes its own for PCFShadowMap
    map.depthTexture = d;
    return map;
  };

  /** Draws the maps of one picture (called by hook): the world when the map has moved, then the movers over the mended copy. */
  function draw(render, lights, inScene, camera) {
    const all = dirty || !still, lit = sun.shadow.map || (sun.shadow.map = mapOf(true));
    if (all) {
      if (!still) { still = mapOf(false); copy.uniforms.tStill.value = still.depthTexture; }
      world.children = inScene.children.filter((o) => !movers.includes(o)); sun.shadow.map = still;
      try { render(lights, world, camera); } finally { sun.shadow.map = lit; world.children = []; }
      dirty = false; stats.still++;
    }
    [was, now] = [now, was]; places(now);
    if (!all && now.sum === was.sum && now.list.length === was.list.length && square.equals(drawn)) return;      // nothing moved
    let list = all ? null : [...strips(), ...was.list, ...now.list];
    if (!list || list.length > rects.array.length) list = [0, 0, full, full];
    for (let i = 0; i < list.length; i++) rects.array[i] = 2 * list[i] / full - 1;
    quad.instanceCount = list.length / 4; rects.needsUpdate = true; copy.uniformsNeedUpdate = true;
    actors.children = now.list.length ? [patch, ...movers] : [patch];
    const clear = renderer.clear; renderer.clear = keep;               // the map is mended, not emptied
    try { render(lights, actors, camera); } finally { renderer.clear = clear; actors.children = []; }
    drawn.copy(square); stats.moving++;
  }
  function drop() {
    if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    if (still) { still.dispose(); still = null; }
    dirty = true;
  }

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
    dirty = true;
  }
  function mark(...roots) { flag(roots, true); }
  /** The same, but nothing under these roots casts: for what has a shadow of its own (a car's blob) or is too costly to draw twice. */
  function receive(...roots) { flag(roots, false); }
  /** The roots, children of the scene, whose meshes move: their shadows are drawn every frame. The list replaces the last one. */
  function moving(...roots) { movers = roots.filter(Boolean); dirty = true; }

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
        drop();
        if (on) {
          const S = SUN_SHADOW, c = sun.shadow.camera, most = renderer.capabilities ? renderer.capabilities.maxTextureSize : Infinity;
          texel = 2 * S.half / n; rim = Math.max(0, Math.min(Math.ceil(S.margin / texel), Math.floor((most - n) / 2))); full = n + 2 * rim;      // no room for a margin: drawn every frame
          sun.shadow.mapSize.set(full, full); sun.shadow.bias = S.bias; sun.shadow.normalBias = S.normalBias; sun.shadow.radius = S.radius;
          c.right = c.top = full / 2 * texel; c.left = c.bottom = -c.right; c.near = 1; c.far = S.depth; c.updateProjectionMatrix();
        }
        scene.traverse((o) => { if (o.material) for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.needsUpdate = true; });
      }
      dirty = true;                                    // the sun may stand elsewhere
      if (on) owners.set(sun, draw); else owners.delete(sun);
      if (!on) { sun.target.position.set(0, 0, 0); sun.target.updateMatrixWorld(); }
    },
    mark, receive, moving, stats,
    /** Something that stands still has changed (hidden, shown, replaced): draw the world's shadows again. */
    touch() { dirty = true; },
    /** Each frame: the square follows the camera, a whole texel at a time, and the map follows once the square has crossed its margin. */
    update(camera) {
      if (!enabled) return;
      if (hook(renderer)) drop();
      const S = SUN_SHADOW;
      camera.getWorldDirection(fwd); fwd.y = 0;
      if (fwd.lengthSq() > 1e-6) fwd.normalize();
      centre.setFromMatrixPosition(camera.matrixWorld).addScaledVector(fwd, S.ahead);
      const u = Math.round(centre.dot(right) / texel), v = Math.round(centre.dot(up) / texel);
      let du = u - Math.round(held.dot(right) / texel), dv = v - Math.round(held.dot(up) / texel);
      if (dirty || Math.abs(du) > rim || Math.abs(dv) > rim || Math.abs(centre.dot(dir) - held.dot(dir)) > S.margin) {
        dirty = true; du = dv = 0;
        held.copy(centre).addScaledVector(right, u * texel - centre.dot(right)).addScaledVector(up, v * texel - centre.dot(up));
        sun.target.position.copy(held); sun.target.updateMatrixWorld();
        sun.position.copy(held).addScaledVector(dir, S.depth / 2);
      }
      square.set(rim + du, rim + dv, rim + du + size, rim + dv + size);
    },
    dispose() {
      drop(); owners.delete(sun); quad.dispose(); copy.dispose(); patch.material.dispose();
      sun.castShadow = false; renderer.shadowMap.enabled = false; enabled = false;
      sun.target.removeFromParent();
    },
  };
}
