// src/themes/themeManager.js — the four theme tables, their cached assets and their ThemeHooks (Stage 2, 6.10).
//
// assets(id) builds a theme's deck and trim maps, its sky material and its reflection captures (world and cars) on first use and keeps
// them for the life of the manager (about a third of a second per theme, once). hooksFor(id) returns a new ThemeHooks
// object whose buildEnvironment restyles the scene's fog and lights, sets the environment and adds the sky dome; it
// never adds or removes a light and never replaces scene.fog.
import { Mesh, Scene, SphereGeometry, BoxGeometry, MeshBasicMaterial, Color, Vector3 } from 'three';
import { THEME_IDS, createThemeHooks, createTrackFrame } from '../contracts.js';
import { RENDER_ORDER } from '../render/glow.js';
import { deckLayers, trimLayers, bake, toMaps } from '../render/proceduralTextures.js';
import { createSkyMaterial } from './skyShader.js';
import { createScenery } from '../render/scenery.js';
import { createGround } from '../render/ground.js';
import { createTerrain, TERRAIN } from '../render/terrain.js';
import { setHaze } from '../render/haze.js';
import { createCover } from '../render/groundCover.js';
import { skinDef, resolveRoadSkin, DEFAULT_ROAD_SKIN } from '../render/roadSkins.js';
import { carEnvPanels } from '../render/carEnv.js';
import cyber_grid from './cyberGrid.js';
import astral_vortex from './astralVortex.js';
import solar_ruins from './solarRuins.js';
import arctic_overdrive from './arcticOverdrive.js';

export const THEME_DEFS = Object.freeze({ cyber_grid, astral_vortex, solar_ruins, arctic_overdrive });

const MAP_SIZE = 512;                                  // 6.5: do not bake at 1024
const NORMAL_STRENGTH = Object.freeze({ deck: 2.5, trim: 2.0 });
const DOME_RADIUS = 100, CAPTURE_RADIUS = 50, CAPTURE_SIGMA = 0.03;
const HEMI_FOLLOW = Object.freeze({ up: 0.25, normal: 0.75, rate: 4 });   // the hemisphere light leans toward the road normal

/**
 * @param {{pipeline: Object}} opts  src/render/pipeline.js (renderer, profile, makeEnvironment).
 */
