// src/render/roadSkins.js — road skins: a realistic asphalt viaduct or the sci-fi neon deck (realism pass).
//
// ROAD_SKIN_IDS                      ['asphalt', 'neon']; asphalt is the default
// skinDef(def, skin) -> ThemeDef     the theme table as the road kit sees it under a skin: deck and trim styles, the
//                                    painters that bake them, and the road's glow levels. Cached, frozen, palette kept.
// asphaltDeckLayers / kerbTrimLayers pure painters (same layer pipeline as proceduralTextures.js)
//
// A skin is presentation only: it changes no geometry, no physics and no race number. The neon skin is the theme's own
// deck and trim tables (the Stage 2 look); the asphalt skin paints a worn road surface with white lines, red and white
// kerbs, and concrete barriers and underside, with nothing on the road that emits light.
import { makeLayers, paint, fbm, valueNoise, deckLayers, trimLayers } from './proceduralTextures.js';
import { GLOW } from './glow.js';

export const ROAD_SKIN_IDS = Object.freeze(['asphalt', 'neon']);
export const ROAD_SKIN_LABELS = Object.freeze({ asphalt: 'Asphalt', neon: 'Neon' });
export const DEFAULT_ROAD_SKIN = 'asphalt';
export const resolveRoadSkin = (s) => (ROAD_SKIN_IDS.includes(s) ? s : DEFAULT_ROAD_SKIN);

const lin = (h) => { const c = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }; return [c((h >> 16) & 255), c((h >> 8) & 255), c(h & 255)]; };
function hash(ix, iy, seed) { let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ seed; h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
const soft = (x, c, w, f) => { const d = Math.abs(x - c); return d <= w ? 1 : d >= w + f ? 0 : 1 - (d - w) / f; };

/**
 * Asphalt. u across the drivable width (0 left edge, 1 right edge), v along the lap, one tile = 12 m.
 * Aggregate grain, patched repairs, polished wheel tracks in each of three lanes, sealed cracks; solid white edge lines,
 * 3 m white dashes between the lanes. style = { base, patch, line, dust, seed }.
 */
export function asphaltDeckLayers(size, style) {
  const L = makeLayers(size), base = lin(style.base), patch = lin(style.patch), line = lin(style.line), dust = lin(style.dust), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const grain = valueNoise(u, v, 256, seed), grain2 = valueNoise(u, v, 128, seed + 1), n = fbm(u, v, 8, seed + 2, 4);
    const k = 0.78 + 0.32 * grain + 0.2 * (n - 0.5) + 0.1 * (grain2 - 0.5);
    p.r = base[0] * k; p.g = base[1] * k; p.b = base[2] * k; p.rough = 0.88 + 0.08 * grain; p.metal = 0; p.h = 0.5 + 0.035 * (grain - 0.5) + 0.02 * (grain2 - 0.5);   // fine grain: a low sun must not turn it into waves
    // repair patches: darker, smoother rectangles
    const px = Math.floor(u * 3), py = Math.floor(v * 2), ph = hash(px, py, seed + 3);
    if (ph < 0.18) {
      const fx = u * 3 - px, fy = v * 2 - py;
      if (fx > 0.15 && fx < 0.85 && fy > 0.2 && fy < 0.75) { p.r = patch[0] * k; p.g = patch[1] * k; p.b = patch[2] * k; p.rough = 0.8; }
    }
    // wheel tracks: two per lane, polished and a little darker
    let wear = 0;
    for (const c of [1 / 6, 1 / 2, 5 / 6]) wear = Math.max(wear, soft(u, c - 0.07, 0.025, 0.03), soft(u, c + 0.07, 0.025, 0.03));
    p.r *= 1 - 0.18 * wear; p.g *= 1 - 0.18 * wear; p.b *= 1 - 0.18 * wear; p.rough -= 0.18 * wear;
    // dust and rubber at the edges, away from the racing line
    const edgeDust = Math.max(1 - Math.min(u, 1 - u) / 0.08, 0) * (0.5 + 0.5 * n);
    p.r += (dust[0] - p.r) * edgeDust * 0.5; p.g += (dust[1] - p.g) * edgeDust * 0.5; p.b += (dust[2] - p.b) * edgeDust * 0.5;
    // sealed cracks: thin dark meandering lines
    const crack = Math.abs(fbm(u, v, 6, seed + 4, 3) - 0.5) < 0.0025 && fbm(u, v, 3, seed + 6, 2) > 0.55;   // a few, not a net
    if (crack) { p.r *= 0.72; p.g *= 0.72; p.b *= 0.72; p.h -= 0.06; p.rough = 0.7; }
    // markings: thermoplastic paint, slightly raised, worn where the wheels cross
    const dash = (v * 4) % 1 < 0.25 ? 1 : 0;                                            // 3 m dashes every 12 m / 4
    const edge = Math.max(soft(u, 0.03, 0.007, 0.002), soft(u, 0.97, 0.007, 0.002));
    const lane = Math.max(soft(u, 1 / 3, 0.0045, 0.002), soft(u, 2 / 3, 0.0045, 0.002)) * dash;
    const mk = Math.max(edge, lane) * (0.8 + 0.2 * grain) * (1 - 0.35 * wear);
    p.r += (line[0] - p.r) * mk; p.g += (line[1] - p.g) * mk; p.b += (line[2] - p.b) * mk; p.rough += (0.55 - p.rough) * mk; p.h += 0.06 * mk;
    p.er = 0; p.eg = 0; p.eb = 0;
  });
}

