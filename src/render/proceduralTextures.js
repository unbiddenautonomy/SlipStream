// src/render/proceduralTextures.js — procedural PBR maps on typed arrays, uploaded through an offscreen canvas (Stage 2, 6.5).
// Port of reference/web/textures.js. A layer set is { size, albedo(rgb linear 0..1), height(0..1), rough, metal, emissive(rgb linear) }.
// Everything above toTexture is pure (Node-testable); toTexture and toMaps are the only functions that touch the DOM.
import { CanvasTexture, SRGBColorSpace, NoColorSpace, RepeatWrapping, ClampToEdgeWrapping } from 'three';

export function makeLayers(size) {
  const n = size * size;
  return { size, albedo: new Float32Array(n * 3), height: new Float32Array(n).fill(0.5), rough: new Float32Array(n).fill(0.7), metal: new Float32Array(n), emissive: new Float32Array(n * 3) };
}

// deterministic lattice noise, tileable with period `per` cells in both directions
function hash2(ix, iy, seed) { let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ seed; h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
export function valueNoise(u, v, per, seed) {
  const x = u * per, y = v * per, ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), w = (a) => ((a % per) + per) % per;
  const a = hash2(w(ix), w(iy), seed), b = hash2(w(ix + 1), w(iy), seed), c = hash2(w(ix), w(iy + 1), seed), d = hash2(w(ix + 1), w(iy + 1), seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
export function fbm(u, v, per, seed, oct = 4) { let s = 0, a = 0.5, p = per; for (let o = 0; o < oct; o++) { s += a * valueNoise(u, v, p, seed + o * 101); a *= 0.5; p *= 2; } return s / (1 - Math.pow(0.5, oct)); }

/** paint(layers, fn): fn(u, v, px) is called per texel with px = { r,g,b, h, rough, metal, er,eg,eb } preloaded; mutate px. */
export function paint(L, fn) {
  const S = L.size, px = { r: 0, g: 0, b: 0, h: 0, rough: 0, metal: 0, er: 0, eg: 0, eb: 0 };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x, u = (x + 0.5) / S, v = (y + 0.5) / S;
    px.r = L.albedo[i * 3]; px.g = L.albedo[i * 3 + 1]; px.b = L.albedo[i * 3 + 2]; px.h = L.height[i]; px.rough = L.rough[i]; px.metal = L.metal[i];
    px.er = L.emissive[i * 3]; px.eg = L.emissive[i * 3 + 1]; px.eb = L.emissive[i * 3 + 2];
    fn(u, v, px);
    L.albedo[i * 3] = px.r; L.albedo[i * 3 + 1] = px.g; L.albedo[i * 3 + 2] = px.b; L.height[i] = px.h; L.rough[i] = px.rough; L.metal[i] = px.metal;
    L.emissive[i * 3] = px.er; L.emissive[i * 3 + 1] = px.eg; L.emissive[i * 3 + 2] = px.eb;
  }
  return L;
}

const toSRGB = (c) => { const x = c <= 0 ? 0 : c >= 1 ? 1 : c; return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)); };
const to8 = (c) => Math.round(255 * (c <= 0 ? 0 : c >= 1 ? 1 : c));

/** Sobel normal map from the height layer. strength is the height range in texels. Wraps in v, clamps in u (wrapU false). */
export function normalFromHeight(L, strength = 2, wrapU = false) {
  const S = L.size, out = new Uint8ClampedArray(S * S * 4), H = L.height;
  const at = (x, y) => { const yy = (y + S) % S, xx = wrapU ? (x + S) % S : (x < 0 ? 0 : x >= S ? S - 1 : x); return H[yy * S + xx]; };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const gx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
    const gy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
    let nx = -gx * strength, ny = -gy * strength, nz = 1; const m = 1 / Math.hypot(nx, ny, nz); nx *= m; ny *= m; nz *= m;
    const o = (y * S + x) * 4; out[o] = to8(nx * 0.5 + 0.5); out[o + 1] = to8(ny * 0.5 + 0.5); out[o + 2] = to8(nz * 0.5 + 0.5); out[o + 3] = 255;
  }
  return out;
}

