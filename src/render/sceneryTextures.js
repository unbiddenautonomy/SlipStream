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
  curtain: Object.freeze({ tile: 48, size: 512, relief: 2.2 }),   // 16 bays, 16 floors: the modelled towers' glass wall
  slit: Object.freeze({ tile: 48, size: 512, relief: 2.6 }),      // the same grid as heavy panels with slot windows
  roof: Object.freeze({ tile: 24 }),
  concrete: Object.freeze({ tile: 16 }),
  stone: Object.freeze({ tile: 12 }),
  ice: Object.freeze({ tile: 40 }),
  rock: Object.freeze({ tile: 30 }),
  steel: Object.freeze({ tile: 8 }),
  strata: Object.freeze({ tile: 90 }),
  sand: Object.freeze({ tile: 14, relief: 2.2 }),      // open ground, seen from above (terrain.js)
  snow: Object.freeze({ tile: 18, relief: 1.6 }),
  sandstone: Object.freeze({ tile: 2.4 }),                         // stones you pass at a few metres: grain, thin beds, pits
  floe: Object.freeze({ tile: 3 }),                                // broken sea ice at a few metres: fracture veils, bubbles
  leaves: Object.freeze({ tile: 1.2, relief: 4 }),                 // the leaf mass of a bush: small leaves over dark gaps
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

/**
 * What is seen through one lit office window, as brightness: ceiling lights at the top, a wall behind, furniture and people
 * as dark shapes at the bottom, sometimes a blind. x, y in [0, 1] inside the glass; h are three hashes of the window.
 */
function room(x, y, h0, h1, h2) {
  let k = 0.34 + 0.3 * y;                                                            // light falls off below the ceiling
  if (y > 0.8 && y < 0.9 && ((x * (h0 < 0.5 ? 2 : 3)) % 1) > 0.22) k = 1.0;         // rows of ceiling panels
  if (y < 0.34 * (0.7 + 0.6 * h1) && ((x * 3 + h2 * 3) % 1) > 0.42) k *= 0.35;       // desks, screens, planters
  if (Math.abs(x - 0.2 - 0.6 * h2) < 0.05 && y < 0.55) k *= 0.45;                    // someone standing, or a column
  if (h1 > 0.72 && y > 1 - 0.55 * h2) k = 0.42 + 0.08 * ((y * 26) % 1);              // blind part of the way down
  return k;
}

/**
 * Unitised curtain wall of the modelled towers: two glass panels per 3 m bay between slim fins, a back-painted spandrel
 * and a projecting sill at each floor, panels that differ a little in tint and tilt. The emissive map shows every window
 * lit, in grey: the scenery shader decides per building which offices are on, and in which colour (spec.windows).
 * style = { glass, glass2, frame, spandrel, seed }.
 */