/**
 * Kerbs and concrete. Same u bands as trimLayers: 0..0.125 curb bevel (red and white kerb, 1 m blocks), 0.125..0.25 lip
 * top and 0.25..0.375 outer wall (cast concrete with a drip line), 0.375..1 underside and keel (concrete, form-tie marks).
 * style = { concrete, dark, kerbA, kerbB, seed }.
 */
export function kerbTrimLayers(size, style) {
  const L = makeLayers(size), con = lin(style.concrete), dark = lin(style.dark), ka = lin(style.kerbA), kb = lin(style.kerbB), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 12, seed, 4), fine = valueNoise(u, v, 200, seed + 1), k = 0.8 + 0.25 * (n - 0.5) + 0.1 * (fine - 0.5);
    p.r = con[0] * k; p.g = con[1] * k; p.b = con[2] * k; p.rough = 0.9; p.metal = 0; p.h = 0.5 + 0.06 * (fine - 0.5);
    const pour = Math.min((v * 4) % 1, 1 - ((v * 4) % 1)) < 0.008;                       // a joint every 3 m
    if (pour) { p.r *= 0.7; p.g *= 0.7; p.b *= 0.7; p.h -= 0.2; }
    if (u < 0.125) {                                                                    // the kerb
      const c = Math.floor(v * 12) % 2 ? ka : kb, grime = 0.75 + 0.25 * n;
      p.r = c[0] * grime; p.g = c[1] * grime; p.b = c[2] * grime; p.rough = 0.6; p.h = 0.5 + 0.15 * Math.sin(u / 0.125 * Math.PI);
    } else if (u >= 0.375) {                                                            // underside: darker, weather-stained
      const stain = Math.max(0, fbm(u * 0.3, v, 24, seed + 3, 3) - 0.45);
      p.r = (con[0] * k) * (1 - stain) + dark[0] * stain; p.g = (con[1] * k) * (1 - stain) + dark[1] * stain; p.b = (con[2] * k) * (1 - stain) + dark[2] * stain;
      p.r *= 0.75; p.g *= 0.75; p.b *= 0.75;
    }
    p.er = 0; p.eg = 0; p.eb = 0;
  });
}

/** Per-theme asphalt tones: a touch of the place in the dust and the concrete. */
const ASPHALT = Object.freeze({
  cyber_grid: { base: 0x2c2d30, patch: 0x1f2023, line: 0xe8e8e2, dust: 0x4a4a4c, concrete: 0x8c8c88, dark: 0x3a3a3a },
  astral_vortex: { base: 0x2e2d33, patch: 0x222128, line: 0xe6e4ee, dust: 0x4c4a54, concrete: 0x8a8890, dark: 0x38363e },
  solar_ruins: { base: 0x3a3430, patch: 0x2c2723, line: 0xf0e8d8, dust: 0x8a6448, concrete: 0xb49e86, dark: 0x5a4636 },
  arctic_overdrive: { base: 0x2e3236, patch: 0x22262a, line: 0xf2f6f8, dust: 0xb8c4cc, concrete: 0x9aa2a8, dark: 0x3e4448 },
});

const cache = new Map();
/**
 * The theme table under a road skin. Neon: the theme's own deck and trim, the Stage 2 glow levels. Asphalt: the painters
 * above and no road emission at all (the tunnel glass keeps a faint tint so it still reads as glass).
 */
export function skinDef(def, skin) {
  skin = resolveRoadSkin(skin);
  const key = def.id + '|' + skin;
  let d = cache.get(key);
  if (d) return d;
  if (skin === 'neon') {
    d = Object.freeze({ ...def, roadSkin: 'neon', deckPainter: deckLayers, trimPainter: trimLayers, roadGlow: Object.freeze({ deck: 2 * GLOW.deckLine, rail: GLOW.rail, glass: 1.0, landmark: 1.0, cap: GLOW.gapCap, lip: GLOW.padFar }) });
  } else {
    const a = ASPHALT[def.id] || ASPHALT.cyber_grid;
    d = Object.freeze({
      ...def, roadSkin: 'asphalt', deckPainter: asphaltDeckLayers, trimPainter: kerbTrimLayers,
      deck: Object.freeze({ base: a.base, patch: a.patch, line: a.line, dust: a.dust, glow: 0x000000, seed: def.deck.seed }),
      trim: Object.freeze({ concrete: a.concrete, dark: a.dark, metal: 0x8e9298, kerbA: 0xb8302a, kerbB: 0xe8e6e0, glow: 0x000000, seed: def.trim.seed }),
      roadGlow: Object.freeze({ deck: 0, rail: 0, glass: 0.25, landmark: 0.5, cap: GLOW.gapCapPaint, lip: GLOW.padNear }),   // a jump's end face and stripes are paint: seen at night, never blooming
    });
  }
  cache.set(key, d);
  return d;
}