export function createThemeManager({ pipeline }) {
  const cache = new Map();                            // id|skin -> { deck, trim, env, carEnv, sky } (env, carEnv and sky shared per id)
  const envCache = new Map();                         // id -> { env, carEnv, sky }
  let roadSkin = DEFAULT_ROAD_SKIN;
  const live = new Map();                             // hooks object -> its built state, while its environment stands (setQuality reaches its scenery)
  let domeGeometry = null;

  const get = (id) => skinDef(THEME_DEFS[id] || THEME_DEFS.cyber_grid, roadSkin);
  const anisotropy = (profile) => Math.min(profile.anisotropy, pipeline.renderer.capabilities.getMaxAnisotropy());
  const mapsOf = (a) => [a.deck.map, a.deck.normalMap, a.deck.orm, a.deck.emissiveMap, a.trim.map, a.trim.normalMap, a.trim.orm, a.trim.emissiveMap];

  function assets(id) {
    const def = get(id);
    let a = cache.get(def.id + '|' + def.roadSkin);
    if (a) return a;
    const aniso = anisotropy(pipeline.profile);
    const deck = toMaps(bake((def.deckPainter || deckLayers)(MAP_SIZE, def.deck), NORMAL_STRENGTH.deck), aniso);
    const trim = toMaps(bake((def.trimPainter || trimLayers)(MAP_SIZE, def.trim), NORMAL_STRENGTH.trim), aniso);
    const shared = envCache.get(def.id);
    if (shared) { a = { deck, trim, ...shared }; cache.set(def.id + '|' + def.roadSkin, a); return a; }
    // the reflection capture: a throwaway scene with its own sky and the theme's light panels
    const envScene = new Scene(), throwaway = [];
    const envSkyGeo = new SphereGeometry(CAPTURE_RADIUS, 32, 16), envSkyMat = createSkyMaterial(def);
    envScene.add(new Mesh(envSkyGeo, envSkyMat));
    throwaway.push(envSkyGeo, envSkyMat);
    for (const p of def.envPanels) {
      const g = new BoxGeometry(p.size[0], p.size[1], p.size[2]), m = new MeshBasicMaterial({ color: new Color(p.color).multiplyScalar(p.power) });
      const mesh = new Mesh(g, m);
      mesh.position.set(p.pos[0], p.pos[1], p.pos[2]); mesh.lookAt(0, 0, 0);
      envScene.add(mesh); throwaway.push(g, m);
    }
    const env = pipeline.makeEnvironment(envScene, CAPTURE_SIGMA);
    // the cars' capture (Stage 3, 6.14): the same scene plus three neutral, axis-aligned panels
    for (const p of carEnvPanels(def)) {
      const g = new BoxGeometry(p.size[0], p.size[1], p.size[2]), m = new MeshBasicMaterial({ color: new Color(p.color).multiplyScalar(p.power) });
      const mesh = new Mesh(g, m);
      mesh.position.set(p.pos[0], p.pos[1], p.pos[2]);
      envScene.add(mesh); throwaway.push(g, m);
    }
    const carEnv = pipeline.makeEnvironment(envScene, CAPTURE_SIGMA);
    for (const o of throwaway) o.dispose();
    const env3 = { env, carEnv, sky: createSkyMaterial(def) };
    envCache.set(def.id, env3);
    a = { deck, trim, ...env3 };
    cache.set(def.id + '|' + def.roadSkin, a);
    return a;
  }

  function hooksFor(id) {
    const def = get(id);
    const UP = new Vector3(0, 1, 0), dir = new Vector3(0, 1, 0), target = new Vector3(), frame = createTrackFrame();
    const built = { scenery: null, ground: null, terrain: null, cover: null };                  // what buildEnvironment made that setQuality reaches
    let a = null, dome = null, scene = null, lights = null, track = null;
    const hooks = createThemeHooks(def.id, {
      label: def.label,
      buildEnvironment(ctx) {
        a = assets(def.id); scene = ctx.scene; lights = ctx.lights || null; track = ctx.track || null;
        if (scene.fog && scene.fog.isFogExp2) { scene.fog.color.setHex(def.fog); scene.fog.density = def.fogDensity; }
        if (lights) {
          lights.hemi.color.setHex(def.hemiSky); lights.hemi.groundColor.setHex(def.hemiGround); lights.hemi.intensity = def.hemiI; lights.hemi.position.set(0, 1, 0);
          lights.sun.color.setHex(def.sunColor); lights.sun.intensity = def.sunI; lights.sun.position.copy(def.sunDir).multiplyScalar(100);
        }
        scene.environment = a.env.texture; scene.environmentIntensity = def.envI;
        if (!domeGeometry) domeGeometry = new SphereGeometry(DOME_RADIUS, 32, 16);
        dome = new Mesh(domeGeometry, a.sky);
        dome.renderOrder = RENDER_ORDER.sky; dome.frustumCulled = false;
        scene.add(dome);
        if (built.scenery) built.scenery.dispose();
        if (built.ground) built.ground.dispose();
        if (built.terrain) built.terrain.dispose();
        built.terrain = track && def.terrain ? createTerrain({ track, def, quality: ctx.quality, verge: ctx.jet ? TERRAIN.vergeJet : TERRAIN.vergeFlat }) : null;
        if (built.terrain) scene.add(built.terrain.group);
        setHaze(built.terrain && def.haze ? def.haze : null, built.terrain ? built.terrain.plan.datumAt : null);
        if (built.cover) built.cover.dispose();
        built.cover = built.terrain && def.cover ? createCover({ plan: built.terrain.plan, spec: def.cover, density: ctx.density ?? 1 }) : null;
        if (built.cover) scene.add(built.cover.group);
        built.ground = track && (!built.terrain || built.terrain.plan.sea !== null) ? createGround({ track, def }) : null;   // no land, or land with a sea under it
        if (built.ground) scene.add(built.ground.group);
        built.scenery = track ? createScenery({ track, kit: def.scenery, density: ctx.density ?? 1, groundY: built.ground ? built.ground.y : null, groundAt: built.terrain && !def.terrain.void ? built.terrain.y : null }) : null;
        if (built.scenery) scene.add(built.scenery.group);
        dir.set(0, 1, 0);
        live.set(hooks, built);
      },
      update(dt, ctx) {
        if (!a) return;
        a.sky.uniforms.uTime.value += dt;
        if (built.ground) built.ground.update(dt);
        if (!lights) return;
        target.copy(UP);
        const player = ctx && ctx.player;
        if (player && track) {
          const n = track.getFrameAt(player.t, frame).normal;
          target.copy(UP).multiplyScalar(HEMI_FOLLOW.up).addScaledVector(n, HEMI_FOLLOW.normal).normalize();
        }
        dir.lerp(target, 1 - Math.exp(-HEMI_FOLLOW.rate * dt)).normalize();
        lights.hemi.position.copy(dir);
      },
      dispose() {
        if (dome) { dome.removeFromParent(); dome = null; }
        if (built.scenery) { built.scenery.dispose(); built.scenery = null; }
        if (built.ground) { built.ground.dispose(); built.ground = null; }
        if (built.terrain) { built.terrain.dispose(); built.terrain = null; }
        if (built.cover) { built.cover.dispose(); built.cover = null; }
        live.delete(hooks);
        a = null; scene = null; lights = null; track = null;
      },
    });
    return hooks;
  }

  return {
    ids: THEME_IDS,
    get,
    assets,
    hooksFor,
    /** The road skin every look uses from now on ('asphalt' or 'neon'). The caller re-applies the look. */
    get roadSkin() { return roadSkin; },
    setRoadSkin(skin) { roadSkin = resolveRoadSkin(skin); },
    setQuality(profile) {
      const aniso = anisotropy(profile);
      for (const a of cache.values()) for (const t of mapsOf(a)) { t.anisotropy = aniso; t.needsUpdate = true; }
      for (const b of live.values()) { if (b.scenery) b.scenery.setDensity(profile.density); if (b.cover) b.cover.setDensity(profile.density); }
    },
    dispose() {
      for (const h of [...live.keys()]) h.dispose();
      for (const a of cache.values()) for (const t of mapsOf(a)) t.dispose();
      for (const e of envCache.values()) { e.env.dispose(); e.carEnv.dispose(); e.sky.dispose(); }
      cache.clear(); envCache.clear();
      if (domeGeometry) { domeGeometry.dispose(); domeGeometry = null; }
    },
  };
}
