// src/themes/arcticOverdrive.js — the ARCTIC OVERDRIVE theme table (Stage 2, 6.10). Port of reference/web/themes.js, value for value.
// Mode 3: aurora curtains overhead, stars and a pale moon, a cloud floor below.
import { Vector3 } from 'three';
import { THEME_PALETTES } from '../contracts.js';

const dir = (x, y, z) => Object.freeze(new Vector3(x, y, z).normalize());
const panel = (p) => Object.freeze({ pos: Object.freeze(p.pos), size: Object.freeze(p.size), color: p.color, power: p.power });

const DROP = 140;                                   // metres from the lowest road point down to the ground (ground.js, scenery placement)

/** @type {Readonly<Object>} ThemeDef */
export default Object.freeze({
  id: 'arctic_overdrive', label: 'ARCTIC OVERDRIVE', mode: 3,
  palette: THEME_PALETTES.arctic_overdrive,
  fog: 0x10293a, fogDensity: 0.00040,
  zenith: 0x030a12, nadir: 0x020c12, horizon: 0x10293a, floor: 0x8fd6e8, accent: 0x5cffc9, accent2: 0x9be7ff, featureDir: dir(0.0, 0.5, -0.87),
  sunDir: dir(-0.45, 0.7, 0.55), sunColor: 0xd8f1ff, sunI: 2.3, hemiSky: 0x7fb6d6, hemiGround: 0x10293a, hemiI: 1.0, envI: 1.0,
  deck: Object.freeze({ base: 0x2a4a5f, alt: 0x356078, line: 0xe9f7ff, glow: 0x9be7ff, panelsV: 4, plateU: 4, wear: 0.3, seed: 41 }),
  trim: Object.freeze({ metal: 0xa9c0cc, dark: 0x0c1a24, glow: 0x9be7ff, seed: 42 }),
  envPanels: Object.freeze([
    panel({ pos: [0, 30, 0], size: [30, 1, 30], color: 0xd8f1ff, power: 3 }),
    panel({ pos: [-32, 14, -16], size: [1, 18, 26], color: 0x5cffc9, power: 4 }),
    panel({ pos: [34, 6, 12], size: [1, 8, 24], color: 0x9be7ff, power: 4 }),
  ]),
  signColor: 0xffc857, landmarkGlow: 0x5cffc9,
  // the ground far below the road (src/render/ground.js): a dark sea with pack ice
  ground: Object.freeze({ kind: 'sea', drop: DROP, base: 0x0a1a24, light: 0xe8f4fa, light2: 0x5a8aa0 }),
  // macro scenery: planScenery's kit. Modelled pieces (modelKit.js) are placed at their real size (scale ~1) on the
  // ground ('ground') or the sea ('sea'); a built-in shape's radius covers propBound(PROP_SHAPES[id]()) by at most 0.02
  scenery: Object.freeze({ seed: 404, fill: 0.6, cell: 200, drop: DROP, body: Object.freeze({ color: 0x9fc4d6, metalness: 0.1, roughness: 0.35 }),
    surfaces: Object.freeze({
      ice: Object.freeze({ kind: 'ice', style: Object.freeze({ ice: 0x8fbcd0, snow: 0xeef6fa, seed: 15 }) }),
      steel: Object.freeze({ kind: 'steel', style: Object.freeze({ a: 0xc8482a, b: 0xe8e8e4, bands: 10, seed: 16 }) }),
    }),
    props: Object.freeze([
    Object.freeze({ id: 'iceberg_a', weight: 2, sMin: 0.6, sMax: 1.5, yMin: 0, yMax: 0, place: 'sea' }),
    Object.freeze({ id: 'iceberg_b', weight: 2, sMin: 0.7, sMax: 1.6, yMin: 0, yMax: 0, place: 'sea' }),
    Object.freeze({ id: 'iceberg_c', weight: 2, sMin: 0.6, sMax: 1.3, yMin: 0, yMax: 0, place: 'sea' }),
    Object.freeze({ id: 'iceberg_d', weight: 2, sMin: 0.7, sMax: 1.4, yMin: 0, yMax: 0, place: 'sea' }),
    Object.freeze({ id: 'ice_spire_a', weight: 1, sMin: 18, sMax: 40, yMin: 0, yMax: 0, place: 'ground' }),
    Object.freeze({ id: 'ice_spire_b', weight: 1, sMin: 18, sMax: 40, yMin: 0, yMax: 0, place: 'ground' }),
    Object.freeze({ id: 'mast', weight: 1, radius: 3.16, sMin: 20, sMax: 50, yMin: -120, yMax: 30, glow: 0xff2a1a }),
    // backdrop: a ring of polar peaks beyond the pack ice
    Object.freeze({ id: 'peak_polar_a', far: true, count: 7, dMin: 1700, dMax: 2800, sMin: 1.3, sMax: 2.0, place: 'ground' }),
  ]) }),
});