export function curtainLayers(size, style) {
  const L = makeLayers(size), glass = lin(style.glass), glass2 = lin(style.glass2), frame = lin(style.frame), span = lin(style.spandrel), seed = style.seed | 0, B = 16;
  return paint(L, (u, v, p) => {
    const bx = u * B, fy = v * B, ix = Math.floor(bx), iy = Math.floor(fy), fx = bx - ix, ff = fy - iy, n = fbm(u, v, 16, seed, 3), grime = fbm(u * 2, v * 0.25, 32, seed + 3, 2);
    const half = fx < 0.5 ? 0 : 1, px = (fx * 2) % 1, id = ix * 2 + half, wear = 0.86 + 0.28 * n - 0.16 * Math.max(0, grime - 0.5);
    if (ff < 0.055) { set(p, frame, 1.25 * wear); p.rough = 0.38; p.metal = 0.75; p.h = 0.92; return; }                  // sill: catches the light
    if (ff < 0.075) { set(p, frame, 0.25); p.rough = 0.8; p.metal = 0; p.h = 0.3; return; }                              // shadow gap under it
    if (fx < 0.045 || fx > 0.955) { set(p, frame, wear); p.rough = 0.32; p.metal = 0.85; p.h = 1.0; return; }            // fin between bays
    if (px < 0.035 || px > 0.965) { set(p, frame, 0.7 * wear); p.rough = 0.35; p.metal = 0.8; p.h = 0.66; return; }      // slim mullion
    if (ff < 0.27) {                                                                                                     // spandrel: opaque glass over the slab
      set(p, span, wear * (0.85 + 0.3 * hash(id, iy, seed + 5))); p.rough = 0.22; p.metal = 0.35; p.h = 0.5;
      if (ff > 0.255) { set(p, frame, 0.6 * wear); p.h = 0.62; } return;
    }
    const h0 = hash(id, iy, seed + 9), h1 = hash(id, iy, seed + 11), h2 = hash(id, iy, seed + 13), x = (px - 0.035) / 0.93, y = (ff - 0.27) / 0.73, mix = 0.3 + 0.5 * hash(id >> 1, iy >> 1, seed + 7) + 0.3 * y, k = 0.8 + 0.45 * h0;
    p.r = (glass[0] + (glass2[0] - glass[0]) * mix) * k; p.g = (glass[1] + (glass2[1] - glass[1]) * mix) * k; p.b = (glass[2] + (glass2[2] - glass[2]) * mix) * k;
    p.rough = 0.05 + 0.05 * n + 0.05 * h1; p.metal = 0.9; p.h = 0.4 + 0.05 * (h1 - 0.5) * x + 0.05 * (h2 - 0.5) * y;       // each pane sits a little out of true, so reflections break up
    const e = room(x, y, h0, h1, h2); p.er = e; p.eg = e; p.eb = e;
  });
}

/**
 * Heavy panel wall: dark composite plates with bolted joints, a deep slot window on most floors, louvred plant floors and
 * vertical service channels. Emissive as in curtainLayers. style = { panel, panel2, glass, trim, seed }.
 */
