// src/render/postcards.js — the pictures in the menus: the four worlds, the player's car and the cups' trophies, photographed
// from the game's own pieces while the menu is up. No picture file is loaded: this is where they come from.
//
// createPostcards({ pipeline, carModel }) -> { world(themeId), car(loadout), trophy(metal), dispose() }   each a promise of a <canvas>
//   carModel(request): the garage hooks' createShipModel
//   world: 640 x 480, a road, a car and that world's own landforms under its own sky (kept, the same canvas every time)
//   car: 640 x 320 and trophy: 240 x 280, cut out (the background is clear)
//
// A picture is one small scene, drawn once into a target of its own and read back. Its programs are linked in the
// background first, and one picture is made at a time, so the race behind the menu does not stop for it.
// The scenes stand far above the ground, out of reach of a world's haze (haze.js is one set of uniforms for everything).
import {
  Scene, PerspectiveCamera, Group, Mesh, MeshStandardMaterial, MeshBasicMaterial, BufferGeometry, Float32BufferAttribute, PlaneGeometry, SphereGeometry, LatheGeometry,
  TorusGeometry, CylinderGeometry, BoxGeometry, Vector2, Vector3, Color, FogExp2, HemisphereLight, DirectionalLight, WebGLRenderTarget, HalfFloatType, BackSide,
} from 'three';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { THEME_DEFS } from '../themes/themeManager.js';
import { createSkyMaterial } from '../themes/skyShader.js';
import { modelShape, MODEL_SURFACES } from './modelKit.js';
import { surfaceMaterial } from './scenery.js';
import { bakedMaterial, glowMaterial } from './modelMaterials.js';

const HEIGHT = 2000;                   // metres: where the little scenes stand
const REST = 120;                      // milliseconds between two pictures, for the race behind the menu
const CAR_LIFT = 0.35;                 // metres: a car model's origin over the road
/**
 * One world's picture, seen along -z. turn: which way the camera faces in the world (its sky and its sun stay where they
 * are); bend: metres the road has moved sideways 100 m out; pieces: [model, x, z, scale, turn, y]; car: chassis, paint, x, z, turn.
 */
