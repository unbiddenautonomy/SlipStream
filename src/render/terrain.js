// src/render/terrain.js — the land a road is laid on (environment rebuild).
//
// terrainOf(track, spec, verge?) -> plan pure, cached per track, spec and verge:
//   plan.heightAt(x, z) -> y             the land's height anywhere
//   plan.roadDist(x, z) -> metres        horizontal distance to the nearest road sample (capped at TERRAIN.distReach)
//   plan.sea                             the sea's level when the theme has one (spec.sea metres under the lowest road point), else null
//   plan.samples                         the road samples the land was fitted to (tests)
//   plan.tiles()                         [{ x0, z0, lod }] the tiles a mesh is built from
// createTerrain({ track, def, quality?, verge? }) -> { group, plan, y(x, z), stats, dispose() } | null
//   spec.hidden: the plan only, nothing drawn (the city's level under its haze: haze.js)
//   spec.void: nothing stands on it either (open space): the plan is kept for its distance and height fields, which
//              place what drifts beside the road (groundCover.js `adrift`)
//
// The land is a height function, not a painted floor. It starts from a datum that follows the road's own height (so the
// land climbs and drops with the lap), adds the theme's landscape (plains, canyons, mesas), and is then fitted to the
// road, which is the only thing it reads (track.frames through getFrameAt; no assumption about the lap's shape):
//   ceiling   near any stretch of road the land is held below that road's surface: 0.7 m under the deck (inside the
//             hull, so it never shows through), 0.3 m under it on a flat verge beside the lip, then free to rise at the
//             local cut slope. The lowest ceiling wins, so nothing is ever buried: a crossing leaves the lower road in a
//             cutting and loops stand on the ground they touch. Under a jump and under and beside an open bridge it
//             is a ravine deeper than a car falls before it is wrecked (TUNING.car.FALL_DEPTH), for as far along the
//             road as the fall carries it.
//   floor     where the land would lie within embankMax of a level stretch, it is raised to carry it (an embankment);
//             lower than that and the road is left to bridge (roadFurniture stands piers on the land below).
// Presentation only: nothing here is read by physics.
import { BufferGeometry, Color, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, Uint32BufferAttribute, Vector3 } from 'three';
import { FRAME_COUNT, createTrackFrame } from '../contracts.js';
import { TUNING } from '../engine/tuning.js';
import { BLOOM_GUARD_CAP, GUARD_FROM, GUARD_TO } from './glow.js';
import { sceneryMaps } from './sceneryTextures.js';
import { SUN_SHADOW } from './sunShadow.js';

export const TERRAIN = Object.freeze({
  tile: 256,                                           // metres: one terrain tile
  // level of detail by distance from the road (not from the camera: a racer never leaves it): cell size, the distance
  // from the road within which a tile gets it, and how many tiles a side are merged into one mesh
  lods: Object.freeze([
    Object.freeze({ cell: 4, within: 150, block: 1 }),
    Object.freeze({ cell: 8, within: 520, block: 2 }),
    Object.freeze({ cell: 16, within: 1400, block: 4 }),
    Object.freeze({ cell: 64, within: 5600, block: 8 }),
  ]),
  sub: 2,                                              // road samples per frame
  footDrop: 0.7, vergeDrop: 0.3, vergeFlat: 2.5,       // metres under the deck, under the lip, and of level verge
  vergeJet: 19,                                        // the level verge of a jet race: the flight corridor reaches 16 m past the road's edge
  embankSlope: 0.5, embankMax: 9,                      // an embankment falls 1 in 2; the road bridges anything deeper
  bridgeGrow: 3,                                       // samples a bridge decision spreads along the road
  levelUp: 0.8, levelRun: 0.6,                         // a sample is "level" when its normal and tangent are this upright and flat
  structDrop: 1.2,                                     // metres kept under the lowest point of a rolled or steep stretch
  // the ravine under a jump and under an open bridge: a car that leaves the road there falls TUNING.car.FALL_DEPTH
  // before it is wrecked, drifting outward and carried on along the road, and must not meet the land on the way
  fallClear: 1.5,                                      // metres more than that depth
  fallOut: 38,                                         // metres from the road's centre line it can reach (measured: 36.5 at most over 238 falls)
  fallAhead: 30, fallBack: 12,                         // metres of road after and before the stretch that it can fall beside (measured: 27.5 past it)
  reach: 52,                                           // metres beyond the road edge that a sample can still shape
  hashCell: 64,
  datumCell: 64, datumSoft: 70, datumStep: 4,          // the datum grid, its softening radius and the frames it reads
  datumDrop: 2,                                        // metres the open land lies under the datum
  distCell: 16, distReach: 176,                        // the road-distance grid
  shadeCell: 16, shadeSteps: 44, shadeSoft: 0.14,      // baked sun visibility: march the coarse grid toward the sun
  aoRadius: 56, aoDepth: 34,
  skirt: 1.5,                                          // skirt depth in cells: hides the seam between two levels of detail
  shadowLift: 0.45,                                    // metres toward the sun that the land's own shadow lookups are taken
});

// ---- deterministic lattice noise (unitless coordinates; callers divide metres by a feature size) ----
function hash2(ix, iz, seed) { let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1) ^ seed; h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise(x, z, seed) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed), c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}
function fbm(x, z, oct, seed) {
  let s = 0, a = 0.5, n = 0;
  for (let i = 0; i < oct; i++) { s += a * vnoise(x, z, seed + i * 101); n += a; const t = x * 1.6 + z * 1.2; z = z * 1.6 - x * 1.2 + 9.3; x = t + 17.1; a *= 0.5; }
  return s / n;
}
const sstep = (a, b, x) => { const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a); return t * t * (3 - 2 * t); };
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