export function slitLayers(size, style) {
  const L = makeLayers(size), panel = lin(style.panel), panel2 = lin(style.panel2), glass = lin(style.glass), trim = lin(style.trim), seed = style.seed | 0, B = 16;
  return paint(L, (u, v, p) => {
    const bx = u * B, fy = v * B, ix = Math.floor(bx), iy = Math.floor(fy), fx = bx - ix, ff = fy - iy, n = fbm(u, v, 16, seed, 4), run = fbm(u * 2, v * 0.25, 32, seed + 3, 2);
    const wide = (ix >> 1) + ((iy >> 1) % 2) * 0.5, plate = hash(ix >> 1, iy >> 1, seed + 5), wear = (0.8 + 0.35 * n + 0.28 * (plate - 0.5)) * (1 - 0.3 * Math.max(0, run - 0.5)), chan = ix % 8 === 3, louvre = iy % 16 === 11;
    if (chan && fx > 0.3 && fx < 0.7) { set(p, trim, 0.5 * wear); p.rough = 0.45; p.metal = 0.7; p.h = Math.abs(fx - 0.5) < 0.07 ? 0.6 : 0.12; if (((v * B * 2) % 1) < 0.08) p.h = 0.7; return; }   // service channel: a pipe on brackets
    if (louvre && ff > 0.08 && ff < 0.94) { const t = (ff * 9) % 1; set(p, trim, 0.35 + 0.5 * t); p.rough = 0.5; p.metal = 0.6; p.h = 0.2 + 0.5 * t; return; }
    const slot = !chan && !louvre && hash(ix >> 2, iy, seed + 17) > 0.16, sy = (ff - 0.36) / 0.34;
    if (slot && sy > 0 && sy < 1) {
      if (fx < 0.03 || fx > 0.97) { set(p, trim, 0.6); p.rough = 0.4; p.metal = 0.7; p.h = 0.42; return; }
      const h0 = hash(ix, iy, seed + 9), h1 = hash(ix, iy, seed + 11), h2 = hash(ix, iy, seed + 13); set(p, glass, 0.8 + 0.5 * h0); p.rough = 0.07; p.metal = 0.85; p.h = 0.2;
      const e = 0.6 * room((fx - 0.03) / 0.94, 0.25 + 0.75 * sy, h0, h1, h2) + 0.3; p.er = e; p.eg = e; p.eb = e; return;
    }
    if (slot && ((sy > -0.13 && sy <= 0) || (sy >= 1 && sy < 1.16))) { set(p, trim, (sy >= 1 ? 0.75 : 1.3) * wear); p.rough = 0.4; p.metal = 0.7; p.h = 0.86; return; }   // hood and sill round the slot
    const c = plate > 0.62 ? panel2 : panel; set(p, c, wear); p.rough = 0.55 + 0.2 * n; p.metal = 0.25; p.h = 0.62 + 0.03 * n + 0.05 * (plate - 0.5);
    const jx = Math.abs(((wide % 1) + (bx / 2 - Math.floor(bx / 2))) % 1), jy = (fy / 2) % 1;
    if (jx < 0.012 || jx > 0.988 || jy < 0.014 || jy > 0.986) { set(p, c, 0.35); p.h = 0.3; p.rough = 0.8; }                 // plate joints
    const cx = Math.min(jx, 1 - jx), cy = Math.min(jy, 1 - jy); if (Math.hypot(cx - 0.045, cy - 0.05) < 0.012) { set(p, trim, 1.4); p.h = 0.7; p.metal = 0.8; }   // bolts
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

/** Canyon sandstone: horizontal strata of red and buff rock, eroded ledges, desert varnish streaks. style = { color, band, seed, varnish?, joint? }
 *  (varnish and joint scale the streaks and the dark line under each bed: 1 by default, less on a wall seen whole). */
export function strataLayers(size, style) {
  const L = makeLayers(size), base = lin(style.color), band = lin(style.band), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const warp = 0.04 * (fbm(u, v, 4, seed + 1, 3) - 0.5), y = v + warp, n = fbm(u, v, 8, seed, 5), fine = valueNoise(u, v, 128, seed + 3);
    const layer = Math.floor(y * 14), lt = y * 14 - layer, pick = hash(layer, 0, seed + 7);
    const c = pick < 0.35 ? band : base, k = 0.7 + 0.45 * hash(layer, 1, seed + 9) + 0.25 * (n - 0.5);
    set(p, c, k);
    const varnish = Math.max(0, fbm(u * 3, v * 0.3, 16, seed + 5, 3) - 0.6) * 1.5 * (style.varnish ?? 1);   // dark streaks running down
    p.r *= 1 - varnish; p.g *= 1 - varnish * 1.1; p.b *= 1 - varnish * 1.1;
    p.rough = 0.9; p.metal = 0;
    p.h = 0.5 + 0.25 * Math.sin(lt * Math.PI) * (0.5 + pick) + 0.1 * (n - 0.5) + 0.04 * fine;   // ledges stand out
    if (lt < 0.05) { const j = 1 - 0.3 * (style.joint ?? 1); p.r *= j; p.g *= j; p.b *= j; p.h -= 0.2; }
  });
}

/** Desert hardpan seen from above: packed sand in wind-laid drifts, gravel and scattered stones. style = { color, dark, seed }. */
export function sandLayers(size, style) {
  const L = makeLayers(size), base = lin(style.color), dark = lin(style.dark), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 4, seed, 5), drift = fbm(u, v, 9, seed + 2, 3), fine = valueNoise(u, v, 160, seed + 3), grit = valueNoise(u, v, 144, seed + 4);
    const ripple = 0.5 + 0.5 * Math.sin((u * 22 + v * 9 + 2.5 * drift) * Math.PI * 2);       // wind ripples on the drifts
    const loose = Math.min(1, Math.max(0, (drift - 0.45) * 5));                              // loose sand over hardpan
    const k = 0.82 + 0.3 * (n - 0.5) + 0.1 * (fine - 0.5);
    p.r = (dark[0] + (base[0] - dark[0]) * (0.35 + 0.65 * loose)) * k; p.g = (dark[1] + (base[1] - dark[1]) * (0.35 + 0.65 * loose)) * k; p.b = (dark[2] + (base[2] - dark[2]) * (0.35 + 0.65 * loose)) * k;
    p.rough = 0.95; p.metal = 0; p.h = 0.45 + 0.12 * (n - 0.5) + 0.05 * loose * ripple + 0.04 * fine;
    const stone = grit > 0.86 && fine > 0.5;                                                 // gravel and small stones
    if (stone) { const s = 0.7 + 0.4 * hash(Math.floor(u * 96), Math.floor(v * 96), seed + 8); p.r = dark[0] * s * 1.2; p.g = dark[1] * s * 1.15; p.b = dark[2] * s * 1.2; p.h += 0.1 * (grit - 0.86) * 7; }
  });
}