const CARDS = Object.freeze({
  cyber_grid: { turn: 0.0, bend: 9, fog: 0.0016, land: null, rail: 0x6c6470, car: ['basilisk_xp', 'racing_red', 1.7, -8.4, 2.72], pieces: [
    ['tower_octa', -118, -250, 1.0, 0.3, -150], ['tower_needle', 64, -330, 1.0, 0.2, -150], ['tower_setback', 150, -260, 1.2, 0.5, -160], ['tower_slab', -210, -330, 1.3, 0.9, -150],
    ['tower_block', -52, -470, 1.2, 0.4, -140], ['tv_tower', 8, -640, 1.1, 0, -150], ['tower_octa', 262, -430, 1.2, 1.1, -150], ['tower_setback', -300, -520, 1.4, 0.1, -140], ['tower_needle', -160, -700, 1.1, 0, -120]] },
  astral_vortex: { turn: -2.42, bend: -16, fog: 0.0002, land: null, rail: 0x5a5270, car: ['obsidian_r', 'solar_gold', -1.6, -8.4, -2.72], pieces: [
    ['asteroid_a', 42, -120, 15, 0.7, 13], ['asteroid_d', -70, -190, 30, 2.1, 16], ['quartz_a', -25, -92, 9, 0.6, -7], ['asteroid_c', 116, -240, 26, 1.2, -6], ['quartz_b', 30, -150, 12, 1.9, -16],
    ['asteroid_b', -8, -330, 26, 3.0, 56], ['asteroid_d', 150, -420, 44, 0.4, 60], ['quartz_c', -128, -240, 20, 0.3, -22], ['debris_quartz_a', 13, -46, 1.8, 0.4, 5.5], ['debris_b', -15, -52, 1.7, 1.4, 6.5]] },
  solar_ruins: { turn: 1.95, bend: 14, fog: 0.0007, land: 0xb9713f, rail: 0x9b8b78, car: ['interceptor_v8', 'sunset_orange', 1.7, -8.4, 2.72], pieces: [
    ['butte_a', -120, -330, 1.0, 0.4, 0], ['mesa_a', 190, -460, 0.9, 1.2, 0], ['canyon_wall_b', -270, -300, 0.9, 0.9, 0], ['butte_a', 92, -640, 1.2, 2.0, 0], ['mesa_b', -60, -1500, 2.4, 0.3, 0],
    ['tree_juniper_a', -13, -38, 1.5, 0, 0], ['scrub_b', 11.5, -25, 1.6, 0, 0], ['rock_slab_a', -15, -26, 1.6, 0.6, 0], ['scrub_a', -11.5, -20, 1.3, 1, 0], ['rock_chunk_b', 14, -44, 1.8, 0, 0], ['tree_dead_a', 21, -62, 1.8, 0, 0]] },
  arctic_overdrive: { turn: 0.12, bend: -12, fog: 0.0009, land: 0xa9bccb, rail: 0x8d9aa6, car: ['riptide_rs', 'cobalt_blue', -1.6, -8.4, -2.72], pieces: [
    ['peak_polar_a', 40, -1250, 0.95, 0.5, -20], ['peak_polar_a', -640, -1500, 1.0, 2.2, -20], ['iceberg_a', 96, -300, 0.55, 0.4, -4], ['ice_spire_a', -46, -150, 17, 0.2, 0], ['ice_spire_b', 58, -190, 15, 1.1, 0],
    ['snow_pine_a', -14, -40, 1.25, 0, 0], ['snow_pine_c', -20, -52, 1.4, 1, 0], ['snow_pine_b', 16, -46, 1.35, 2, 0], ['snow_pine_a', 23, -64, 1.5, 0.5, 0], ['snow_pine_c', 14, -78, 1.3, 2.4, 0], ['snow_rock_a', -11.5, -24, 1.6, 0, 0], ['snow_rock_b', 12, -30, 1.5, 0.7, 0]] },
});
const METALS = Object.freeze({ gold: 0xf0b63a, silver: 0xd3d7de, bronze: 0xb9703c, locked: 0x6b565b });

const roadX = (bend, z) => bend * (z / 100) * (z / 100) * (z < 0 ? 1 : 0);
/** A strip that lies along the road between two distances from its middle, one colour per stretch. */
function strip(list, bend, x0, x1, y, zFrom, zTo, step, colour) {
  const c = new Color();
  for (let z = zFrom; z > zTo; z -= step) {
    const n = z - step, a = roadX(bend, z), b = roadX(bend, n), hex = colour(Math.round((zFrom - z) / step));
    if (hex === null) continue;
    c.setHex(hex);
    for (const [x, zz] of [[a + x0, z], [a + x1, z], [b + x1, n], [a + x0, z], [b + x1, n], [b + x0, n]]) { list.pos.push(x, y, zz); list.col.push(c.r, c.g, c.b); list.nor.push(0, 1, 0); }
  }
}
function roadGeometry(bend, rail) {
  const l = { pos: [], col: [], nor: [] }, far = -900;
  strip(l, bend, -7.2, 7.2, 0, 8, far, 4, () => 0x2b2a2e);
  for (const s of [-1, 1]) {
    strip(l, bend, s > 0 ? 7.2 : -8.1, s > 0 ? 8.1 : -7.2, 0.05, 8, -420, 2.6, (i) => (i % 2 ? 0xd8d4cf : 0xb3121f));
    strip(l, bend, s > 0 ? 6.75 : -6.95, s > 0 ? 6.95 : -6.75, 0.02, 8, far, 4, () => 0xc9c6c0);
    strip(l, bend, s > 0 ? 8.9 : -9.0, s > 0 ? 9.0 : -8.9, 0.75, 8, -420, 4, () => rail);
  }
  strip(l, bend, -0.09, 0.09, 0.02, 8, -500, 3, (i) => (i % 3 === 0 ? 0xc9c6c0 : null));
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(l.pos, 3)); g.setAttribute('normal', new Float32BufferAttribute(l.nor, 3)); g.setAttribute('color', new Float32BufferAttribute(l.col, 3));
  return g;
}