/** A piecewise-linear profile through [x0, y0, x1, y1, ...] (x ascending), flat beyond both ends. */
function profile(pts, x) {
  if (x <= pts[0]) return pts[1];
  for (let i = 2; i < pts.length; i += 2) if (x < pts[i]) return pts[i - 1] + (pts[i + 1] - pts[i - 1]) * (x - pts[i - 2]) / (pts[i] - pts[i - 2]);
  return pts[pts.length - 1];
}
// a mesa from its foot inward: a talus apron, a cliff, a bench, the cap rock, a near-level top
const MESA = Object.freeze([0, 0, 0.3, 0.2, 0.38, 0.56, 0.46, 0.6, 0.54, 0.96, 0.7, 1, 1.6, 1.06]);
// a canyon from its centre line outward (share of its depth): the wash, a cliff, a bench, the rim cliff, the plain
const CANYON = Object.freeze([0.014, 1, 0.026, 0.52, 0.038, 0.46, 0.05, 0.04, 0.066, 0]);

/**
 * Landscapes: metres above the datum at (x, z), given the horizontal distance d to the road. Whatever stands above the
 * plain keeps back from the road by moving its foot, not by being squashed: a cliff stays a cliff.
 */
export const LANDSCAPE = Object.freeze({
  /** No land to see (the city): a level spec.drop metres under the road's own height, for towers and piers to stand on in the haze. */
  level(x, z, d, seed, base, spec) { return -spec.drop; },
  /** Red-rock desert: rolling hardpan with dry washes, stepped canyons cut into it, cliff-sided mesas and buttes on it. */
  desert(x, z, d, seed) {
    const wx = x + 220 * (fbm(x / 800, z / 800, 3, seed + 11) - 0.5), wz = z + 220 * (fbm(x / 800 + 31.7, z / 800, 3, seed + 12) - 0.5);
    let h = 10 * (fbm(x / 340, z / 340, 4, seed + 1) - 0.5) + 1.3 * (fbm(x / 42, z / 42, 3, seed + 2) - 0.5);
    // dry washes: shallow braided channels over the plain
    const wash = Math.abs(fbm(wx / 260, wz / 260, 3, seed + 13) - 0.5) * 2;
    h -= 2.4 * (1 - sstep(0.0, 0.16, wash));
    // what breaks a straight rim into alcoves and prows, and cuts gullies back into a cliff
    const gully = 1 - Math.abs(2 * vnoise(wx / 44, wz / 44, seed + 8) - 1);
    const rag = 0.06 * (fbm(x / 130, z / 130, 3, seed + 7) - 0.5) - 0.022 * gully * gully;
    // how far whatever stands on the plain keeps back from the road: open ground, then at most the talus, then the cliffs
    const back = d - (8 + 62 * fbm(x / 300, z / 300, 3, seed + 9)) + 26 * (fbm(x / 70, z / 70, 2, seed + 10) - 0.5), cap = back <= 0 ? 0 : back < 24 ? 0.3 * back / 24 : 0.3 + (back - 24) / 190;
    // mesas: plateaus of a broad noise
    let t = (fbm(wx / 1100 + 7.3, wz / 1100 - 2.9, 3, seed + 5) + rag - 0.505) / 0.16;
    if (t > 0) h += (58 + 80 * fbm(x / 900, z / 900, 2, seed + 6)) * profile(MESA, t < cap ? t : cap);
    // buttes: the same form a quarter the size, where a third noise allows them
    let u = (fbm(wx / 300 - 11.9, wz / 300 + 4.2, 3, seed + 15) + 0.6 * rag - 0.6) / 0.11;
    if (u > 0 && t < 0.3) h += (22 + 50 * fbm(x / 500 + 3.3, z / 500, 2, seed + 16)) * profile(MESA, u < cap ? u : cap) * (1 - sstep(0.1, 0.3, t));
    // canyons: the zero line of another noise is a dry river course
    const c = Math.abs(fbm(wx / 1700 - 3.1, wz / 1700 + 5.7, 3, seed + 3) - 0.5) * 2 + 0.5 * rag;
    if (c < 0.066) h -= (42 + 46 * fbm(x / 800, z / 800, 2, seed + 4)) * profile(CANYON, c);
    return h;
  },
  /**
   * Polar coast: snowfields in long swells, massifs with ridged crests that keep their feet back from the road, and
   * glacial troughs and bays cut down to the sea (`base` metres below the datum here), which is where the water shows.
   */
  arctic(x, z, d, seed, base) {
    const wx = x + 160 * (fbm(x / 700, z / 700, 3, seed + 11) - 0.5), wz = z + 160 * (fbm(x / 700 + 31.7, z / 700, 3, seed + 12) - 0.5);
    let h = 14 * (fbm(x / 420, z / 420, 4, seed + 1) - 0.5) + 1.1 * (fbm(x / 36, z / 36, 2, seed + 2) - 0.5);
    // massifs where a broad noise is high; on them ridged noise, squared, so the crests are steep enough to be rock
    const m = sstep(0.33, 0.6, fbm(wx / 1500 + 5.1, wz / 1500, 3, seed + 4)), rise = 0.2 + 0.8 * sstep(16, 240, d);
    const r = 1 - Math.abs(2 * fbm(wx / 560, wz / 560, 4, seed + 3) - 1);
    h += (150 * m + 130 * m * r * r) * rise;
    // crags: the same a quarter the size, anywhere, larger on the massifs
    const k = 1 - Math.abs(2 * fbm(wx / 150 + 3.7, wz / 150 - 8.1, 3, seed + 7) - 1);
    h += 22 * k * k * (0.25 + 0.75 * m) * sstep(14, 110, d);
    // troughs along the zero line of a noise, and whole bays where a larger noise is low and the land is not far above
    // the sea: both take the land down to 12 m under the water (150 m at most), over a short run, so the shore is a
    // cliff of ice. A bay keeps a shore of uneven width beside the road: the lap runs along the water, not over it.
    const c = Math.abs(fbm(wx / 2600 - 3.1, wz / 2600 + 5.7, 3, seed + 5) - 0.5) * 2;
    const trough = 1 - sstep(0.03, 0.1, c);
    const shore = fbm(x / 520 + 2.2, z / 520, 2, seed + 8);
    const bay = (1 - sstep(0.36, 0.46, fbm(x / 3400 + 9.2, z / 3400 - 4.4, 2, seed + 6))) * (1 - sstep(45, 95, base)) * sstep(40 + 160 * shore, 140 + 360 * shore, d);
    const sink = sstep(0.3, 0.62, trough > bay ? trough : bay), floor = -(base + 12 < 150 ? base + 12 : 150);
    return h + (floor - h) * sink;
  },
});

