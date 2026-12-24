// src/themes/cyberGrid.js — the CYBER GRID theme table (Stage 2, 6.10). Port of reference/web/themes.js, value for value.
// Mode 0: a city at dusk. An elevated road among towers that rise past it out of the haze; a few stars, the last light on the horizon.
import { Vector3 } from 'three';
import { THEME_PALETTES } from '../contracts.js';

const dir = (x, y, z) => Object.freeze(new Vector3(x, y, z).normalize());
const panel = (p) => Object.freeze({ pos: Object.freeze(p.pos), size: Object.freeze(p.size), color: p.color, power: p.power });

const DROP = 220;                                   // metres from the lowest road point down to the ground (ground.js; not drawn while the city has its haze)
const HAZE = 0x55465f;                              // the haze the towers stand in: the sky's own colour under the horizon

/** @type {Readonly<Object>} ThemeDef */
export default Object.freeze({
  id: 'cyber_grid', label: 'CYBER GRID', mode: 0,
  palette: THEME_PALETTES.cyber_grid,
  fog: HAZE, fogDensity: 0.00085,
  zenith: 0x141a40, nadir: HAZE, horizon: 0x7c586e, floor: 0x6a7a96, accent: 0x6c6a9c, accent2: 0xd8987a, featureDir: dir(0.2, 0.12, -1),
  sunDir: dir(0.3, 0.46, -0.9), sunColor: 0xffbca6, sunI: 3.2, hemiSky: 0x8a8ac4, hemiGround: 0x56465e, hemiI: 2.5, envI: 0.9,
  deck: Object.freeze({ base: 0x232c40, alt: 0x2c3a58, line: 0xb8c6dd, glow: 0x22e0ff, panelsV: 4, plateU: 6, wear: 0.5, seed: 11 }),
  trim: Object.freeze({ metal: 0x8b96a8, dark: 0x10141e, glow: 0x22e0ff, seed: 12 }),
  envPanels: Object.freeze([
    panel({ pos: [0, 30, 0], size: [30, 1, 30], color: 0x9fc4ff, power: 3 }),
    panel({ pos: [-35, 6, 10], size: [1, 14, 30], color: 0xffc890, power: 3 }),
    panel({ pos: [35, 8, -14], size: [1, 10, 24], color: 0xb8ccff, power: 3 }),
  ]),
  signColor: 0xffd23f, landmarkGlow: 0xffb070,
  // the ground far below the road (src/render/ground.js): a night city of streets and street lights
  ground: Object.freeze({ kind: 'city', drop: DROP, base: 0x0b0d12, light: 0xffb060, light2: 0xdfe8ff }),
  // the level the towers and the piers stand on (src/render/terrain.js): 120 m under the road wherever it goes, never drawn
  terrain: Object.freeze({ kind: 'level', seed: 3, drop: 120, hidden: true }),
  // what hides it (src/render/haze.js): from 24 m under the road everything fades into haze, all of it 90 m further down
  haze: Object.freeze({ top: 24, depth: 90, max: 1, color: HAZE }),
  // macro scenery: planScenery's kit. A tower in every 115 m cell within 160 m of the road, about one in three further out. Modelled pieces (modelKit.js) are placed at their real size (scale ~1) on the
  // ground ('ground') or the sea ('sea'); a built-in shape's radius covers propBound(PROP_SHAPES[id]()) by at most 0.02
  scenery: Object.freeze({ seed: 101, fill: 0.9, cell: 115, near: 160, thin: 0.34, drop: DROP, body: Object.freeze({ color: 0x141a2a, metalness: 0.6, roughness: 0.45 }),
    surfaces: Object.freeze({
      facade: Object.freeze({ kind: 'facade', style: Object.freeze({ glass: 0x1b2433, frame: 0x6b7480, spandrel: 0x30343c, warm: 0xffd9a0, cool: 0xd8e6ff, lit: 0.14, seed: 5 }), emissive: 0.45 }),
      roof: Object.freeze({ kind: 'roof', style: Object.freeze({ color: 0x45484e, seed: 6 }) }),
      steel: Object.freeze({ kind: 'steel', style: Object.freeze({ a: 0x9aa0a8, b: 0x9aa0a8, bands: 1, seed: 7 }) }),
      concrete: Object.freeze({ kind: 'concrete', style: Object.freeze({ color: 0x8a8a88, seed: 8 }) }),
    }),
    props: Object.freeze([
    Object.freeze({ id: 'tower_needle', weight: 1, sMin: 0.75, sMax: 1.05, yMin: 0, yMax: 0, place: 'ground', glow: 0xff2a1a }),
    Object.freeze({ id: 'tower_octa', weight: 2, sMin: 0.8, sMax: 1.25, yMin: 0, yMax: 0, place: 'ground', glow: 0xff2a1a }),
    Object.freeze({ id: 'tv_tower', weight: 0.4, sMin: 0.95, sMax: 1.15, yMin: 0, yMax: 0, place: 'ground', glow: 0xff2a1a }),
    Object.freeze({ id: 'arcology_a', weight: 1, sMin: 0.7, sMax: 1.0, yMin: 0, yMax: 0, place: 'ground', glow: 0xff2a1a }),
    Object.freeze({ id: 'tower_setback', weight: 3, sMin: 0.9, sMax: 1.4, yMin: 0, yMax: 0, place: 'ground', glow: 0xff2a1a }),
    Object.freeze({ id: 'tower_slab', weight: 3, sMin: 0.9, sMax: 1.3, yMin: 0, yMax: 0, place: 'ground', glow: 0xff2a1a }),
    Object.freeze({ id: 'tower_block', weight: 3, sMin: 0.8, sMax: 1.3, yMin: 0, yMax: 0, place: 'ground', glow: 0xff2a1a }),
  ]) }),
});
