// src/themes/arcticOverdrive.js — the ARCTIC OVERDRIVE theme table (Stage 2, 6.10). Port of reference/web/themes.js, value for value.
// Mode 3: aurora curtains overhead, stars and a pale moon, a cloud floor below.
import { Vector3 } from 'three';
import { THEME_PALETTES } from '../contracts.js';

const dir = (x, y, z) => Object.freeze(new Vector3(x, y, z).normalize());
const panel = (p) => Object.freeze({ pos: Object.freeze(p.pos), size: Object.freeze(p.size), color: p.color, power: p.power });

const DROP = 12;                                    // metres from the lowest road point down to the sea (ground.js, terrain.js, scenery placement)

/** @type {Readonly<Object>} ThemeDef */
export default Object.freeze({
  id: 'arctic_overdrive', label: 'ARCTIC OVERDRIVE', mode: 3,
  palette: THEME_PALETTES.arctic_overdrive,
  fog: 0x10293a, fogDensity: 0.00040,
  zenith: 0x030a12, nadir: 0x020c12, horizon: 0x10293a, floor: 0x8fd6e8, accent: 0x5cffc9, accent2: 0x9be7ff, featureDir: dir(0.0, 0.5, -0.87),
  sunDir: dir(-0.45, 0.7, 0.55), sunColor: 0xd8f1ff, sunI: 2.3, hemiSky: 0x7fb6d6, hemiGround: 0x1b3a4e, hemiI: 1.4, envI: 1.0,
  deck: Object.freeze({ base: 0x2a4a5f, alt: 0x356078, line: 0xe9f7ff, glow: 0x9be7ff, panelsV: 4, plateU: 4, wear: 0.3, seed: 41 }),
  trim: Object.freeze({ metal: 0xa9c0cc, dark: 0x0c1a24, glow: 0x9be7ff, seed: 42 }),
  envPanels: Object.freeze([
    panel({ pos: [0, 30, 0], size: [30, 1, 30], color: 0xd8f1ff, power: 3 }),
    panel({ pos: [-32, 14, -16], size: [1, 18, 26], color: 0x5cffc9, power: 4 }),
    panel({ pos: [34, 6, 12], size: [1, 8, 24], color: 0x9be7ff, power: 4 }),
  ]),
  signColor: 0xffc857, landmarkGlow: 0x5cffc9,
  // the sea (src/render/ground.js): dark water with pack ice, DROP metres under the lowest road point; the land rises out of it
  ground: Object.freeze({ kind: 'sea', drop: DROP, base: 0x0a1a24, light: 0xe8f4fa, light2: 0x5a8aa0 }),
  sunShadow: true,                                    // the moon casts (src/render/sunShadow.js)
  // the land the road is laid on (src/render/terrain.js): snowfields, ranges of dark rock, troughs and bays down to the sea
  terrain: Object.freeze({ kind: 'arctic', seed: 9, sea: DROP, slope: Object.freeze([0.56, 0.8]), patch: 0.3, rough: 0.5, bump: 1.0, tint: 0xffffff, verge: 0xb4c2cc,
    shore: Object.freeze({ color: 0x8fc4dc, height: 26 }),          // what is steep within 26 m of the water is glacier ice
    floor: Object.freeze({ kind: 'snow', tile: 18, style: Object.freeze({ color: 0xe4edf3, shade: 0xa3b8c8, seed: 31 }) }),
    wall: Object.freeze({ kind: 'strata', tile: 110, style: Object.freeze({ color: 0x4b5661, band: 0x76838f, seed: 32, varnish: 0.5, joint: 0.3 }) }),
    detail: Object.freeze({ kind: 'rock', tile: 22, style: Object.freeze({ color: 0x8c8c8c, dust: 0xb0b0b0, seed: 33 }) }) }),
  // what grows and lies beside the road (src/render/groundCover.js)
  // the Blender thread's arctic verge set: spruces under snow, frosted brush, rock under snow, drifts, broken sea ice
  cover: Object.freeze({ seed: 13, groups: Object.freeze([
    Object.freeze({ ids: Object.freeze(['snow_pine_a', 'snow_pine_b', 'snow_pine_c', 'snow_pine_a']), fill: 0.032, full: 34, reach: 160, patch: 130, sMin: 0.7, sMax: 1.2, slope: 0.5 }),
    Object.freeze({ ids: Object.freeze(['snow_sapling_a', 'snow_sapling_a', 'snow_sapling_a', 'snow_snag_a']), fill: 0.02, full: 26, reach: 110, patch: 90, sMin: 0.6, sMax: 1.4, slope: 0.6 }),
    Object.freeze({ ids: Object.freeze(['frost_brush_a', 'frost_brush_b', 'frost_brush_c']), fill: 0.045, full: 14, reach: 60, patch: 50, sMin: 0.8, sMax: 1.5, slope: 1.7, thin: true }),
    Object.freeze({ ids: Object.freeze(['frost_grass_a', 'frost_grass_b']), fill: 0.12, full: 10, reach: 40, patch: 36, sMin: 0.8, sMax: 1.5, slope: 1.7, thin: true }),
    Object.freeze({ ids: Object.freeze(['snow_rock_a', 'snow_rock_b', 'snow_rock_c']), fill: 0.024, full: 14, reach: 80, patch: 60, sMin: 0.6, sMax: 2.2, slope: 1.1, lean: 0.4 }),
    Object.freeze({ ids: Object.freeze(['snow_drift_a', 'snow_drift_b']), fill: 0.02, full: 16, reach: 70, patch: 70, sMin: 0.7, sMax: 1.5, slope: 0.45, lean: 1, thin: true }),
    Object.freeze({ ids: Object.freeze(['snow_bank_a']), fill: 0.5, full: 4.4, reach: 6.5, patch: 55, sMin: 0.8, sMax: 1.2, slope: 0.7, lean: 1, along: true, thin: true }),
    Object.freeze({ ids: Object.freeze(['floe_rubble_a', 'floe_rubble_b', 'floe_rubble_a', 'floe_slab_a']), fill: 0.05, full: 30, reach: 130, patch: 70, sMin: 0.7, sMax: 1.6, slope: 9, afloat: true, thin: true }),
    Object.freeze({ ids: Object.freeze(['floe_sheet_a', 'floe_sheet_b']), fill: 0.03, full: 40, reach: 170, patch: 90, sMin: 0.9, sMax: 1.6, slope: 9, afloat: true, thin: true }),
    Object.freeze({ ids: Object.freeze(['floe_ridge_a', 'floe_ridge_b']), fill: 0.012, full: 30, reach: 130, patch: 70, sMin: 0.8, sMax: 1.8, slope: 9, afloat: true }),
  ]) }),
  // macro scenery: planScenery's kit. Modelled pieces (modelKit.js) are placed at their real size (scale ~1) on the
  // ground ('ground') or the sea ('sea'); a built-in shape's radius covers propBound(PROP_SHAPES[id]()) by at most 0.02
  scenery: Object.freeze({ seed: 404, fill: 0.6, cell: 200, drop: DROP, sea: true, body: Object.freeze({ color: 0x9fc4d6, metalness: 0.1, roughness: 0.35 }),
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
    // backdrop: a ring of polar peaks beyond the pack ice
    Object.freeze({ id: 'peak_polar_a', far: true, count: 7, dMin: 1700, dMax: 2800, sMin: 1.3, sMax: 2.0, place: 'ground' }),
  ]) }),
});