export function createPostcards({ pipeline, carModel }) {
  const { renderer } = pipeline, output = new OutputPass(); output.renderToScreen = false;
  const kept = new Map();              // theme id or metal -> the promise of its canvas
  const rooms = [];                    // the two rooms' reflections: for paint, and for the trophies' polished metal
  let queue = Promise.resolve(), closed = false;

  /** What paint and metal mirror in these pictures: a dim room with soft windows. `metal`: with a warm floor and a wide window in front, since a bare metal shows nothing but its room. */
  function room(metal = false) {
    if (rooms[+metal]) return rooms[+metal];
    const s = new Scene(), box = new BoxGeometry(1, 1, 1), mats = [], add = (w, h, d, x, y, z, hex, k) => { const m = new MeshBasicMaterial({ color: new Color(hex).multiplyScalar(k) }); mats.push(m); const b = new Mesh(box, m); b.scale.set(w, h, d); b.position.set(x, y, z); s.add(b); };
    const shell = new MeshBasicMaterial({ color: new Color(0x2a1a1c), side: BackSide }), ball = new SphereGeometry(40, 16, 12); s.add(new Mesh(ball, shell));
    add(16, 0.2, 9, 0, 14, 0, 0xfff4e8, 7); add(0.2, 7, 14, -16, 5, 2, 0xffc890, 4); add(0.2, 5, 14, 16, 4, -2, 0xffe9dc, 3); add(12, 3, 0.2, 0, 4, 17, 0xffffff, 2);
    if (metal) { add(9, 16, 0.2, -9, 0, 18, 0xfff0dc, 3.2); add(4, 14, 0.2, 9, 0, 18, 0xffe0c8, 1.8); add(40, 0.2, 40, 0, -9, 0, 0xa8958c, 0.5); }
    rooms[+metal] = pipeline.makeEnvironment(s, 0.03);
    box.dispose(); ball.dispose(); shell.dispose(); for (const m of mats) m.dispose();
    return rooms[+metal];
  }
  /** The soft shadow a car stands on. */
  function shadow(own) {
    const pos = [0, 0, 0], col = [0, 0, 0, 0.92], index = [], n = 40;
    for (const [k, alpha] of [[0.62, 0.8], [1, 0]]) for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2, c = Math.cos(a), q = Math.sin(a), e = (c * c * c * c + q * q * q * q) ** -0.25; pos.push(1.45 * k * e * c, 0, 2.75 * k * e * q); col.push(0, 0, 0, alpha); }
    for (let i = 0; i < n; i++) { const a = 1 + i, b = 1 + ((i + 1) % n); index.push(0, b, a, a, b, b + n, a, b + n, a + n); }
    const g = own(new BufferGeometry()); g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setAttribute('color', new Float32BufferAttribute(col, 4)); g.setIndex(index);
    return new Mesh(g, own(new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, fog: false })));
  }

  /** Draw a scene once and hand it over as a canvas. */
  async function shoot(scene, camera, w, h) {
    const target = new WebGLRenderTarget(w, h, { type: HalfFloatType, samples: 4 }), flat = new WebGLRenderTarget(w, h, { depthBuffer: false });
    const inTarget = (f) => { const before = renderer.getRenderTarget(), alpha = renderer.getClearAlpha(); renderer.setClearAlpha(0); renderer.setRenderTarget(target); try { return f(); } finally { renderer.setRenderTarget(before); renderer.setClearAlpha(alpha); } };
    try {
      await inTarget(() => renderer.compileAsync(scene, camera));
      if (closed) return null;
      inTarget(() => { renderer.clear(); renderer.render(scene, camera); output.render(renderer, flat, target); });
      const px = new Uint8Array(w * h * 4);
      await renderer.readRenderTargetPixelsAsync(flat, 0, 0, w, h, px);
      const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
      const g = canvas.getContext('2d'), img = g.createImageData(w, h);
      for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
      g.putImageData(img, 0, 0);
      return canvas;
    } finally { target.dispose(); flat.dispose(); }
  }
  /** One picture after another. `make` returns { scene, camera, w, h, free() }. A picture that fails is left out. */
  function take(make) {
    const job = queue.then(async () => {
      await new Promise((go) => setTimeout(go, REST));
      if (closed) return null;
      const c = make();
      try { return await shoot(c.scene, c.camera, c.w, c.h); } finally { c.free(); }
    }).catch((err) => { console.warn('[slipstream] a menu picture could not be made', err); return null; });
    queue = job;
    return job;
  }

  function worldScene(id) {
    const def = THEME_DEFS[id], card = CARDS[id], scene = new Scene(), stage = new Group(), camera = new PerspectiveCamera(44, 4 / 3, 0.2, 4000), owned = [], own = (x) => { owned.push(x); return x; };
    stage.position.y = HEIGHT; stage.rotation.y = card.turn; scene.add(stage);
    scene.fog = new FogExp2(def.fog, card.fog);
    const dome = new Mesh(own(new SphereGeometry(100, 32, 16)), own(createSkyMaterial(def))); dome.frustumCulled = false; dome.renderOrder = -10; scene.add(dome);
    const sun = new DirectionalLight(def.sunColor, def.sunI); sun.position.copy(def.sunDir).multiplyScalar(100); scene.add(sun, new HemisphereLight(def.hemiSky, def.hemiGround, def.hemiI * 1.25));
    scene.environment = room().texture; scene.environmentIntensity = 0.35;

    const road = new Mesh(own(roadGeometry(card.bend, card.rail)), own(new MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 }))); stage.add(road);
    if (card.land !== null) { const land = new Mesh(own(new PlaneGeometry(6000, 6000).rotateX(-Math.PI / 2)), own(new MeshStandardMaterial({ color: card.land, roughness: 1 }))); land.position.y = -0.12; stage.add(land); }
    const mats = new Map(), kit = def.scenery;
    const matOf = (key, vc) => { const k = key + vc; if (!mats.has(k)) mats.set(k, own(surfaceMaterial((vc && kit.modelSurfaces?.[key]) || (vc ? MODEL_SURFACES[key] ?? kit.surfaces[key] : kit.surfaces[key] ?? MODEL_SURFACES[key]) || MODEL_SURFACES.concrete, vc))); return mats.get(k); };
    for (const [model, x, z, scale, turn, y] of card.pieces) {
      const shape = modelShape(model); if (!shape) continue;
      const g = new Group(); g.position.set(x + roadX(card.bend, z), y, z); g.rotation.set(shape.anchor === 'centre' ? turn * 0.7 : 0, turn, 0); g.scale.setScalar(scale); stage.add(g);
      const list = shape.surfaces.map((k) => (shape.maps?.[k] ? own(bakedMaterial(shape.maps[k], kit.modelSurfaces?.[k] ?? MODEL_SURFACES[k] ?? {})) : matOf(k, !!shape.body.attributes.color)));
      g.add(new Mesh(shape.body, list.length === 1 ? list[0] : list));
      if (shape.accent) g.add(new Mesh(shape.accent, own(new MeshBasicMaterial({ color: 0xff3020 }))));
      if (shape.rim) g.add(new Mesh(shape.rim, own(glowMaterial(0.7))));
    }
    const [chassis, paint, cx, cz, turn] = card.car, car = carModel({ vehicleType: 'car', quality: 'MEDIUM', role: 'rival', loadout: { parts: { chassis }, liveryId: paint }, glow: 0xfff0dc, envMap: room().texture, envMapIntensity: 0.9 });
    if (car) { car.root.position.set(cx, CAR_LIFT, cz); car.root.rotation.y = turn; const under = shadow(own); under.position.set(cx, 0.035, cz); under.rotation.y = turn; stage.add(car.root, under); }
    stage.updateMatrixWorld(true);
    camera.position.copy(stage.localToWorld(new Vector3(-0.2 * Math.sign(cx), 1.35, 0))); camera.lookAt(stage.localToWorld(new Vector3(cx * 0.9, 0.55, -20))); camera.updateMatrixWorld();
    return { scene, camera, w: 640, h: 480, free() { if (car) { car.root.removeFromParent(); car.dispose(); } for (const o of owned) o.dispose(); } };
  }
  function carScene(loadout) {
    const scene = new Scene(), camera = new PerspectiveCamera(6.7, 2, 0.1, 60);
    scene.environment = room().texture; scene.environmentIntensity = 0.9;
    const owned = [], key = new DirectionalLight(0xfff2e4, 1.3), rim = new DirectionalLight(0xff9a5c, 2.6); key.position.set(-3, 6, 5); rim.position.set(5, 3, -5); scene.add(key, rim, new HemisphereLight(0xffe6da, 0x2a0d12, 0.35));
    const car = carModel({ vehicleType: 'car', quality: 'HIGH', role: 'player', loadout, glow: 0xffffff, envMap: room().texture, envMapIntensity: 1.1 });
    const under = shadow((x) => { owned.push(x); return x; });
    car.root.rotation.y = under.rotation.y = Math.PI - 0.78; under.position.y = 0.02 - CAR_LIFT; scene.add(car.root, under);
    camera.position.set(0, 2.1, 22); camera.lookAt(0, 0.22, 0); camera.updateMatrixWorld(); scene.updateMatrixWorld(true);
    return { scene, camera, w: 640, h: 320, free() { car.root.removeFromParent(); car.dispose(); for (const o of owned) o.dispose(); } };
  }
  function trophyScene(metal) {
    const scene = new Scene(), camera = new PerspectiveCamera(24, 240 / 280, 0.1, 40), locked = metal === 'locked';
    const mat = new MeshStandardMaterial({ color: METALS[metal], metalness: locked ? 0.6 : 1, roughness: locked ? 0.55 : 0.2 }), foot = new MeshStandardMaterial({ color: 0x17090c, roughness: 0.4, metalness: 0.2 });
    scene.environment = room(true).texture; scene.environmentIntensity = locked ? 0.5 : 1.25;
    const key = new DirectionalLight(0xfff2e0, 2); key.position.set(-3, 5, 5); scene.add(key);
    // the cup in the logo's manner: a wide bowl on a waisted stem, square shoulders on the handles, a stepped foot
    const profile = [[0, 0.62], [0.16, 0.62], [0.12, 0.72], [0.09, 0.95], [0.13, 1.06], [0.10, 1.12], [0.30, 1.26], [0.55, 1.52], [0.68, 1.90], [0.72, 2.36], [0.78, 2.42], [0.78, 2.48], [0.68, 2.48], [0.62, 1.92], [0.45, 1.55], [0, 1.36]].map(([x, y]) => new Vector2(x, y));
    const parts = [[new LatheGeometry(profile, 56), mat], [new CylinderGeometry(0.34, 0.42, 0.14, 8), mat, 0.55], [new CylinderGeometry(0.50, 0.58, 0.40, 8), foot, 0.28], [new CylinderGeometry(0.62, 0.66, 0.10, 8), mat, 0.04]];
    for (const [g, m, y = 0] of parts) { const o = new Mesh(g, m); o.position.y = y; scene.add(o); }
    const ear = new TorusGeometry(0.36, 0.055, 12, 6, Math.PI * 1.15); parts.push([ear]);
    for (const s of [-1, 1]) { const o = new Mesh(ear, mat); o.position.set(s * 0.70, 1.98, 0); o.rotation.z = s > 0 ? -Math.PI * 0.56 : Math.PI * 0.41; scene.add(o); }
    camera.position.set(0.9, 2.1, 7.4); camera.lookAt(0, 1.24, 0); camera.updateMatrixWorld(); scene.updateMatrixWorld(true);
    return { scene, camera, w: 240, h: 280, free() { for (const [g] of parts) g.dispose(); mat.dispose(); foot.dispose(); } };
  }
  const keep = (key, make) => { if (!kept.has(key)) kept.set(key, take(make)); return kept.get(key); };
  return {
    world: (id) => keep(id, () => worldScene(id)),
    trophy: (metal) => keep(metal, () => trophyScene(metal)),
    car: (loadout) => take(() => carScene(loadout)),
    dispose() { closed = true; output.dispose(); for (const e of rooms) if (e) e.dispose(); kept.clear(); },
  };
}