/** How steeply the land may rise from the verge at (x, z): gentle banks in most places, rock cuts in some. */
function cutSlope(x, z, seed) { return 0.36 + 1.7 * sstep(0.46, 0.6, fbm(x / 420, z / 420, 2, seed + 21)); }

const plans = new WeakMap();                          // track -> Map(spec -> Map(verge -> plan))

/**
 * The land under one track. Pure: the same track, spec and verge give the same land. Cached for the life of the track object.
 * @param {Object} track  a TrackDef.
 * @param {{kind: string, seed: number}} spec  ThemeDef.terrain.
 * @param {number} [verge]  metres of level ground beside the road before the land may rise (TERRAIN.vergeJet in a jet race).
 */
export function terrainOf(track, spec, verge = TERRAIN.vergeFlat) {
  let m = plans.get(track);
  if (!m) { m = new Map(); plans.set(track, m); }
  let v = m.get(spec);
  if (!v) { v = new Map(); m.set(spec, v); }
  let p = v.get(verge);
  if (!p) { p = planTerrain(track, spec, verge); v.set(verge, p); }
  return p;
}

function planTerrain(track, spec, verge) {
  const T = TERRAIN, N = FRAME_COUNT, n = N * T.sub, F = track.frames, f = createTrackFrame(), wider = verge - T.vergeFlat;
  const seed = ((track.geometryHash >>> 0) ^ Math.imul(spec.seed | 0, 0x9e3779b1)) | 0;
  const land = LANDSCAPE[spec.kind];
  // ---- road samples ----
  const px = new Float32Array(n), py = new Float32Array(n), pz = new Float32Array(n);
  const ax = new Float32Array(n), az = new Float32Array(n), tilt = new Float32Array(n);     // unit horizontal "across", and the deck's rise per metre across
  const lx = new Float32Array(n), lz = new Float32Array(n), grade = new Float32Array(n);    // unit horizontal "along", and the rise per metre along
  const halfW = new Float32Array(n), halfL = new Float32Array(n), low = new Float32Array(n), rad = new Float32Array(n);
  const kind = new Uint8Array(n);                     // 0 level road, 1 structure (rolled or steep), 2 a jump, an open bridge or the road a fall from one is carried beside
  const bridge = new Uint8Array(n);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let k = 0; k < n; k++) {
    track.getFrameAt(k / n, f);
    const P = f.position, B = f.binormal, Tn = f.tangent, Nn = f.normal, W = f.width;
    px[k] = P.x; py[k] = P.y; pz[k] = P.z;
    x0 = Math.min(x0, P.x); x1 = Math.max(x1, P.x); z0 = Math.min(z0, P.z); z1 = Math.max(z1, P.z);
    const bh = Math.hypot(B.x, B.z), th = Math.hypot(Tn.x, Tn.z), nh = Math.hypot(Nn.x, Nn.z);
    const split = f.profileType === 'split', extra = split ? Math.max(0, f.splitOffset - W / 4) : 0, lift = split ? Math.max(0, f.splitLift) : 0;
    halfW[k] = W / 2 + extra;
    const fr = F[Math.floor(k / T.sub) % N], gap = fr.isGap || fr.hasRails === false;   // a jump, or a bridge with open edges
    const level = Nn.y >= T.levelUp && th >= T.levelRun && bh > 0.5;
    kind[k] = gap ? 2 : level ? 0 : 1;
    if (bh > 1e-3) { ax[k] = B.x / bh; az[k] = B.z / bh; tilt[k] = B.y / bh; } else { ax[k] = 1; az[k] = 0; tilt[k] = 0; }
    if (th > 1e-3) { lx[k] = Tn.x / th; lz[k] = Tn.z / th; grade[k] = clamp(Tn.y / th, -1.5, 1.5); } else { lx[k] = 0; lz[k] = 1; grade[k] = 0; }
    py[k] -= lift;                                    // a fork's lower branch
    // a structure's lowest point and horizontal reach, whatever its roll
    low[k] = P.y - lift - halfW[k] * Math.abs(B.y) - 2.8 * Math.max(0, Nn.y) - 0.4 - T.structDrop;
    rad[k] = halfW[k] * bh + 2.8 * nh + 1.5;
  }
  for (let k = 0; k < n; k++) { const j = (k + 1) % n; halfL[k] = 0.5 * Math.hypot(px[j] - px[k], pz[j] - pz[k]) + 0.35; }
  // the level road a falling car is carried along beside is part of the ravine too
  const per = track.length / n, ahead = Math.ceil(T.fallAhead / per), behind = Math.ceil(T.fallBack / per), falls = [];
  for (let k = 0; k < n; k++) if (kind[k] === 2) falls.push(k);
  for (const k of falls) for (let q = -behind; q <= ahead; q++) { const j = (k + q + n) % n; if (kind[j] === 0) kind[j] = 2; }
  for (let k = 0; k < n; k++) halfL[k] = Math.max(halfL[k], halfL[(k + n - 1) % n]);

  // ---- spatial hash of the samples ----
  const hc = T.hashCell, hx0 = x0 - 4 * hc, hz0 = z0 - 4 * hc, hnx = Math.ceil((x1 - x0) / hc) + 8, hnz = Math.ceil((z1 - z0) / hc) + 8;
  const buckets = new Array(hnx * hnz);
  for (let k = 0; k < n; k++) { const i = Math.floor((px[k] - hx0) / hc) + hnx * Math.floor((pz[k] - hz0) / hc); (buckets[i] || (buckets[i] = [])).push(k); }

  // ---- the road-distance grid: min horizontal distance to a sample's centre line, less its half width ----
  const dc = T.distCell, dx0 = x0 - T.distReach - dc, dz0 = z0 - T.distReach - dc, dnx = Math.ceil((x1 - x0 + 2 * T.distReach) / dc) + 3, dnz = Math.ceil((z1 - z0 + 2 * T.distReach) / dc) + 3;
  const dist = new Float32Array(dnx * dnz).fill(T.distReach);
  for (let k = 0; k < n; k++) {
    const r = T.distReach + halfW[k], i0 = Math.max(0, Math.floor((px[k] - r - dx0) / dc)), i1 = Math.min(dnx - 1, Math.ceil((px[k] + r - dx0) / dc));
    const j0 = Math.max(0, Math.floor((pz[k] - r - dz0) / dc)), j1 = Math.min(dnz - 1, Math.ceil((pz[k] + r - dz0) / dc));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(dx0 + i * dc - px[k], dz0 + j * dc - pz[k]) - halfW[k], o = i + j * dnx;
      if (d < dist[o]) dist[o] = d < 0 ? 0 : d;
    }
  }
  const bil = (g, gx0, gz0, cell, nx, nz, x, z, out) => {
    const u = (x - gx0) / cell, v = (z - gz0) / cell;
    if (u < 0 || v < 0 || u >= nx - 1 || v >= nz - 1) return out;
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j, o = i + j * nx;
    return (g[o] * (1 - fu) + g[o + 1] * fu) * (1 - fv) + (g[o + nx] * (1 - fu) + g[o + nx + 1] * fu) * fv;
  };
  const roadDist = (x, z) => bil(dist, dx0, dz0, dc, dnx, dnz, x, z, T.distReach);

  // ---- the datum: the road's height spread over the plane (inverse distance, softened), on a coarse grid ----
  const far = TERRAIN.lods[TERRAIN.lods.length - 1].within + T.tile, gc = T.datumCell;
  const gx0 = x0 - far - gc, gz0 = z0 - far - gc, gnx = Math.ceil((x1 - x0 + 2 * far) / gc) + 3, gnz = Math.ceil((z1 - z0 + 2 * far) / gc) + 3;
  const datum = new Float32Array(gnx * gnz), soft2 = T.datumSoft * T.datumSoft, step = T.datumStep * T.sub;
  let meanY = 0; for (let k = 0; k < n; k++) meanY += py[k]; meanY /= n;
  for (let j = 0; j < gnz; j++) for (let i = 0; i < gnx; i++) {
    const x = gx0 + i * gc, z = gz0 + j * gc;
    let sw = 0, sy = 0;
    for (let k = 0; k < n; k += step) { if (kind[k] === 1) continue; const ddx = x - px[k], ddz = z - pz[k], q = ddx * ddx + ddz * ddz + soft2, w = 1 / (q * Math.sqrt(q)); sw += w; sy += w * py[k]; }
    datum[i + j * gnx] = sw > 0 ? sy / sw : meanY;
  }
  const datumAt = (x, z) => bil(datum, gx0, gz0, gc, gnx, gnz, x, z, meanY);
  // a theme with a sea (spec.sea metres under the lowest road point) tells its landscape how far above it the land starts
  let minY = Infinity; for (let i = 0; i < N; i++) minY = Math.min(minY, F[i].position.y);
  const sea = spec.sea === undefined || spec.sea === null ? null : minY - spec.sea;
  const open = (x, z, d) => { const y = datumAt(x, z); return y - T.datumDrop + land(x, z, d - wider, seed, sea === null ? 0 : y - sea, spec); };   // a wider verge moves the whole landscape back

  // ---- which level samples bridge: the open land under them lies too far below; spread along the road, islands removed ----
  const deep = new Uint8Array(n);
  for (let k = 0; k < n; k++) deep[k] = kind[k] !== 0 || open(px[k], pz[k], 0) < py[k] - T.embankMax ? 1 : 0;
  for (let k = 0; k < n; k++) { let any = 0; for (let s = -T.bridgeGrow; s <= T.bridgeGrow; s++) any |= deep[(k + s + n) % n]; bridge[k] = any; }

  const fallDrop = TUNING.car.FALL_DEPTH + T.fallClear;
  /** The land's height at (x, z). */
  function heightAt(x, z) {
    const d = roadDist(x, z), base = open(x, z, d);
    if (d > T.reach + wider + 2) return base;
    let C = Infinity, Fl = -Infinity, slope = -1;
    // a cut is not a ramp: where the theme asks (spec.rough), its face steepens and eases in ledges a few metres across
    const rough = spec.rough ? spec.rough * (vnoise(x / 19, z / 19, seed + 31) + 0.5 * vnoise(x / 7, z / 7, seed + 32) - 0.75) : 0;
    const r = T.reach + wider + 40, i0 = Math.max(0, Math.floor((x - r - hx0) / hc)), i1 = Math.min(hnx - 1, Math.floor((x + r - hx0) / hc));
    const j0 = Math.max(0, Math.floor((z - r - hz0) / hc)), j1 = Math.min(hnz - 1, Math.floor((z + r - hz0) / hc));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const b = buckets[i + j * hnx];
      if (!b) continue;
      for (let q = 0; q < b.length; q++) {
        const k = b[q], ddx = x - px[k], ddz = z - pz[k];
        if (kind[k] === 1) {                          // rolled or steep: a disc under its lowest point
          const e = Math.hypot(ddx, ddz) - rad[k] - wider;
          if (e > T.reach) continue;
          if (slope < 0) slope = cutSlope(x, z, seed);
          const c = low[k] + (e > 0 ? e * slope : 0);
          if (c < C) C = c;
          continue;
        }
        const u = ddx * ax[k] + ddz * az[k], a = ddx * lx[k] + ddz * lz[k];
        const eu = Math.abs(u) - halfW[k], ea = Math.abs(a) - halfL[k], e = Math.hypot(eu > 0 ? eu : 0, ea > 0 ? ea : 0);
        if (e > T.reach + wider) continue;
        if (slope < 0) slope = cutSlope(x, z, seed);
        const s = py[k] + tilt[k] * clamp(u, -halfW[k], halfW[k]) + grade[k] * clamp(a, -halfL[k], halfL[k]);
        if (kind[k] === 2) { const out = T.fallOut - halfW[k], c = s - fallDrop + (e > out ? (e - out) * slope : 0); if (c < C) C = c; continue; }
        const top = e <= 0 ? s - T.footDrop : s - T.vergeDrop, out = e > verge ? e - verge : 0;
        const c = top + out * slope * (1 + rough * (out < 10 ? out / 10 : 1));
        if (c < C) C = c;
        if (!bridge[k]) { const fl = top - out * T.embankSlope; if (fl > Fl) Fl = fl; }
      }
    }
    const h = base > Fl ? base : Fl;
    return h < C ? h : C;
  }

  const tiles = () => {
    const out = [], t = T.tile, L = T.lods, reachOut = L[L.length - 1].within;
    const tx0 = Math.floor((x0 - reachOut) / t), tx1 = Math.ceil((x1 + reachOut) / t), tz0 = Math.floor((z0 - reachOut) / t), tz1 = Math.ceil((z1 + reachOut) / t);
    const halfDiag = t * Math.SQRT1_2;
    for (let tz = tz0; tz < tz1; tz++) for (let tx = tx0; tx < tx1; tx++) {
      const cx = (tx + 0.5) * t, cz = (tz + 0.5) * t;
      // distance from the tile to the road: the grid where it reaches, else the distance to the road's bounds
      let d = roadDist(cx, cz);
      if (d >= T.distReach - 1) d = Math.max(T.distReach, Math.hypot(Math.max(x0 - cx, 0, cx - x1), Math.max(z0 - cz, 0, cz - z1)));
      d = Math.max(0, d - halfDiag);
      if (d >= T.distReach - halfDiag - 1 && d < L[1].within) {       // between the grid's reach and the second level: measure exactly
        let best = Infinity;
        for (let k = 0; k < n; k += 4) { const q = Math.hypot(px[k] - cx, pz[k] - cz); if (q < best) best = q; }
        d = Math.max(0, best - halfDiag);
      }
      let lod = -1;
      for (let q = 0; q < L.length; q++) if (d < L[q].within) { lod = q; break; }
      if (lod >= 0) out.push({ x0: tx * t, z0: tz * t, lod });
    }
    return out;
  };

  return { spec, seed, verge, sea, heightAt, roadDist, datumAt, tiles, bounds: { x0, x1, z0, z1 }, meanY, samples: { n, px, py, pz, ax, az, tilt, lx, lz, grade, halfW, halfL, kind, bridge, low, rad } };
}

