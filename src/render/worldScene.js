// src/render/worldScene.js — the Stage 2 scene (6.14). Same API as debugScene, plus the look, quality and view settings.
//
// createWorldScene({ pipeline, themes, camera }) -> {
//   scene, loadTrack(track, hooks), setObstacles(defs), update(race, view, dt), setStudioTime(tau), dispose(),
//   setLook(hooks), setQuality(profile), setFogScale(k), setFirstPerson(on), setReducedMotion(on), onEvent(e), onContact(feel), info(),
//   setJetRace({ elements, corridor } | null) }
// Stage 4: in a jet race the rings, aerial hazards and corridor cues are drawn (jetElementSkins.js), and every landmark,
// sign or scenery instance that reaches inside the jet corridor is hidden until the race ends (jetCorridor.js).
//
// Created once. It owns the Scene, its FogExp2 (restyled, never replaced), the light rig (1 hemisphere, 1 directional,
// 4 point lights; created once, restyled; the directional one casts shadows where the look and the quality ask: sunShadow.js), the cockpit visor (camera-bound, created once) and, per
// track, the kits that stand on the road: road, signs, obstacle skins, landmarks, ships, car trails, combat effects, contact effects. The theme hooks own the surroundings: sky, fog and light values, reflections,
// scenery. Presentation only: it reads the track, the obstacle defs and the public race state, never race.aux.
// update order (4.3): render clock, tau, road, obstacles (at tau), signs, landmarks, ships, effects, target, visor;
// nothing reads the camera pose.
import { Scene, FogExp2, HemisphereLight, DirectionalLight, PointLight, Object3D } from 'three';
import { QUALITY_PROFILES } from './quality.js';
import { prepFrames, buildRings } from './roadProfile.js';
import { createRoad } from './roadBuilder.js';
import { createObstacleSkins } from './obstacleSkins.js';
import { createTrackSigns } from './trackSigns.js';
import { createLandmarks } from './anchors.js';
import { createJetElementSkins } from './jetElementSkins.js';
import { hideInCorridor, restoreHidden, meshesOf } from './jetCorridor.js';
import { createShipRig } from './shipRig.js';
import { createCarTrails } from './carTrails.js';
import { createCombatVfx } from './combatVfx.js';
import { createDebris } from './debris.js';
import { createContactFx } from './contactFx.js';
import { createCockpitVisor, CAR_VISOR, JET_VISOR } from './cockpitVisor.js';
import { createPitchLadder } from './jetLadder.js';
import { createTipRibbons } from './jetTips.js';
import { pickTarget } from './targeting.js';
import { createRoadFurniture } from './roadFurniture.js';
import { terrainOf, TERRAIN } from './terrain.js';
import { followHaze } from './haze.js';
import { createSunShadow } from './sunShadow.js';
import { groundHeight } from './ground.js';

