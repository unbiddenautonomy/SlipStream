// src/themes/cyberGrid.js — the CYBER GRID theme table (Stage 2, 6.10). Port of reference/web/themes.js, value for value.
// Mode 0: stars, a cyan and magenta city glow on the horizon, a ground grid below it.
import { Vector3 } from 'three';
import { THEME_PALETTES } from '../contracts.js';

const dir = (x, y, z) => Object.freeze(new Vector3(x, y, z).normalize());
const panel = (p) => Object.freeze({ pos: Object.freeze(p.pos), size: Object.freeze(p.size), color: p.color, power: p.power });

/** @type {Readonly<Object>} ThemeDef */
export default Object.freeze({
  id: 'cyber_grid', label: 'CYBER GRID', mode: 0,
  palette: THEME_PALETTES.cyber_grid,
  fog: 0x0a1024, fogDensity: 0.00042,
  zenith: 0x02030a, nadir: 0x010208, horizon: 0x0a1024, floor: 0x22e0ff, accent: 0x22e0ff, accent2: 0xff3df2, featureDir: dir(0.2, 0.12, -1),
  sunDir: dir(0.35, 0.8, 0.45), sunColor: 0xbfd8ff, sunI: 2.2, hemiSky: 0x5a78c8, hemiGround: 0x0a1024, hemiI: 0.9, envI: 0.9,
  deck: Object.freeze({ base: 0x232c40, alt: 0x2c3a58, line: 0xb8c6dd, glow: 0x22e0ff, panelsV: 4, plateU: 6, wear: 0.5, seed: 11 }),
  trim: Object.freeze({ metal: 0x8b96a8, dark: 0x10141e, glow: 0x22e0ff, seed: 12 }),
  envPanels: Object.freeze([
    panel({ pos: [0, 30, 0], size: [30, 1, 30], color: 0x9fc4ff, power: 3 }),
    panel({ pos: [-35, 6, 10], size: [1, 14, 30], color: 0x22e0ff, power: 5 }),
    panel({ pos: [35, 8, -14], size: [1, 10, 24], color: 0xff3df2, power: 4 }),
  ]),
  signColor: 0xffd23f, landmarkGlow: 0xff3df2,
  // macro scenery (6.9): planScenery's kit. radius covers propBound(PROP_SHAPES[id]()) by at most 0.02
  scenery: Object.freeze({ seed: 101, fill: 0.60, body: Object.freeze({ color: 0x141a2a, metalness: 0.6, roughness: 0.45 }), props: Object.freeze([
    Object.freeze({ id: 'tower', weight: 3, radius: 2.14, sMin: 25, sMax: 70, yMin: -260, yMax: -60, glow: 0x22e0ff }),
    Object.freeze({ id: 'slab', weight: 2, radius: 1.84, sMin: 30, sMax: 80, yMin: -200, yMax: -40, glow: 0xff3df2 }),
    Object.freeze({ id: 'antenna', weight: 1, radius: 3.13, sMin: 20, sMax: 50, yMin: -120, yMax: 40, glow: 0xff3355 }),
  ]) }),
});