/** Pack the layers into four RGBA8 images: albedo (sRGB), normal, orm (g = roughness, b = metalness), emissive (sRGB). */
export function bake(L, normalStrength = 2) {
  const S = L.size, n = S * S, albedo = new Uint8ClampedArray(n * 4), orm = new Uint8ClampedArray(n * 4), emissive = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    albedo[i * 4] = toSRGB(L.albedo[i * 3]); albedo[i * 4 + 1] = toSRGB(L.albedo[i * 3 + 1]); albedo[i * 4 + 2] = toSRGB(L.albedo[i * 3 + 2]); albedo[i * 4 + 3] = 255;
    orm[i * 4] = 255; orm[i * 4 + 1] = to8(L.rough[i]); orm[i * 4 + 2] = to8(L.metal[i]); orm[i * 4 + 3] = 255;
    emissive[i * 4] = toSRGB(L.emissive[i * 3]); emissive[i * 4 + 1] = toSRGB(L.emissive[i * 3 + 1]); emissive[i * 4 + 2] = toSRGB(L.emissive[i * 3 + 2]); emissive[i * 4 + 3] = 255;
  }
  return { size: S, albedo, normal: normalFromHeight(L, normalStrength), orm, emissive };
}

/** RGBA8 image -> CanvasTexture through an offscreen canvas (the only place that touches the DOM). */
export function toTexture(pixels, size, { srgb = false, anisotropy = 8 } = {}) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
  canvas.getContext('2d').putImageData(new ImageData(pixels, size, size), 0, 0);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = srgb ? SRGBColorSpace : NoColorSpace; tex.wrapS = ClampToEdgeWrapping; tex.wrapT = RepeatWrapping; tex.anisotropy = anisotropy; tex.flipY = false;
  return tex;
}
export function toMaps(baked, anisotropy = 8) {
  return {
    map: toTexture(baked.albedo, baked.size, { srgb: true, anisotropy }), normalMap: toTexture(baked.normal, baked.size, { anisotropy }),
    orm: toTexture(baked.orm, baked.size, { anisotropy }), emissiveMap: toTexture(baked.emissive, baked.size, { srgb: true, anisotropy }),
  };
}

const band = (x, c, w) => { const d = Math.abs(x - c); return d < w ? 1 : 0; };
const soft = (x, c, w, f) => { const d = Math.abs(x - c); return d <= w ? 1 : d >= w + f ? 0 : 1 - (d - w) / f; };
const hex = (h) => { const c = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }; return [c((h >> 16) & 255), c((h >> 8) & 255), c(h & 255)]; };

/**
 * Road deck. u runs across the full drivable width (0 = left edge, 1 = right edge), v along the lap, one tile = 12 m.
 * style = { base, alt, line, glow, panelsV, plateU, wear, seed }.
 */
