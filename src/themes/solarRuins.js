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
});
