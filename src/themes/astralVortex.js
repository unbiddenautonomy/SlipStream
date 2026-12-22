// src/themes/astralVortex.js — the ASTRAL VORTEX theme table (Stage 2, 6.10). Port of reference/web/themes.js, value for value.
// Mode 1: a spiral nebula about featureDir with a bright core, stars only above the horizon, a cloud floor below.
import { Vector3 } from 'three';
import { THEME_PALETTES } from '../contracts.js';

const dir = (x, y, z) => Object.freeze(new Vector3(x, y, z).normalize());
const panel = (p) => Object.freeze({ pos: Object.freeze(p.pos), size: Object.freeze(p.size), color: p.color, power: p.power });

/** @type {Readonly<Object>} ThemeDef */
export default Object.freeze({
  id: 'astral_vortex', label: 'ASTRAL VORTEX', mode: 1,
  palette: THEME_PALETTES.astral_vortex,
  fog: 0x1a0b33, fogDensity: 0.00038,
  zenith: 0x06020f, nadir: 0x0a0316, horizon: 0x1a0b33, floor: 0xb58cff, accent: 0xc77dff, accent2: 0x4dd6ff, featureDir: dir(-0.3, 0.45, -0.84),
  sunDir: dir(-0.3, 0.75, -0.5), sunColor: 0xe2ccff, sunI: 2.0, hemiSky: 0x8f6bd9, hemiGround: 0x1a0b33, hemiI: 1.0, envI: 1.0,
  deck: Object.freeze({ base: 0x2b2147, alt: 0x3a2b63, line: 0xd9c8f5, glow: 0xc77dff, panelsV: 3, plateU: 5, wear: 0.4, seed: 21 }),
  trim: Object.freeze({ metal: 0x9a8fb8, dark: 0x140c24, glow: 0xc77dff, seed: 22 }),
  envPanels: Object.freeze([
    panel({ pos: [0, 30, 0], size: [26, 1, 26], color: 0xd6b8ff, power: 3 }),
    panel({ pos: [-30, 12, -20], size: [1, 16, 22], color: 0xc77dff, power: 5 }),
    panel({ pos: [32, 5, 18], size: [1, 8, 26], color: 0x4dd6ff, power: 4 }),
  ]),
  signColor: 0xffd166, landmarkGlow: 0x4dd6ff,
  ground: null,                                        // open space: nothing below but the nebula
  // macro scenery: planScenery's kit. Modelled pieces (modelKit.js) are placed at their real size (scale ~1) on the
  // ground ('ground') or the sea ('sea'); a built-in shape's radius covers propBound(PROP_SHAPES[id]()) by at most 0.02
  scenery: Object.freeze({ seed: 202, fill: 0.55, cell: 180, body: Object.freeze({ color: 0x3a2a5e, metalness: 0.3, roughness: 0.35 }),
    surfaces: Object.freeze({
      crystal: Object.freeze({ kind: 'ice', style: Object.freeze({ ice: 0x6e6490, snow: 0xcfc6e8, seed: 9 }), env: 1.6 }),
      rock: Object.freeze({ kind: 'rock', style: Object.freeze({ color: 0x4c4852, dust: 0x8c8492, seed: 10 }) }),
      basalt: Object.freeze({ kind: 'rock', style: Object.freeze({ color: 0x1e1d22, dust: 0x3a3840, seed: 11 }), env: 1.4 }),
    }),
    props: Object.freeze([
    Object.freeze({ id: 'asteroid_a', weight: 1, sMin: 15, sMax: 90, yMin: -220, yMax: 200, tilt: 6.3 }),
    Object.freeze({ id: 'asteroid_b', weight: 1, sMin: 15, sMax: 90, yMin: -220, yMax: 200, tilt: 6.3 }),
    Object.freeze({ id: 'asteroid_c', weight: 1, sMin: 15, sMax: 90, yMin: -220, yMax: 200, tilt: 6.3 }),
    Object.freeze({ id: 'asteroid_d', weight: 3, sMin: 15, sMax: 90, yMin: -220, yMax: 200, tilt: 6.3 }),   // plain rock, the most common
    Object.freeze({ id: 'quartz_a', weight: 1, sMin: 12, sMax: 30, yMin: -120, yMax: 90, tilt: 0.5 }),
    Object.freeze({ id: 'quartz_b', weight: 1, sMin: 10, sMax: 30, yMin: -160, yMax: 120, tilt: 0.8 }),
    Object.freeze({ id: 'quartz_c', weight: 1, sMin: 10, sMax: 28, yMin: -160, yMax: 120, tilt: 0.8 }),
    Object.freeze({ id: 'monolith', weight: 1, radius: 1.54, sMin: 30, sMax: 90, yMin: -150, yMax: 100, tilt: 0.3 }),
  ]) }),
});
