// src/render/sceneryTextures.js — the surfaces of the macro scenery: procedural PBR maps for building facades, roofs,
// concrete, stone, ice, rock and painted steel. Same layer pipeline as the road (proceduralTextures.js); everything above
// sceneryMaps is pure. The maps tile in both directions and are laid out in metres by the scenery shader (one tile =
// SURFACE[kind].tile metres), so a window is the same size on a 25 m and a 70 m building.
import { RepeatWrapping } from 'three';
import { makeLayers, paint, fbm, valueNoise, bake, toMaps } from './proceduralTextures.js';

const lin = (h) => { const c = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }; return [c((h >> 16) & 255), c((h >> 8) & 255), c(h & 255)]; };
function hash(ix, iy, seed) { let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ seed; h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
const set = (p, c, k = 1) => { p.r = c[0] * k; p.g = c[1] * k; p.b = c[2] * k; };

/** Metres covered by one texture tile, per surface kind. */
export const SURFACE = Object.freeze({
  facade: Object.freeze({ tile: 48 }),    // 16 bays of 3 m, 16 floors of 3 m
  roof: Object.freeze({ tile: 24 }),
  concrete: Object.freeze({ tile: 16 }),
  stone: Object.freeze({ tile: 12 }),
  ice: Object.freeze({ tile: 40 }),
  rock: Object.freeze({ tile: 30 }),
  steel: Object.freeze({ tile: 8 }),
  strata: Object.freeze({ tile: 90 }),
});

/**
 * Office tower curtain wall: dark tinted glass in a 3 m grid, aluminium mullions, a solid spandrel band at each floor slab.
 * A share of office floors is lit, a run of bays at a time, in warm or cool white, at a level that reads as a lit office at night and never blooms.
 * style = { glass, frame, spandrel, warm, cool, lit, seed }.
 */
export function facadeLayers(size, style) {
  const L = makeLayers(size), glass = lin(style.glass), frame = lin(style.frame), span = lin(style.spandrel);
  const warm = lin(style.warm), cool = lin(style.cool), seed = style.seed | 0, B = 16;
  return paint(L, (u, v, p) => {
    const bx = u * B, fy = v * B, ix = Math.floor(bx), iy = Math.floor(fy), fx = bx - ix, ff = fy - iy;
    const n = fbm(u, v, 8, seed, 3);
    const mull = fx < 0.06 || fx > 0.94, slab = ff < 0.16;
    if (slab) { set(p, span, 0.9 + 0.2 * n); p.rough = 0.7; p.metal = 0.1; p.h = 0.55; return; }
    if (mull) { set(p, frame, 0.9 + 0.2 * n); p.rough = 0.35; p.metal = 0.8; p.h = 0.6; return; }
    const tint = 0.85 + 0.3 * hash(ix >> 2, iy, seed + 5);                            // glass panels vary a little in tint
    set(p, glass, tint); p.rough = 0.08 + 0.06 * n; p.metal = 0.9; p.h = 0.45;
    // offices are lit a run of bays at a time (one tenant's floor), each window a little different
    const run = Math.floor(ix / 5), onFloor = hash(run, iy, seed + 9) < style.lit, gap = hash(ix, iy, seed + 11) < 0.18;
    if (onFloor && !gap) {
      const c = hash(run, iy, seed + 13) < 0.7 ? warm : cool, k = 0.55 + 0.45 * hash(ix, iy, seed + 21);
      const blind = ff > 0.86 ? 0.5 : 1;                                               // a blind or ceiling edge at the top
      p.er = c[0] * k * blind; p.eg = c[1] * k * blind; p.eb = c[2] * k * blind;
      p.r = c[0] * 0.2; p.g = c[1] * 0.2; p.b = c[2] * 0.2; p.rough = 0.4; p.metal = 0.0;
    }
  });
}

/** Flat roof membrane with gravel, drains and service hatches. style = { color, seed }. */
export function roofLayers(size, style) {
  const L = makeLayers(size), base = lin(style.color), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 16, seed, 4), g = valueNoise(u, v, 128, seed + 3);
    set(p, base, 0.75 + 0.4 * n + 0.15 * (g - 0.5)); p.rough = 0.9; p.metal = 0; p.h = 0.5 + 0.1 * g;
    const seam = Math.min((u * 6) % 1, 1 - ((u * 6) % 1)) < 0.01;
    if (seam) { p.r *= 0.7; p.g *= 0.7; p.b *= 0.7; p.h -= 0.1; }
  });
}