/** Wind-packed snow seen from above: sastrugi ridges, drifts, a blue cast in the hollows. style = { color, shade, seed }. */
export function snowLayers(size, style) {
  const L = makeLayers(size), base = lin(style.color), shade = lin(style.shade), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 4, seed, 5), fine = valueNoise(u, v, 128, seed + 3), ridge = 1 - Math.abs(fbm(u * 1.0, v * 2.5, 6, seed + 2, 3) - 0.5) * 2;
    const k = Math.min(1, Math.max(0, 0.35 + 0.9 * (n - 0.35) + 0.4 * (ridge - 0.6)));
    p.r = shade[0] + (base[0] - shade[0]) * k; p.g = shade[1] + (base[1] - shade[1]) * k; p.b = shade[2] + (base[2] - shade[2]) * k;
    p.rough = 0.55 + 0.3 * fine; p.metal = 0; p.h = 0.4 + 0.25 * (n - 0.5) + 0.2 * Math.max(0, ridge - 0.7) + 0.03 * fine;
  });
}

/**
 * Weathered sandstone close up: sand grain, thin beds along u (a side wall's v is its height), pits and hairline cracks.
 * Near white by default, because a modelled piece multiplies its own colour in. style = { color, stain, seed }.
 */
export function sandstoneLayers(size, style) {
  const L = makeLayers(size), base = lin(style.color), stain = lin(style.stain), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 4, seed, 5), grain = valueNoise(u, v, 128, seed + 3), warp = 0.05 * (fbm(u, v, 3, seed + 7, 3) - 0.5), y = (v + warp) * 22, bed = hash(((Math.floor(y) % 22) + 22) % 22, 0, seed + 11), t = y - Math.floor(y);
    const pit = Math.max(0, valueNoise(u, v, 26, seed + 13) - 0.74) * 3.2 * (0.4 + bed), crack = Math.abs(fbm(u, v, 3, seed + 17, 4) - 0.5) < 0.004 ? 1 : 0, joint = Math.max(0, 1 - Math.min(t, 1 - t) * 9) * (bed > 0.45 ? 1 : 0.25);
    const k = (0.74 + 0.36 * n + 0.2 * (grain - 0.5) + 0.16 * (bed - 0.5)) * (1 - 0.45 * pit) * (1 - 0.3 * crack) * (1 - 0.16 * joint), d = Math.max(0, n - 0.52) * 1.6;
    p.r = (base[0] + (stain[0] - base[0]) * d) * k; p.g = (base[1] + (stain[1] - base[1]) * d) * k; p.b = (base[2] + (stain[2] - base[2]) * d) * k;
    p.rough = 0.9; p.metal = 0; p.h = 0.5 + 0.3 * (n - 0.5) + 0.1 * (bed - 0.5) + 0.07 * (grain - 0.5) - 0.3 * pit - 0.16 * crack - 0.14 * joint;
  });
}

/**
 * Broken sea ice close up: clear and cloudy patches, white fracture lines with a veil on one side, trains of bubbles.
 * Near white, because a modelled piece multiplies its own colour in. style = { ice, cloud, seed }.
 */