export function deckLayers(size, style) {
  const L = makeLayers(size), base = hex(style.base), alt = hex(style.alt), line = hex(style.line), glow = hex(style.glow), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 8, seed, 4), n2 = fbm(u, v, 32, seed + 7, 3);
    // plates: panelsV seams per tile along the road, plateU plates across
    const pv = v * style.panelsV, pu = u * style.plateU, sv = Math.min(pv % 1, 1 - (pv % 1)), su = Math.min(pu % 1, 1 - (pu % 1));
    const seam = Math.max(sv < 0.012 * style.panelsV ? 1 : 0, su < 0.004 * style.plateU ? 1 : 0);
    const plate = hash2(Math.floor(pu), Math.floor(pv), seed + 3);
    const k = 0.75 + 0.5 * (plate - 0.5) * style.wear + 0.35 * (n - 0.5);
    const mix = plate > 0.82 ? 1 : 0;
    p.r = (base[0] + (alt[0] - base[0]) * mix) * k; p.g = (base[1] + (alt[1] - base[1]) * mix) * k; p.b = (base[2] + (alt[2] - base[2]) * mix) * k;
    p.h = 0.5 + 0.08 * (n2 - 0.5) - 0.35 * seam; p.rough = 0.80 + 0.18 * (n - 0.5) + 0.08 * seam; p.metal = 0.0;
    if (seam) { p.r *= 0.45; p.g *= 0.45; p.b *= 0.45; }
    // markings: edge lines, lane boundaries at u = 1/3 and 2/3 (dashed, 2 dashes per tile), centre hairline
    const dash = (v * 2) % 1 < 0.5 ? 1 : 0;
    const edge = Math.max(soft(u, 0.022, 0.006, 0.003), soft(u, 0.978, 0.006, 0.003));
    const lane = Math.max(soft(u, 1 / 3, 0.0035, 0.002), soft(u, 2 / 3, 0.0035, 0.002)) * dash;
    const centre = soft(u, 0.5, 0.0012, 0.001);
    const mk = Math.max(edge, lane * 0.9, centre * 0.6) * (0.75 + 0.25 * n2);
    p.r += (line[0] - p.r) * mk; p.g += (line[1] - p.g) * mk; p.b += (line[2] - p.b) * mk; p.rough += (0.62 - p.rough) * mk; p.h += 0.04 * mk;
    // emissive: the edge lines and the lane dashes glow faintly, well under the bloom threshold
    const e = Math.max(edge, lane * 0.6) * 0.5;
    p.er = glow[0] * e; p.eg = glow[1] * e; p.eb = glow[2] * e;
  });
}

/**
 * Trim atlas. u bands (see roadProfile FACES): 0..0.125 curb bevel (rail light), 0.125..0.25 lip top, 0.25..0.375 outer wall,
 * 0.375..0.75 underside, 0.75..1 keel and inner walls. v along the lap, one tile = 12 m.
 */
export function trimLayers(size, style) {
  const L = makeLayers(size), base = hex(style.metal), dark = hex(style.dark), glow = hex(style.glow), seed = style.seed | 0;
  return paint(L, (u, v, p) => {
    const n = fbm(u, v, 16, seed + 11, 3);
    const k = 0.8 + 0.4 * (n - 0.5);
    p.r = base[0] * k; p.g = base[1] * k; p.b = base[2] * k; p.metal = 0.9; p.rough = 0.32 + 0.2 * (n - 0.5); p.h = 0.5;
    const vs = (v * 4) % 1, seam = vs < 0.02 || vs > 0.98 ? 1 : 0;                       // a panel joint every 3 m
    if (seam) { p.r *= 0.5; p.g *= 0.5; p.b *= 0.5; p.h -= 0.3; p.rough = 0.6; }
    if (u < 0.125) {                                                                    // curb bevel: the rail light strip
      const s = soft(u, 0.07, 0.02, 0.006);
      p.er = glow[0] * s; p.eg = glow[1] * s; p.eb = glow[2] * s;
      p.r += (dark[0] - p.r) * (1 - s) * 0.6; p.g += (dark[1] - p.g) * (1 - s) * 0.6; p.b += (dark[2] - p.b) * (1 - s) * 0.6; p.h += 0.2 * s;
    } else if (u >= 0.375) {                                                            // underside and keel: dark with glowing ribs
      p.r = dark[0] * k; p.g = dark[1] * k; p.b = dark[2] * k; p.rough = 0.55; p.metal = 0.7;
      const rib = soft(v, 0.5, 0.012, 0.006) * (u > 0.4 && u < 0.98 ? 1 : 0);          // one rib per 12 m tile
      const spine = u > 0.75 ? soft(u, 0.8125, 0.008, 0.004) : 0;                       // a line along the keel bottom
      const e = Math.max(rib, spine);
      p.er = glow[0] * e; p.eg = glow[1] * e; p.eb = glow[2] * e; p.h += 0.25 * e;
    }
  });
}