const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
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
  const sunShadow = createSunShadow({ renderer: pipeline.renderer, sun, scene });   // off until a look with ThemeDef.sunShadow asks for it
  const visor = createCockpitVisor({ camera, scene });   // camera-bound, created once, restyled on load and look
  const ladder = createPitchLadder({ camera });          // Stage 4: the jet canopy's pitch ladder, created once
  const target = { id: -1, distance: 0, kind: 0 };

  let track = null, hooks = null, prep = null, rings = null, road = null, furniture = null, obstacles = null, signs = null, landmarks = null, ships = null, trails = null, vfx = null, debris = null, contactFx = null;
  let jetSkins = null, jetData = null, jetHidden = null;   // Stage 4: the jet race's skins, plan and hidden scenery
  let shipsMarked = 0;                                     // racers' models already flagged for the sun's shadows (markShips)
  let tips = null;                                    // Stage 4: wingtip vapour, in a jet race instead of the car trails
  let theme = null;                                   // the theme hooks whose environment stands (main swaps hooks.theme before setLook)
  let profile = pipeline.profile;
  let fogBase = scene.fog.density, fogScale = 1;
  let clock = 0, studioTime = 0, firstPerson = false, reducedMotion = false;
  let obstacleDefs = [];
  const overrides = [];                               // Object3Ds returned by skinObstacle / buildAnchor, removed on load and look
  const obstacleOverrides = new Map();                // obstacle id -> its theme override (shown only while the obstacle is active)
  let skip = new Set();                               // ids the obstacle kit does not draw
  let anchorSkip = new Set();                         // anchor ids the landmark kit does not draw

  /** The ThemeBuildContext of contract set 3 (a superset of Stage 1's { track, scene, quality }). */
  const buildContext = () => ({
    track, scene, quality: profile.id, density: profile.density, pipeline, lights: { hemi, sun }, jet: !!jetData,
    road: road ? { group: road.group, deck: road.materials.deck, trim: road.materials.trim } : undefined,
  });

  /** Guardrails and piers from the modelled kit, for the look's road skin (roadFurniture.js); rebuilt on every look. */
  function buildFurniture(def) {
    if (furniture) furniture.dispose();
    furniture = createRoadFurniture({ track, rings, def, groundY: def.terrain && !def.terrain.void ? terrainOf(track, def.terrain, jetData ? TERRAIN.vergeJet : TERRAIN.vergeFlat).heightAt : def.ground ? groundHeight(track, def.ground) : null });
    scene.add(furniture.group);
  }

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
    const nextAnchorSkip = new Set();
    for (const a of track.anchors) {
      const o = theme.buildAnchor(a, ctx);
      if (o && o instanceof Object3D) { scene.add(o); overrides.push(o); nextAnchorSkip.add(a.id); }
    }
    const nextSkip = new Set(obstacleOverrides.keys());
    if (!sameSet(nextSkip, skip)) { skip = nextSkip; obstacles.setObstacles(obstacleDefs, skip); }
    // the one exception to "a look change rebuilds no geometry": another set of overridden anchors
    if (!sameSet(nextAnchorSkip, anchorSkip)) { anchorSkip = nextAnchorSkip; buildLandmarks(themes.get(theme.id)); }
    showOverrides();
  }
  function buildLandmarks(def) {
    if (landmarks) landmarks.dispose();
    landmarks = createLandmarks({ track, def, skip: anchorSkip });
    scene.add(landmarks.group);
  }
  function showOverrides() {
    if (!obstacleOverrides.size) return;
    const active = new Set(obstacleDefs.map((d) => d.id));
    for (const [id, o] of obstacleOverrides) o.visible = active.has(id);
  }
  /** A theme's own obstacle is one object: hidden while any of it is down. */
  function hideBrokenOverrides(brokenUntil, tau) {
    for (let i = 0; i < obstacleDefs.length; i++) {
      const id = obstacleDefs[i].id, o = obstacleOverrides.get(id);
      if (o) o.visible = !(brokenUntil[id] > tau);
    }
  }
  function environment(ctx) {
    applySunShadow();                                  // before the build: whether there are shadows is part of every lit program
    theme.buildEnvironment(ctx);
    markShadows();
    fogBase = scene.fog.density;
    scene.fog.density = fogBase * fogScale;
  }
  /** The sun casts shadows when the look asks for it (ThemeDef.sunShadow) and the quality level has a shadow map. */
  function applySunShadow() {
    const def = themes.get(theme.id);
    sunShadow.set({ dir: def.sunShadow ? def.sunDir : null, size: profile.shadowMap || 0 });
  }
  /** Who casts and who receives: the world's own groups, then the racers. */
  function markShadows() {
    sunShadow.mark(road && road.group, furniture && furniture.group, signs && signs.group, obstacles && obstacles.group, landmarks && landmarks.group,
      scene.getObjectByName('scenery'), scene.getObjectByName('groundCover'), ...overrides);
    markShips();
  }
  /**
   * A jet casts on the land it flies over. A car keeps its blob shadow, which grounds it in the shade of a cliff too, and
   * only takes the shade it drives through: eight cars are too many meshes to draw twice. Models are built as racers
   * first appear, so update() calls this again when the group has grown. The obstacles and the jets are all that moves
   * among the casters: whatever else casts stands still, and its shadow is not drawn again every frame.
   */
  function markShips() {
    sunShadow.moving(obstacles && obstacles.group, ...obstacleOverrides.values(), jetData && ships && ships.group);
    if (!ships) { shipsMarked = 0; return; }
    if (jetData) sunShadow.mark(ships.group); else sunShadow.receive(ships.group);
    shipsMarked = ships.group.children.length;
  }

  /** Hide the scenery, landmarks and signs that reach inside the jet corridor (again after a look change rebuilt them). */
  function applyJetHide() {
    restoreHidden(jetHidden); jetHidden = null; sunShadow.touch();
    if (!jetData || !track) return;
    jetHidden = hideInCorridor(meshesOf(landmarks && landmarks.group, signs && signs.group, scene.getObjectByName('scenery'), furniture && furniture.group), track, jetData.corridor);
  }

  function clearTrack() {
    clearOverrides();
    restoreHidden(jetHidden); jetHidden = null; jetData = null;
    if (jetSkins) { jetSkins.dispose(); jetSkins = null; }
    if (obstacles) { obstacles.dispose(); obstacles = null; }
    if (signs) { signs.dispose(); signs = null; }
    if (landmarks) { landmarks.dispose(); landmarks = null; }
    if (vfx) { vfx.dispose(); vfx = null; }
    if (debris) { debris.dispose(); debris = null; }
    if (contactFx) { contactFx.dispose(); contactFx = null; }
    if (trails) { trails.dispose(); trails = null; }
    if (tips) { tips.dispose(); tips = null; }
    visor.setLayout(CAR_VISOR);
    if (ships) { ships.dispose(); ships = null; }
    if (road) { road.dispose(); road = null; }
    if (furniture) { furniture.dispose(); furniture = null; }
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
    buildFurniture(def);
    signs = createTrackSigns({ track, def });
    scene.add(signs.group);
    obstacleDefs = track.obstacles;
    road.setObstaclePaint(obstacleDefs);
    obstacles = createObstacleSkins({ track, def });
    scene.add(obstacles.group);
    skip = new Set();
    obstacles.setObstacles(obstacleDefs, skip);
    obstacles.update(studioTime);
    anchorSkip = new Set();
    buildLandmarks(def);
    ships = createShipRig({ track, prep, def, hooks, quality: profile.id, carEnv: assets.carEnv });
    ships.setFirstPerson(firstPerson);
    scene.add(ships.group);
    trails = createCarTrails({ parent: scene, ships });
    vfx = createCombatVfx({ track, prep, def, camera, lights: points, ships, quality: profile });
    vfx.setReducedMotion(reducedMotion);
    scene.add(vfx.group);
    debris = createDebris({ track });
    scene.add(debris.group);
    contactFx = createContactFx({ track, prep, def, ships, spray: vfx.spray, quality: profile });
    contactFx.setReducedMotion(reducedMotion);
    scene.add(contactFx.group);
    jetSkins = createJetElementSkins({ track, def, quality: profile.id });
    scene.add(jetSkins.group);
    visor.setLook(def); ladder.setLook(def);
    const ctx = buildContext();
    applyOverrides(ctx);
    environment(ctx);
    compile();
  }

  /** Compiles every program the frame can need, hidden objects included (the visor, the lock marker, the speed lines),
   *  so that nothing compiles on its first appearance in the middle of a race. Load and look time only. */
  function compile() {
    const hidden = [];
    scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    pipeline.compile(scene, camera);
    for (const o of hidden) o.visible = false;
  }

  function setLook(stageHooks) {
    if (!track) return;
    if (theme && theme !== stageHooks.theme) theme.dispose();
    hooks = stageHooks; theme = hooks.theme;
    const def = themes.get(theme.id), assets = themes.assets(def.id);
    road.setLook(def, assets);
    buildFurniture(def);
    obstacles.setLook(def);
    signs.setLook(def);
    landmarks.setLook(def);
    ships.setLook(def, assets.carEnv);
    vfx.setLook(def);
    contactFx.setLook(def);
    visor.setLook(def); ladder.setLook(def);
    if (jetSkins) jetSkins.setLook(def);
    const ctx = buildContext();
    applyOverrides(ctx);
    environment(ctx);
    applyJetHide();
    compile();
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
      if (obstacles) { obstacles.setObstacles(defs, skip); showOverrides(); markShadows(); }
    },
    setStudioTime(tau) { studioTime = tau; },
    /** A jet race's ring and hazard plan and corridor ({ elements: race.jetElements, corridor: race.tk.jet }), or null. */
    setJetRace(data) {
      if (!jetSkins) return;
      const wasJet = !!jetData;
      jetData = data && data.elements && data.corridor ? data : null;
      jetSkins.setRace(jetData && jetData.elements, jetData && jetData.corridor);
      // a look with land (terrain.js) keeps it out of the flight corridor: the land, what stands on it and the piers are rebuilt
      const def = themes.get(theme.id);
      if (def.terrain && wasJet !== !!jetData) { buildFurniture(def); environment(buildContext()); if (!jetData) compile(); }
      applyJetHide();
      // a jet race has the canopy, the ladder and the tip ribbons; a car race the car's visor and the trails
      visor.setLayout(jetData ? JET_VISOR : CAR_VISOR);
      ladder.setVisible(firstPerson && !!jetData);
      if (jetData) { if (trails) { trails.dispose(); trails = null; } if (!tips) tips = createTipRibbons({ parent: scene, ships }); }
      else { if (tips) { tips.dispose(); tips = null; } if (!trails && ships) trails = createCarTrails({ parent: scene, ships }); }
      if (jetData) compile();
    },
    update(race, view, dt) {
      clock = (clock + dt) % CLOCK_WRAP;
      const tau = race ? race.time : studioTime;
      if (road) road.update(clock, tau);
      if (obstacles) obstacles.update(tau, race ? race.brokenUntil : null, race ? race.panelsDown : null);
      if (race && obstacleOverrides.size) hideBrokenOverrides(race.brokenUntil, tau);
      if (signs) signs.update(clock);
      if (landmarks) landmarks.update(clock);
      if (ships) ships.update(race, view, dt);
      if (ships && ships.group.children.length !== shipsMarked) markShips();
      sunShadow.update(camera);
      followHaze(camera);
      if (trails) trails.update(race, view, dt);
      if (tips) tips.update(race, view, dt);
      if (contactFx) contactFx.update(race, view, dt);
      if (vfx) vfx.update(race, view, dt);
      if (debris) debris.update(race, dt);
      if (jetSkins) jetSkins.update(race, view, dt);
      const player = race && race.racers ? race.racers[0] : null;
      if (player && firstPerson && track) pickTarget(race.racers, player, track.length, target, !!race.jetRace);
      else { target.id = -1; target.distance = 0; target.kind = 0; }
      visor.update(race, view, dt, target, target.id >= 0 && ships ? ships.getMatrix(target.id) : null);
      if (jetData) ladder.update(race, view, dt, view ? view.cameraRoll || 0 : 0);
    },
    setQuality(p) {
      profile = p || QUALITY_PROFILES.MEDIUM;
      if (vfx) vfx.setQuality(profile);
      if (contactFx) contactFx.setQuality(profile);
      if (track && theme) { const was = sunShadow.enabled; applySunShadow(); markShadows(); if (was !== sunShadow.enabled) compile(); }
    },
    setFogScale(k) {
      fogScale = k;
      scene.fog.density = fogBase * fogScale;
    },
    setFirstPerson(on) { firstPerson = !!on; if (ships) ships.setFirstPerson(firstPerson); visor.setVisible(firstPerson); ladder.setVisible(firstPerson && !!jetData); },
    setReducedMotion(on) { reducedMotion = !!on; if (vfx) vfx.setReducedMotion(reducedMotion); if (contactFx) contactFx.setReducedMotion(reducedMotion); visor.setReducedMotion(reducedMotion); },
    /** A contact of any car (engine/hitFeel.js). */
    onContact(feel) { if (contactFx) contactFx.onContact(feel); },
    onEvent(e) { if (vfx) vfx.onEvent(e); if (debris) debris.onEvent(e); if (jetSkins) jetSkins.onEvent(e); if (jetData) ladder.onEvent(e); },
    info() {
      const r = pipeline.renderer.info;
      return { geometries: r.memory.geometries, textures: r.memory.textures, programs: r.programs ? r.programs.length : 0, obstaclePartCount: obstacles ? obstacles.parts : 0, landmarkPartCount: landmarks ? landmarks.stats.parts : 0 };
    },
    /** For the art check and the debug overlay. */
    get track() { return track; },
    get rings() { return rings; },
    get prep() { return prep; },
    get road() { return road; },
    get obstacleSkins() { return obstacles; },
    get signs() { return signs; },
    get landmarks() { return landmarks; },
    get ships() { return ships; },
    get vfx() { return vfx; },
    get debris() { return debris; },
    get sunShadow() { return sunShadow; },
    get contactFx() { return contactFx; },
    get visor() { return visor; },
    get ladder() { return ladder; },
    get tips() { return tips; },
    get jetSkins() { return jetSkins; },
    /** Instances hidden by the scenery-in-corridor rule in this jet race. */
    get jetHidden() { return jetHidden ? jetHidden.count : 0; },
    get target() { return target; },
    get obstacles() { return obstacleDefs; },
    dispose() {
      clearTrack();
      sunShadow.dispose();
      visor.dispose(); ladder.dispose();
      camera.removeFromParent();
    },
  };
}