export function floeLayers(size, style) {
  const L = makeLayers(size), ice = lin(style.ice), cloud = lin(style.cloud), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 3, seed, 5), c1 = fbm(u, v, 2, seed + 5, 4) - 0.5, c2 = fbm(u, v, 4, seed + 9, 3) - 0.5, line = Math.max(1 - Math.abs(c1) / 0.007, 0.7 * (1 - Math.abs(c2) / 0.006), 0);
    const veil = c1 > 0 ? Math.max(0, 1 - c1 / 0.07) * 0.45 : 0, bubble = Math.max(0, valueNoise(u, v, 90, seed + 13) - 0.8) * 3 * Math.max(0, fbm(u, v, 5, seed + 15, 2) - 0.45) * 4;
    const w = Math.min(1, Math.max(0, (n - 0.42) * 2.2) + 0.8 * line + veil + bubble);
    p.r = ice[0] + (cloud[0] - ice[0]) * w; p.g = ice[1] + (cloud[1] - ice[1]) * w; p.b = ice[2] + (cloud[2] - ice[2]) * w;
    p.rough = 0.16 + 0.5 * w; p.metal = 0; p.h = 0.5 + 0.3 * (n - 0.5) - 0.12 * line;
  });
}

/**
 * A bush's leaf mass: five layers of small leaves turned every way, the lower ones in the shade of the upper ones, and dark
 * gaps between them. Grey, because a modelled plant multiplies its own colour in. style = { color, gap, cells, seed }.
 */
export function leavesLayers(size, style) {
  const L = makeLayers(size), base = lin(style.color), gap = lin(style.gap), seed = style.seed | 0, C = style.cells | 0;
  return paint(L, (u, v, p) => {
    let k = 0, h = 0.05, vein = 0;
    for (let q = 4; q >= 0 && k === 0; q--) {                                       // from the top layer down, the first leaf hit
      const x = u * C + q * 0.37, y = v * C + q * 0.61, ix = Math.floor(x), iy = Math.floor(y);
      for (let j = -1; j <= 1 && k === 0; j++) for (let i = -1; i <= 1; i++) {
        const cx = (((ix + i) % C) + C) % C, cy = (((iy + j) % C) + C) % C, a = hash(cx, cy, seed + q * 31) * Math.PI, dx = x - (ix + i + hash(cx, cy, seed + q * 31 + 5)), dy = y - (iy + j + hash(cx, cy, seed + q * 31 + 9));
        const along = (dx * Math.cos(a) + dy * Math.sin(a)) / 0.62, across = (-dx * Math.sin(a) + dy * Math.cos(a)) / 0.2, e = along * along + Math.abs(across) * (0.65 + 0.35 * Math.abs(across));
        if (e < 1) { k = (0.34 + 0.13 * q) * (0.72 + 0.5 * hash(cx, cy, seed + q * 31 + 13)) * (0.8 + 0.25 * along); h = 0.12 + 0.17 * q + 0.14 * (1 - e); vein = Math.abs(across) < 0.12 ? 1 : 0; break; }
      }
    }
    const c = k === 0 ? gap : base, m = k === 0 ? 1 : k * (1 + 0.18 * vein); set(p, c, m); p.rough = 0.78; p.metal = 0; p.h = h;
  });
}

export const SURFACE_LAYERS = Object.freeze({ facade: facadeLayers, curtain: curtainLayers, slit: slitLayers, roof: roofLayers, concrete: concreteLayers, stone: stoneLayers, ice: iceLayers, rock: rockLayers, steel: steelLayers, strata: strataLayers, sand: sandLayers, snow: snowLayers, sandstone: sandstoneLayers, floe: floeLayers, leaves: leavesLayers });

const cache = new Map();
/**
 * The maps of one surface (cached by kind and style for the life of the page: a theme's scenery reuses them on every
 * track). Wrap is repeat in both directions.
 * @param {string} kind  a SURFACE key.
 * @param {Object} style  that kind's style table.
 */
export function sceneryMaps(kind, style, size = SURFACE[kind].size ?? 256) {
  if (typeof document === 'undefined') return { map: null, normalMap: null, orm: null, emissiveMap: null };   // Node tests: no canvas
  const key = kind + JSON.stringify(style) + size;
  let m = cache.get(key);
  if (m) return m;
  m = toMaps(bake(SURFACE_LAYERS[kind](size, style), SURFACE[kind].relief ?? (kind === 'facade' ? 1.5 : 3)), 8);
  for (const t of Object.values(m)) { t.wrapS = RepeatWrapping; t.wrapT = RepeatWrapping; t.needsUpdate = true; }
  cache.set(key, m);
  return m;
}