// ---------------------------------------------------------------------------------------------- the mesh

const NOISE_GLSL = /* glsl */`
  float tHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float tNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(tHash(i), tHash(i + vec2(1.0, 0.0)), f.x), mix(tHash(i + vec2(0.0, 1.0)), tHash(i + vec2(1.0, 1.0)), f.x), f.y); }`;

/**
 * The land's material: a lit standard material whose colour and normal come from world-space projections, so no
 * texture is ever stretched down a cliff. Floors take the theme's ground from above; walls take its strata by world
 * height (bands run level across every face) times a close-up rock detail. aShade carries the baked sun visibility,
 * the ambient occlusion and the nearness of the road.
 */
function terrainMaterial(spec, sunDir, sea = null) {
  const floor = sceneryMaps(spec.floor.kind, spec.floor.style, 512), wall = sceneryMaps(spec.wall.kind, spec.wall.style, 512), detail = sceneryMaps(spec.detail.kind, spec.detail.style, 512);
  const m = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0 });
  m.onBeforeCompile = (shader) => {
    if (!shader.fragmentShader.includes(GUARD_FROM)) throw new Error('terrain: shader line not found');
    Object.assign(shader.uniforms, {
      tFloor: { value: floor.map }, tFloorN: { value: floor.normalMap }, tWall: { value: wall.map }, tWallN: { value: wall.normalMap }, tDetail: { value: detail.map }, tDetailN: { value: detail.normalMap },
      uTile: { value: new Vector3(spec.floor.tile, spec.wall.tile, spec.detail.tile) }, uSlope: { value: new Vector3(spec.slope[0], spec.slope[1], spec.bump ?? 1) }, uPatch: { value: spec.patch ?? 0.08 },
      uVerge: { value: new Color(spec.verge ?? 0x8c8378) }, uTint: { value: new Color(spec.tint ?? 0xffffff) }, uBloomGuard: { value: BLOOM_GUARD_CAP },
      uSunDir: { value: sunDir },
      uSea: { value: new Vector3(sea ?? 0, sea !== null && spec.shore ? spec.shore.height : 0, 0) }, uIce: { value: new Color(spec.shore ? spec.shore.color : 0xffffff) },
    });
    // the land is a coarse smooth-shaded mesh, so where the sun grazes it one facet shades the next: its own shadow
    // lookups are taken TERRAIN.shadowLift metres nearer the sun (what stands on it still shadows it from that far up)
    shader.uniforms.uShadowLift = { value: TERRAIN.shadowLift / SUN_SHADOW.depth };
    shader.vertexShader = 'attribute vec3 aShade;\nuniform float uShadowLift;\nvarying vec3 vTPos; varying vec3 vTNor; varying vec3 vShade;\n' + shader.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvTPos = position; vTNor = normal; vShade = aShade;')
      .replace('#include <shadowmap_vertex>', '#include <shadowmap_vertex>\n#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0\n\tvDirectionalShadowCoord[ 0 ].z -= uShadowLift;\n#endif');
    shader.fragmentShader = /* glsl */`
      uniform sampler2D tFloor; uniform sampler2D tFloorN; uniform sampler2D tWall; uniform sampler2D tWallN; uniform sampler2D tDetail; uniform sampler2D tDetailN;
      uniform vec3 uTile; uniform vec3 uSlope; uniform vec3 uVerge; uniform vec3 uTint; uniform vec3 uSunDir; uniform float uBloomGuard;
      uniform vec3 uSea; uniform vec3 uIce; uniform float uPatch;
      varying vec3 vTPos; varying vec3 vTNor; varying vec3 vShade;
      ${NOISE_GLSL}
    ` + shader.fragmentShader
      .replace('#include <map_fragment>', /* glsl */`
        vec3 tn = normalize(vTNor);
        vec3 tw = abs(tn); tw = tw * tw * tw; tw = tw * tw; tw /= max(tw.x + tw.y + tw.z, 1e-4);
        vec2 sx = vec2(vTPos.z, vTPos.y), sz = vec2(vTPos.x, vTPos.y);
        float macro = tNoise(vTPos.xz / 330.0) * 0.6 + tNoise(vTPos.xz / 71.0) * 0.4;
        // the floor at three sizes, each turned against the last, so no tile shows from the cockpit or from a kilometre off
        float tNear = 1.0 - smoothstep(60.0, 260.0, vViewPosition.z > 0.0 ? vViewPosition.z : -vViewPosition.z);
        vec2 fq = vTPos.xz / uTile.x;
        vec3 fl = mix(texture2D(tFloor, mat2(0.829, -0.559, 0.559, 0.829) * fq / 5.3 + 0.37).rgb, texture2D(tFloor, fq).rgb, 0.3 + 0.3 * tNear) * 0.62
                + texture2D(tFloor, mat2(0.326, 0.946, -0.946, 0.326) * fq / 27.0 + 0.61).rgb * 0.38;
        float wxz = max(tw.x + tw.z, 1e-4);
        vec3 band = (texture2D(tWall, sx / uTile.y).rgb * tw.x + texture2D(tWall, sz / uTile.y).rgb * tw.z) / wxz;
        vec3 det = (texture2D(tDetail, sx / uTile.z).rgb * tw.x + texture2D(tDetail, sz / uTile.z).rgb * tw.z) / wxz;
        vec3 rk = band * (0.6 + 1.6 * det.g);
        // a theme with a sea (spec.shore): what is steep within uSea.y metres of the water is glacier ice, not rock
        float icy = uSea.y > 0.0 ? 1.0 - smoothstep(uSea.x + 0.45 * uSea.y, uSea.x + uSea.y, vTPos.y + 6.0 * (macro - 0.5)) : 0.0;
        rk = mix(rk, uIce * (0.55 + 0.9 * det.g) * (0.8 + 0.4 * band.g), icy);
        // uSlope.x < uSlope.y: rock below, floor above; uPatch breaks the line between them up (snow lying in patches on a face)
        float steep = 1.0 - smoothstep(uSlope.x, uSlope.y, tn.y + uPatch * (macro - 0.5) + (uPatch - 0.08) * (det.g + tNoise(vTPos.xz / 13.0) - 1.0));
        vec3 tcol = mix(fl, rk, steep) * (0.8 + 0.4 * macro);
        // the ice foot: for a couple of metres above the water a shore is sea ice, however gently it rises
        float foot = uSea.y > 0.0 ? 1.0 - smoothstep(uSea.x + 0.5, uSea.x + 2.4, vTPos.y + 1.8 * (tNoise(vTPos.xz / 9.0) - 0.5)) : 0.0;
        tcol = mix(tcol, uIce * (0.45 + 0.55 * fl.g), 0.8 * foot);
        tcol = mix(tcol, uVerge * (0.75 + 0.5 * fl.g), vShade.z * (1.0 - steep) * 0.6);
        diffuseColor.rgb = tcol * uTint;`)
      .replace('#include <normal_fragment_maps>', /* glsl */`
        vec3 nY = texture2D(tFloorN, vTPos.xz / uTile.x).xyz * 2.0 - 1.0;
        vec3 nX = texture2D(tDetailN, sx / uTile.z).xyz + texture2D(tWallN, sx / uTile.y).xyz - 1.0;   // rock grain and the strata's ledges
        vec3 nZ = texture2D(tDetailN, sz / uTile.z).xyz + texture2D(tWallN, sz / uTile.y).xyz - 1.0;
        nX = vec3(nX.xy * uSlope.z + tn.zy, tn.x); nY = vec3(nY.xy * uSlope.z + tn.xz, tn.y); nZ = vec3(nZ.xy * uSlope.z + tn.xy, tn.z);
        vec3 wn = normalize(nX.zyx * tw.x + nY.xzy * tw.y + nZ.xyz * tw.z);
        normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);`)
      .replace('#include <lights_fragment_end>', /* glsl */`#include <lights_fragment_end>
        // ground that faces away from the sun takes none of it, whatever its grain says: without this the grain catches
        // light on a face the shadow map has in shade, and the mesh shows through as a net of dark lines
        float sunLit = vShade.x * smoothstep(0.02, 0.2, dot(normalize(vTNor), uSunDir));
        reflectedLight.directDiffuse *= sunLit; reflectedLight.directSpecular *= sunLit;
        reflectedLight.indirectDiffuse *= vShade.y; reflectedLight.indirectSpecular *= vShade.y;`)
      .replace(GUARD_FROM, GUARD_TO);
  };
  m.customProgramCacheKey = () => 'terrain';
  return m;
}