/** Board-formed concrete: horizontal pour lines, tie holes, stains running down. style = { color, seed }. */
export function concreteLayers(size, style) {
  const L = makeLayers(size), base = lin(style.color), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 8, seed, 4), fine = valueNoise(u, v, 96, seed + 1), streak = fbm(u * 0.5, v, 32, seed + 2, 2);
    set(p, base, 0.8 + 0.3 * n - 0.15 * Math.max(0, streak - 0.55)); p.rough = 0.85 + 0.1 * fine; p.h = 0.5 + 0.06 * fine;
    const pour = Math.min((v * 8) % 1, 1 - ((v * 8) % 1)) < 0.012;
    if (pour) { p.r *= 0.75; p.g *= 0.75; p.b *= 0.75; p.h -= 0.15; }
    const tu = (u * 16) % 1, tv = (v * 16) % 1;
    if (Math.hypot(tu - 0.5, tv - 0.5) < 0.04) { p.r *= 0.5; p.g *= 0.5; p.b *= 0.5; p.h -= 0.3; }
  });
}

/** Dressed sandstone in courses of offset blocks, weathered edges and wind scour. style = { color, seed }. */
export function stoneLayers(size, style) {
  const L = makeLayers(size), base = lin(style.color), seed = style.seed | 0, rows = 8;
  return paint(L, (u, v, p) => {
    const ry = v * rows, row = Math.floor(ry), fy = ry - row, rx = u * 4 + (row % 2) * 0.5, col = Math.floor(rx), fx = rx - col;
    const n = fbm(u, v, 8, seed, 5), fine = valueNoise(u, v, 128, seed + 4);
    const block = hash(((col % 4) + 4) % 4, row, seed + 7);
    const joint = Math.min(fy, 1 - fy) < 0.035 || Math.min(fx, 1 - fx) < 0.018;
    set(p, base, 0.72 + 0.25 * block + 0.3 * (n - 0.5) + 0.08 * (fine - 0.5));
    p.rough = 0.88 + 0.1 * fine; p.metal = 0;
    const edge = Math.min(Math.min(fy, 1 - fy) / 0.12, Math.min(fx, 1 - fx) / 0.06, 1);    // worn, rounded block edges
    p.h = 0.35 + 0.35 * Math.sqrt(edge) + 0.12 * (n - 0.5) + 0.05 * fine;
    if (joint) { p.r *= 0.45; p.g *= 0.42; p.b *= 0.4; p.h = 0.15; }
  });
}

/** Glacial ice: compressed blue layers, white snow crust, cracks. style = { ice, snow, seed }. */
export function iceLayers(size, style) {
  const L = makeLayers(size), ice = lin(style.ice), snow = lin(style.snow), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 6, seed, 5), strata = 0.5 + 0.5 * Math.sin((v * 14 + 1.5 * n) * Math.PI * 2);
    const s = Math.min(1, Math.max(0, (n - 0.48) * 4));                                  // snow patches
    const k = 0.85 + 0.25 * strata;
    p.r = (ice[0] * k) * (1 - s) + snow[0] * s; p.g = (ice[1] * k) * (1 - s) + snow[1] * s; p.b = (ice[2] * k) * (1 - s) + snow[2] * s;
    p.rough = 0.25 + 0.55 * s; p.metal = 0; p.h = 0.5 + 0.2 * (n - 0.5) + 0.1 * s;
    const crack = Math.abs(fbm(u, v, 12, seed + 3, 3) - 0.5) < 0.012;
    if (crack) { p.r *= 0.6; p.g *= 0.7; p.b *= 0.8; p.h -= 0.25; }
  });
}

