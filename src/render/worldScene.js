// src/render/worldScene.js — the Stage 2 scene (6.14). Same API as debugScene, plus the look, quality and view settings.
//
// createWorldScene({ pipeline, themes, camera }) -> {
//   scene, loadTrack(track, hooks), setObstacles(defs), update(race, view, dt), setStudioTime(tau), dispose(),
//   setLook(hooks), setQuality(profile), setFogScale(k), setFirstPerson(on), setReducedMotion(on), onEvent(e), info() }
//
// Created once. It owns the Scene, its FogExp2 (restyled, never replaced), the light rig (1 hemisphere, 1 directional,
// 4 point lights; created once, restyled, none casts a shadow) and, per track, the kits that stand on the road. The theme
// hooks own the surroundings: sky, fog and light values, reflections, scenery. Presentation only: it reads the track,
// the obstacle defs and the public race state, never race.aux.
import { Scene, FogExp2, HemisphereLight, DirectionalLight, PointLight, Object3D } from 'three';
import { QUALITY_PROFILES } from './quality.js';
import { prepFrames, buildRings } from './roadProfile.js';
import { createRoad } from './roadBuilder.js';
import { createObstacleSkins } from './obstacleSkins.js';

const CLOCK_WRAP = 3600;                              // s: the render clock keeps shader time precise in a long session
const POINT_LIGHTS = 4;

/**
 * @param {{pipeline: Object, themes: Object, camera: Object}} opts  src/render/pipeline.js, src/themes/themeManager.js,
 *   the PerspectiveCamera (added to the scene so that what hangs on it is drawn).
 */
export function createWorldScene({ pipeline, themes, camera }) {
  const scene = new Scene();
  scene.name = 'world';
  scene.fog = new FogExp2(0x000000, 0.0004);
  const hemi = new HemisphereLight(), sun = new DirectionalLight();
  const points = [];
  for (let i = 0; i < POINT_LIGHTS; i++) { const p = new PointLight(0xffffff, 0, 20, 2); points.push(p); }
  scene.add(hemi, sun, ...points);
  scene.add(camera);
  const lights = { hemi, sun, points };

  let track = null, hooks = null, prep = null, rings = null, road = null, obstacles = null;
  let theme = null;                                   // the theme hooks whose environment stands (main swaps hooks.theme before setLook)
  let profile = pipeline.profile;
  let fogBase = scene.fog.density, fogScale = 1;
  let clock = 0, studioTime = 0;
  let obstacleDefs = [];
  const overrides = [];                               // Object3Ds returned by skinObstacle / buildAnchor, removed on load and look
  const obstacleOverrides = new Map();                // obstacle id -> its theme override (shown only while the obstacle is active)
  let skip = new Set();                               // ids the obstacle kit does not draw

  /** The ThemeBuildContext of contract set 3 (a superset of Stage 1's { track, scene, quality }). */
  const buildContext = () => ({
    track, scene, quality: profile.id, density: profile.density, pipeline, lights: { hemi, sun },
    road: road ? { group: road.group, deck: road.materials.deck, trim: road.materials.trim } : undefined,
  });

  function clearOverrides() {
    for (const o of overrides) o.removeFromParent();
    overrides.length = 0;
    obstacleOverrides.clear();
  }
  /** Ask the theme for its override points. The four built-in themes return null everywhere. */
  function applyOverrides(ctx) {
    clearOverrides();
    theme.skinRoad(ctx);
    for (const d of track.obstacles) {
      const o = theme.skinObstacle(d, ctx);
      if (o && o instanceof Object3D) { scene.add(o); overrides.push(o); obstacleOverrides.set(d.id, o); }
    }
    for (const a of track.anchors) { const o = theme.buildAnchor(a, ctx); if (o && o instanceof Object3D) { scene.add(o); overrides.push(o); } }
    const nextSkip = new Set(obstacleOverrides.keys());
    const changed = nextSkip.size !== skip.size || [...nextSkip].some((id) => !skip.has(id));
    skip = nextSkip;
    if (changed) obstacles.setObstacles(obstacleDefs, skip);
    showOverrides();
  }
  function showOverrides() {
    if (!obstacleOverrides.size) return;
    const active = new Set(obstacleDefs.map((d) => d.id));
    for (const [id, o] of obstacleOverrides) o.visible = active.has(id);
  }
  function environment(ctx) {
    theme.buildEnvironment(ctx);
    fogBase = scene.fog.density;
    scene.fog.density = fogBase * fogScale;
  }

  function clearTrack() {
    clearOverrides();
    if (obstacles) { obstacles.dispose(); obstacles = null; }
    if (road) { road.dispose(); road = null; }
    if (theme) theme.dispose();
    track = null; hooks = null; theme = null; prep = null; rings = null;
  }

  function loadTrack(tr, stageHooks) {
    clearTrack();
    track = tr; hooks = stageHooks; theme = hooks.theme;
    const def = themes.get(theme.id), assets = themes.assets(def.id);
    prep = prepFrames(track);
    rings = buildRings(track, prep);
    road = createRoad({ track, prep, rings, def, assets });
    scene.add(road.group);
    obstacleDefs = track.obstacles;
    road.setObstaclePaint(obstacleDefs);
    obstacles = createObstacleSkins({ track, def });
    scene.add(obstacles.group);
    skip = new Set();
    obstacles.setObstacles(obstacleDefs, skip);
    obstacles.update(studioTime);
    const ctx = buildContext();
    applyOverrides(ctx);
    environment(ctx);
    pipeline.compile(scene, camera);
  }

  function setLook(stageHooks) {
    if (!track) return;
    if (theme && theme !== stageHooks.theme) theme.dispose();
    hooks = stageHooks; theme = hooks.theme;
    const def = themes.get(theme.id), assets = themes.assets(def.id);
    road.setLook(def, assets);
    obstacles.setLook(def);
    const ctx = buildContext();
    applyOverrides(ctx);
    environment(ctx);
    pipeline.compile(scene, camera);
  }

  return {
    scene,
    lights,
    loadTrack,
    setLook,
    /** Shows exactly the obstacles in `defs` (race.obstacles during a race, track.obstacles in the Studio). */
    setObstacles(defs) {
      obstacleDefs = defs;
      if (road) road.setObstaclePaint(defs);
      if (obstacles) { obstacles.setObstacles(defs, skip); showOverrides(); }
    },
    setStudioTime(tau) { studioTime = tau; },
    update(race, view, dt) {
      clock = (clock + dt) % CLOCK_WRAP;
      const tau = race ? race.time : studioTime;
      if (road) road.update(clock, tau);
      if (obstacles) obstacles.update(tau);
      void view;
    },
    setQuality(p) { profile = p || QUALITY_PROFILES.MEDIUM; },
    setFogScale(k) {
      fogScale = k;
      scene.fog.density = fogBase * fogScale;
    },
    setFirstPerson(on) { void on; },
    setReducedMotion(on) { void on; },
    onEvent(e) { void e; },
    info() {
      const r = pipeline.renderer.info;
      return { geometries: r.memory.geometries, textures: r.memory.textures, programs: r.programs ? r.programs.length : 0, obstaclePartCount: obstacles ? obstacles.parts : 0, landmarkPartCount: 0 };
    },
    /** For the art check and the debug overlay. */
    get track() { return track; },
    get rings() { return rings; },
    get prep() { return prep; },
    get road() { return road; },
    get obstacleSkins() { return obstacles; },
    get obstacles() { return obstacleDefs; },
    dispose() {
      clearTrack();
      camera.removeFromParent();
    },
  };
}
