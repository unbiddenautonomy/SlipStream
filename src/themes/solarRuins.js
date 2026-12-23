// src/themes/solarRuins.js — the SOLAR RUINS theme table (Stage 2, 6.10). Port of reference/web/themes.js, value for value.
// Mode 2: a clear desert afternoon, a low sun; the road is laid on red-rock land with mesas, canyons and buttes.
import { Vector3 } from 'three';
import { THEME_PALETTES } from '../contracts.js';

const dir = (x, y, z) => Object.freeze(new Vector3(x, y, z).normalize());
const panel = (p) => Object.freeze({ pos: Object.freeze(p.pos), size: Object.freeze(p.size), color: p.color, power: p.power });

const DROP = 160;                                   // metres from the lowest road point down to the ground (ground.js, scenery placement)

/** @type {Readonly<Object>} ThemeDef */
export default Object.freeze({
  id: 'solar_ruins', label: 'SOLAR RUINS', mode: 2,
  palette: THEME_PALETTES.solar_ruins,
  fog: 0xd9b596, fogDensity: 0.00034,
  zenith: 0x3f6ea6, nadir: 0xb08a6c, horizon: 0xdfbb9b, floor: 0xc9702e, accent: 0xffb347, accent2: 0xff5e3a, featureDir: dir(0.57, 0.36, -0.74),
  sunDir: dir(0.57, 0.36, -0.74), sunColor: 0xffe2bd, sunI: 5.0, hemiSky: 0xb9cbe6, hemiGround: 0x9a6a48, hemiI: 2.2, envI: 0.9,
  deck: Object.freeze({ base: 0x4a3828, alt: 0x5d4632, line: 0xe8d9bf, glow: 0xffb347, panelsV: 6, plateU: 8, wear: 0.9, seed: 31 }),
  trim: Object.freeze({ metal: 0xb09a7c, dark: 0x1c120a, glow: 0xffb347, seed: 32 }),
  envPanels: Object.freeze([
    panel({ pos: [22, 10, -30], size: [18, 18, 1], color: 0xffc78a, power: 6 }),
    panel({ pos: [0, 30, 0], size: [26, 1, 26], color: 0xffe2c0, power: 2 }),
    panel({ pos: [-34, 6, 8], size: [1, 10, 24], color: 0xff5e3a, power: 3 }),
  ]),
  signColor: 0x7de3ff, landmarkGlow: 0xff5e3a,
  sunShadow: true,                                 // daylight: the sun casts shadows (src/render/sunShadow.js)
  // the ground far below the road (src/render/ground.js): a red-rock desert floor
  ground: Object.freeze({ kind: 'desert', drop: DROP, base: 0xa85a34, light: 0xd89a68, light2: 0x6e3820 }),
  // the land the road is laid on (src/render/terrain.js): hardpan, stepped canyons and mesas in the kit's own strata
  terrain: Object.freeze({ kind: 'desert', seed: 7, slope: Object.freeze([0.58, 0.8]), bump: 1.0, tint: 0xffffff, verge: 0x8a6a50,
    floor: Object.freeze({ kind: 'sand', tile: 14, style: Object.freeze({ color: 0xc98a5c, dark: 0x8a5234, seed: 21 }) }),
    wall: Object.freeze({ kind: 'strata', tile: 90, style: Object.freeze({ color: 0x9a4a2a, band: 0xc08458, seed: 14, varnish: 0.25, joint: 0.35 }) }),
    detail: Object.freeze({ kind: 'rock', tile: 26, style: Object.freeze({ color: 0x8c8c8c, dust: 0xb0b0b0, seed: 22 }) }) }),
  // what lies on that land beside the road (src/render/groundCover.js): dry grass, scrub, loose sandstone, a few small trees
  cover: Object.freeze({ seed: 11, groups: Object.freeze([
    Object.freeze({ ids: Object.freeze(['grass_a', 'grass_b', 'grass_c']), fill: 0.3, full: 8, reach: 30, patch: 34, sMin: 0.8, sMax: 1.6, slope: 0.6, thin: true }),
    Object.freeze({ ids: Object.freeze(['scrub_a', 'scrub_b', 'scrub_b', 'scrub_c']), fill: 0.1, full: 12, reach: 52, patch: 56, sMin: 0.7, sMax: 1.7, slope: 0.55 }),
    Object.freeze({ ids: Object.freeze(['rock_rubble_a', 'rock_rubble_b']), fill: 0.035, full: 14, reach: 60, patch: 50, sMin: 0.6, sMax: 2.0, slope: 1.1, lean: 0.8, thin: true }),
    Object.freeze({ ids: Object.freeze(['rock_chunk_b', 'rock_chunk_a', 'rock_chunk_c']), fill: 0.035, full: 14, reach: 60, patch: 50, sMin: 0.6, sMax: 2.0, slope: 1.1, lean: 0.8 }),
    Object.freeze({ ids: Object.freeze(['rock_slab_a', 'rock_slab_b']), fill: 0.02, full: 18, reach: 64, patch: 70, sMin: 0.8, sMax: 2.6, slope: 0.9, lean: 1 }),
    Object.freeze({ ids: Object.freeze(['tree_juniper_a', 'tree_juniper_a', 'tree_dead_a']), fill: 0.008, full: 30, reach: 110, patch: 100, sMin: 0.9, sMax: 1.7, slope: 0.45 }),
  ]) }),
  // macro scenery: planScenery's kit. Modelled pieces (modelKit.js) are placed at their real size (scale ~1) on the
  // ground ('ground') or the sea ('sea'); a built-in shape's radius covers propBound(PROP_SHAPES[id]()) by at most 0.02
  scenery: Object.freeze({ seed: 303, fill: 0.75, cell: 200, drop: DROP, body: Object.freeze({ color: 0x6b5238, metalness: 0.0, roughness: 0.9 }),
    surfaces: Object.freeze({
      stone: Object.freeze({ kind: 'stone', style: Object.freeze({ color: 0xc89a6e, seed: 12 }) }),
      strata: Object.freeze({ kind: 'strata', style: Object.freeze({ color: 0xa4502e, band: 0xd09468, seed: 14 }) }),
    }),
    props: Object.freeze([
    Object.freeze({ id: 'mesa_a', weight: 2, sMin: 0.7, sMax: 1.5, yMin: 0, yMax: 0, place: 'ground' }),
    Object.freeze({ id: 'canyon_wall_a', weight: 2, sMin: 0.6, sMax: 1.1, yMin: 0, yMax: 0, place: 'ground' }),
    Object.freeze({ id: 'canyon_wall_b', weight: 2, sMin: 0.6, sMax: 1.2, yMin: 0, yMax: 0, place: 'ground' }),
    Object.freeze({ id: 'butte_a', weight: 3, sMin: 0.5, sMax: 1.2, yMin: 0, yMax: 0, place: 'ground' }),
    Object.freeze({ id: 'boulder_b', weight: 2, sMin: 6, sMax: 18, yMin: 0, yMax: 0, place: 'ground' }),
    // backdrop: big mesas on the horizon
    Object.freeze({ id: 'mesa_b', far: true, count: 7, dMin: 1500, dMax: 2600, sMin: 2.4, sMax: 3.8, place: 'ground' }),
  ]) }),
});