/** Asteroid basalt: dark, pitted, with lighter dust in the hollows. style = { color, dust, seed }. */
export function rockLayers(size, style) {
  const L = makeLayers(size), base = lin(style.color), dust = lin(style.dust), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 6, seed, 5), pits = valueNoise(u, v, 48, seed + 2), fine = valueNoise(u, v, 160, seed + 5);
    const d = Math.max(0, 0.45 - n) * 2.2;
    p.r = base[0] * (0.8 + 0.4 * fine) * (1 - d) + dust[0] * d; p.g = base[1] * (0.8 + 0.4 * fine) * (1 - d) + dust[1] * d; p.b = base[2] * (0.8 + 0.4 * fine) * (1 - d) + dust[2] * d;
    p.rough = 0.92; p.metal = 0; p.h = 0.5 + 0.3 * (n - 0.5) - 0.25 * Math.max(0, pits - 0.7) + 0.05 * fine;
  });
}

/** Painted steel: aviation bands (orange and white) along v, rivet lines, paint wear. style = { a, b, bands, seed }. */
export function steelLayers(size, style) {
  const L = makeLayers(size), a = lin(style.a), b = lin(style.b), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 8, seed, 4), c = Math.floor(v * style.bands) % 2 ? b : a;
    set(p, c, 0.8 + 0.3 * n); p.rough = (style.metal ? 0.3 : 0.5) + 0.3 * n; p.metal = style.metal ?? 0.3; p.h = 0.5;
    if (Math.min((v * style.bands) % 1, 1 - ((v * style.bands) % 1)) < 0.03) { p.h = 0.6; p.r *= 0.8; p.g *= 0.8; p.b *= 0.8; }
  });
}

/** Canyon sandstone: horizontal strata of red and buff rock, eroded ledges, desert varnish streaks. style = { color, band, seed }. */
export function strataLayers(size, style) {
  const L = makeLayers(size), base = lin(style.color), band = lin(style.band), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const warp = 0.04 * (fbm(u, v, 4, seed + 1, 3) - 0.5), y = v + warp, n = fbm(u, v, 8, seed, 5), fine = valueNoise(u, v, 128, seed + 3);
    const layer = Math.floor(y * 14), lt = y * 14 - layer, pick = hash(layer, 0, seed + 7);
    const c = pick < 0.35 ? band : base, k = 0.7 + 0.45 * hash(layer, 1, seed + 9) + 0.25 * (n - 0.5);
    set(p, c, k);
    const varnish = Math.max(0, fbm(u * 3, v * 0.3, 16, seed + 5, 3) - 0.6) * 1.5;           // dark streaks running down
    p.r *= 1 - varnish; p.g *= 1 - varnish * 1.1; p.b *= 1 - varnish * 1.1;
    p.rough = 0.9; p.metal = 0;
    p.h = 0.5 + 0.25 * Math.sin(lt * Math.PI) * (0.5 + pick) + 0.1 * (n - 0.5) + 0.04 * fine;   // ledges stand out
    if (lt < 0.05) { p.r *= 0.7; p.g *= 0.7; p.b *= 0.7; p.h -= 0.2; }
  });
}

export const SURFACE_LAYERS = Object.freeze({ facade: facadeLayers, roof: roofLayers, concrete: concreteLayers, stone: stoneLayers, ice: iceLayers, rock: rockLayers, steel: steelLayers, strata: strataLayers });

const cache = new Map();
/**
 * The maps of one surface (cached by kind and style for the life of the page: a theme's scenery reuses them on every
 * track). Wrap is repeat in both directions.
 * @param {string} kind  a SURFACE key.
 * @param {Object} style  that kind's style table.
 */
export function sceneryMaps(kind, style, size = 256) {
  if (typeof document === 'undefined') return { map: null, normalMap: null, orm: null, emissiveMap: null };   // Node tests: no canvas
  const key = kind + JSON.stringify(style) + size;
  let m = cache.get(key);
  if (m) return m;
  m = toMaps(bake(SURFACE_LAYERS[kind](size, style), kind === 'facade' ? 1.5 : 3), 8);
  for (const t of Object.values(m)) { t.wrapS = RepeatWrapping; t.wrapT = RepeatWrapping; t.needsUpdate = true; }
  cache.set(key, m);
  return m;
}
