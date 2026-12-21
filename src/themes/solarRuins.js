// src/themes/solarRuins.js — the SOLAR RUINS theme table (Stage 2, 6.10). Port of reference/web/themes.js, value for value.
// Mode 2: a huge banded sun low on the horizon, dust haze, sparse stars, a cloud floor below.
import { Vector3 } from 'three';
import { THEME_PALETTES } from '../contracts.js';

const dir = (x, y, z) => Object.freeze(new Vector3(x, y, z).normalize());
const panel = (p) => Object.freeze({ pos: Object.freeze(p.pos), size: Object.freeze(p.size), color: p.color, power: p.power });

/** @type {Readonly<Object>} ThemeDef */
export default Object.freeze({
  id: 'solar_ruins', label: 'SOLAR RUINS', mode: 2,
  palette: THEME_PALETTES.solar_ruins,
  fog: 0x2e1a0c, fogDensity: 0.00046,
  zenith: 0x120a08, nadir: 0x160903, horizon: 0x3a1f0e, floor: 0xc9702e, accent: 0xffb347, accent2: 0xff5e3a, featureDir: dir(0.55, 0.16, -0.82),
  sunDir: dir(0.55, 0.42, -0.72), sunColor: 0xffd2a0, sunI: 2.6, hemiSky: 0xc98a55, hemiGround: 0x2e1a0c, hemiI: 0.8, envI: 0.9,
  deck: Object.freeze({ base: 0x4a3828, alt: 0x5d4632, line: 0xe8d9bf, glow: 0xffb347, panelsV: 6, plateU: 8, wear: 0.9, seed: 31 }),
  trim: Object.freeze({ metal: 0xb09a7c, dark: 0x1c120a, glow: 0xffb347, seed: 32 }),
  envPanels: Object.freeze([
    panel({ pos: [22, 10, -30], size: [18, 18, 1], color: 0xffc78a, power: 6 }),
    panel({ pos: [0, 30, 0], size: [26, 1, 26], color: 0xffe2c0, power: 2 }),
    panel({ pos: [-34, 6, 8], size: [1, 10, 24], color: 0xff5e3a, power: 3 }),
  ]),
  signColor: 0x7de3ff, landmarkGlow: 0xff5e3a,
  // the ground far below the road (src/render/ground.js): a red-rock desert floor
  ground: Object.freeze({ kind: 'desert', drop: 280, base: 0xa85a34, light: 0xd89a68, light2: 0x6e3820 }),
  // macro scenery (6.9): planScenery's kit. radius covers propBound(PROP_SHAPES[id]()) by at most 0.02
  scenery: Object.freeze({ seed: 303, fill: 0.60, body: Object.freeze({ color: 0x6b5238, metalness: 0.0, roughness: 0.9 }),
    surfaces: Object.freeze({
      stone: Object.freeze({ kind: 'stone', style: Object.freeze({ color: 0xc89a6e, seed: 12 }) }),
      strata: Object.freeze({ kind: 'strata', style: Object.freeze({ color: 0xa4502e, band: 0xd09468, seed: 14 }) }),
    }),
    props: Object.freeze([
    Object.freeze({ id: 'column', weight: 3, radius: 2.98, sMin: 14, sMax: 40, yMin: -200, yMax: -20 }),
    Object.freeze({ id: 'arch', weight: 2, radius: 3.07, sMin: 12, sMax: 35, yMin: -160, yMax: -10 }),
    Object.freeze({ id: 'mesa', weight: 2, radius: 1.84, sMin: 60, sMax: 170, yMin: -300, yMax: -150 }),
  ]) }),
});