/**
 * @param {{track: Object, def: Object, quality?: string, verge?: number}} opts  the TrackDef, the ThemeDef (def.terrain,
 *   def.sunDir), the render quality id (LOW halves the detail next to the road) and the level verge (terrainOf).
 */
export function createTerrain({ track, def, quality = 'MEDIUM', verge = TERRAIN.vergeFlat }) {
  const spec = def.terrain;
  if (!spec) return null;
  const T = TERRAIN, plan = terrainOf(track, spec, verge), group = new Group();
  group.name = 'terrain';
  // a level nothing is drawn of (spec.hidden): the plan alone, for what stands on it
  if (spec.hidden || spec.void) return { group, plan, stats: { tris: 0, verts: 0, meshes: 0 }, y: plan.heightAt, dispose() { group.removeFromParent(); } };
  const lodShift = quality === 'LOW' ? 1 : 0;        // LOW: 8 m cells by the road
  const sun = new Vector3().copy(def.sunDir).normalize(), sh = Math.hypot(sun.x, sun.z) || 1e-3;

  // ---- a coarse height grid over everything a sun ray or an occlusion probe can reach ----
  const L = T.lods, sc = T.shadeCell, reachS = L[2].within + T.tile, b = plan.bounds;
  const sx0 = b.x0 - reachS, sz0 = b.z0 - reachS, snx = Math.ceil((b.x1 - b.x0 + 2 * reachS) / sc) + 2, snz = Math.ceil((b.z1 - b.z0 + 2 * reachS) / sc) + 2;
  const coarse = new Float32Array(snx * snz);
  for (let j = 0; j < snz; j++) for (let i = 0; i < snx; i++) coarse[i + j * snx] = plan.heightAt(sx0 + i * sc, sz0 + j * sc);
  const coarseAt = (x, z, out) => {
    const u = (x - sx0) / sc, v = (z - sz0) / sc;
    if (u < 0 || v < 0 || u >= snx - 1 || v >= snz - 1) return out;
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j, o = i + j * snx;
    return (coarse[o] * (1 - fu) + coarse[o + 1] * fu) * (1 - fv) + (coarse[o + snx] * (1 - fu) + coarse[o + snx + 1] * fu) * fv;
  };
  /** Share of the sun a point sees past the land between it and the sun (soft edge), and its ambient occlusion. */
  const sunVis = (x, y, z) => {
    let vis = 1;
    const dx = sun.x / sh * sc, dz = sun.z / sh * sc, dy = sun.y / sh * sc;
    for (let s = 1; s <= T.shadeSteps && vis > 0; s++) {
      const hgt = coarseAt(x + dx * s, z + dz * s, -1e9), ray = y + dy * s + 4;        // 4 m up: a wash or a verge is not a shadow caster
      const k = (ray - hgt) / (s * sc * T.shadeSoft) + 0.5;
      if (k < vis) vis = k;
    }
    return vis < 0 ? 0 : vis;
  };
  const occl = (x, y, z) => {
    let s = 0;
    for (let q = 0; q < 8; q++) { const a = q * Math.PI / 4; s += Math.max(0, coarseAt(x + Math.cos(a) * T.aoRadius, z + Math.sin(a) * T.aoRadius, y) - y); }
    return 1 - 0.55 * Math.min(1, s / (8 * T.aoDepth));
  };

  // ---- tiles into merged meshes ----
  const blocks = new Map();                           // lod|bx|bz -> { pos, nor, shade, idx }
  const stats = { tiles: 0, tris: 0, meshes: 0, verts: 0 };
  for (const t of plan.tiles()) {
    const lod = Math.min(L.length - 1, t.lod + (t.lod === 0 ? lodShift : 0)), cell = L[lod].cell, nq = Math.round(T.tile / cell), bs = L[t.lod].block * T.tile;
    const key = t.lod + '|' + Math.floor(t.x0 / bs) + '|' + Math.floor(t.z0 / bs);
    let blk = blocks.get(key);
    if (!blk) { blk = { pos: [], nor: [], shade: [], idx: [], lod: t.lod }; blocks.set(key, blk); }
    // heights with a one-cell border for the normals
    const w = nq + 3, H = new Float32Array(w * w);
    for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) H[i + j * w] = plan.heightAt(t.x0 + (i - 1) * cell, t.z0 + (j - 1) * cell);
    const base = blk.pos.length / 3, row = nq + 1, shadeOn = t.lod <= 2;
    for (let j = 0; j <= nq; j++) for (let i = 0; i <= nq; i++) {
      const o = (i + 1) + (j + 1) * w, x = t.x0 + i * cell, z = t.z0 + j * cell, y = H[o];
      const nx = H[o - 1] - H[o + 1], nz = H[o - w] - H[o + w], ny = 2 * cell, nl = Math.hypot(nx, ny, nz);
      blk.pos.push(x, y, z); blk.nor.push(nx / nl, ny / nl, nz / nl);
      blk.shade.push(shadeOn ? sunVis(x, y, z) : 1, shadeOn ? occl(x, y, z) : 1, 1 - sstep(1, 14, plan.roadDist(x, z)));
    }
    for (let j = 0; j < nq; j++) for (let i = 0; i < nq; i++) {
      const a = base + i + j * row, c = a + row;
      // the diagonal that follows the land better
      if (Math.abs(H[(i + 1) + (j + 1) * w] - H[(i + 2) + (j + 2) * w]) <= Math.abs(H[(i + 2) + (j + 1) * w] - H[(i + 1) + (j + 2) * w])) blk.idx.push(a, c, c + 1, a, c + 1, a + 1);
      else blk.idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
    // skirts: each edge again, lowered, so a neighbour of another level of detail never leaves a crack
    const drop = Math.max(6, T.skirt * cell), edge = (i0, j0, di, dj, flip) => {
      const s0 = blk.pos.length / 3;
      for (let q = 0; q <= nq; q++) {
        const v = base + (i0 + di * q) + (j0 + dj * q) * row;
        blk.pos.push(blk.pos[v * 3], blk.pos[v * 3 + 1] - drop, blk.pos[v * 3 + 2]); blk.nor.push(blk.nor[v * 3], blk.nor[v * 3 + 1], blk.nor[v * 3 + 2]);
        blk.shade.push(blk.shade[v * 3], blk.shade[v * 3 + 1], blk.shade[v * 3 + 2]);
      }
      for (let q = 0; q < nq; q++) {
        const a = base + (i0 + di * q) + (j0 + dj * q) * row, c = base + (i0 + di * (q + 1)) + (j0 + dj * (q + 1)) * row, a2 = s0 + q, c2 = s0 + q + 1;
        if (flip) blk.idx.push(a, a2, c, c, a2, c2); else blk.idx.push(a, c, a2, c, c2, a2);
      }
    };
    edge(0, 0, 1, 0, false); edge(0, nq, 1, 0, true); edge(0, 0, 0, 1, true); edge(nq, 0, 0, 1, false);
    stats.tiles++;
  }
  const material = terrainMaterial(spec, sun, plan.sea), geometries = [];
  for (const blk of blocks.values()) {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(blk.pos, 3)); g.setAttribute('normal', new Float32BufferAttribute(blk.nor, 3));
    g.setAttribute('aShade', new Float32BufferAttribute(blk.shade, 3)); g.setIndex(new Uint32BufferAttribute(blk.idx, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    const mesh = new Mesh(g, material);
    mesh.receiveShadow = true; mesh.castShadow = blk.lod <= 1; mesh.matrixAutoUpdate = false; mesh.name = 'terrain' + blk.lod;
    group.add(mesh); geometries.push(g);
    stats.tris += blk.idx.length / 3; stats.verts += blk.pos.length / 3; stats.meshes++;
  }

  return {
    group, plan, stats,
    /** The land's height at (x, z). */
    y: plan.heightAt,
    dispose() {
      group.removeFromParent();
      for (const g of geometries) g.dispose();
      material.dispose();
      geometries.length = 0;
    },
  };
}
