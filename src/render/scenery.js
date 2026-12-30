// src/render/scenery.js — macro scenery around the track (Stage 2, 6.9; realism pass).
//
// planScenery(track, kit, density) -> [{ prop, x, y, z, scale, yaw, tiltX, tiltZ, rank }]   pure; port of planScenery in
//   reference/worldPlan.mjs
// PROP_SHAPES[id]() -> { body, accent, surfaces, base?, sea? }   the twelve props as unit geometries. body carries one
//   geometry group per entry of `surfaces` (facade, roof, stone, ...); accent (may be null) is the small warning lights.
// propBound(shape) -> metres              the largest distance from the origin to a vertex
// createScenery({ track, kit, density, groundY?, groundAt? }) -> { group, stats, setDensity(d), dispose() }
//
// Props are built as real structures: office towers with curtain walls and roofs, a TV tower, sandstone ruins, glacial
// ice, pitted asteroids, a banded steel mast. Their textures are laid out in metres (sceneryTextures.js), so a window or
// a stone course has one size whatever the instance scale. When the theme has a ground (groundY), a prop with a `base`
// stands on it: a shaft of the same surface runs from the prop's foot down to the ground, unless that would pass
// through the road. A `sea` prop (icebergs) floats at the ground's level instead.
//
// Six draws per grid cell whatever happens, so a lower density only removes props and the ones that remain do not move:
// the plan at density d is exactly the plan at density 1 filtered by rank < d. createScenery therefore plans once at
// density 1, sorts each prop's instances by rank, and setDensity only sets InstancedMesh.count.
// A kit prop with `far: true` is backdrop (mountains, distant mesas): `count` of them spread round the track, `dMin` to
// `dMax` metres beyond its extent, on the ground. They are drawn after the cells, so they never move a near prop.
import {
  BoxGeometry, BufferGeometry, Color, ConeGeometry, CylinderGeometry, Euler, Float32BufferAttribute, Group, IcosahedronGeometry,
  InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial, Quaternion, SphereGeometry, Vector3,
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { FRAME_COUNT } from '../contracts.js';
import { mulberry32, hash32 } from '../engine/prng.js';
import { GLOW, RENDER_ORDER, glowColor, bloomGuard } from './glow.js';
import { SURFACE, sceneryMaps } from './sceneryTextures.js';
import { modelShape, MODEL_SURFACES, MODEL_INFO } from './modelKit.js';
import { bakedMaterial, glowMaterial, officeLights, cityGlow, keepUnderBloom } from './modelMaterials.js';
import { hazePatch } from './haze.js';
import { cellsOf, cellSize, bounded } from './cells.js';
const N = FRAME_COUNT;
export const SCATTER = Object.freeze({ cell: 180, margin: 900, reach: 1100, clearance: 45, frameStride: 4 });

/**
 * The size a prop is placed with. A modelled piece (modelKit.js) gives its own, in metres: `bound` for a sphere and, for
 * one that stands on the ground or floats at the waterline, a footprint radius and a height. A built-in shape gives the
 * kit's `radius` (its unit bound) for the sphere and its footprint.
 */
export function propDims(prop) {
  const m = MODEL_INFO[prop.id];
  if (!m) return { R: prop.radius, foot: prop.radius, height: 2 * prop.radius };
  return { R: m.bound, foot: 0.5 * Math.hypot(m.size[0], m.size[2]), height: m.size[1] };
}
const placedOnGround = (prop) => prop.place === 'ground' || prop.place === 'sea';

/** The lowest road point less the kit's drop: where a kit's ground and waterline pieces stand (ground.js draws it there). */
export function kitGroundY(track, kit) {
  let minY = Infinity;
  for (const f of track.frames) minY = Math.min(minY, f.position.y);
  return minY - (kit.drop ?? 0);
}

/**
 * Metres between a planned prop and the road at frame f, less half the road width: what the clearance rule measures.
 * A prop on the ground is a vertical cylinder (footprint and height from its base); any other prop is a sphere.
 */
export function propClearance(prop, p, f) {
  const d = propDims(prop), dx = f.position.x - p.x, dz = f.position.z - p.z;
  if (placedOnGround(prop)) {
    const h = Math.hypot(dx, dz) - d.foot * p.scale, v = f.position.y - (p.y + d.height * p.scale);   // v > 0: the road is above the top
    return (h > 0 && v > 0 ? Math.hypot(h, v) : Math.max(h, v)) - 0.5 * f.width;
  }
  return Math.hypot(dx, f.position.y - p.y, dz) - d.R * p.scale - 0.5 * f.width;
}

/**
 * Where a ground prop stands on land of height groundAt(x, z): the lowest of nine points under its footprint, sunk a
 * little; null where those points differ by more than STAND.uneven of the prop's height (it would hang over a cliff).
 * Where the land has a sea at seaY (kit.sea), a 'sea' prop floats on it where all nine points lie STAND.draft under
 * the water, and a ground prop stands only where all of them are above it.
 */
export const STAND = Object.freeze({ ring: 0.62, sink: 0.015, uneven: 0.45, draft: 2 });
function standOn(groundAt, prop, x, z, scale, seaY = null) {
  const d = propDims(prop), r = STAND.ring * d.foot * scale;
  let lo = groundAt(x, z), hi = lo;
  for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4, y = groundAt(x + Math.cos(a) * r, z + Math.sin(a) * r); if (y < lo) lo = y; if (y > hi) hi = y; }
  if (seaY !== null) { if (prop.place === 'sea') return hi < seaY - STAND.draft ? seaY : null; if (lo < seaY) return null; }
  return hi - lo > STAND.uneven * d.height * scale ? null : lo - STAND.sink * d.height * scale;
}

/**
 * Scenery placement. kit = { seed, fill, cell?, drop?, props: [{ id, weight, radius?, sMin, sMax, yMin, yMax, tilt?, place? }] }.
 * place 'ground' stands the prop on the kit's ground (kitGroundY), 'sea' floats it at that level; otherwise it hangs at
 * yMin..yMax from the nearest road point. Props keep SCATTER.clearance from the road and do not overlap each other.
 * With `groundAt` (the theme has land: terrain.js) a ground prop stands on the land instead: on the lowest point under
 * its footprint, so no corner floats, and not at all where the land under it is too uneven to carry it. A kit with
 * `sea: true` has water at its ground level wherever the land dips under it: 'sea' props float there and nowhere else.
 * `rank` in [0, 1) says at which density a prop appears: the plan at density d is the plan at 1 filtered by rank < d,
 * because every rule (clearance, overlap) is applied to the full candidate list before the rank filter.
 */
export function planScenery(track, kit, density, groundAt = null) {
  const F = track.frames, S = SCATTER, cell = kit.cell ?? S.cell, rng = mulberry32(hash32(track.geometryHash >>> 0, kit.seed >>> 0, 0x5343454e));
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (const f of F) { x0 = Math.min(x0, f.position.x); x1 = Math.max(x1, f.position.x); z0 = Math.min(z0, f.position.z); z1 = Math.max(z1, f.position.z); }
  x0 -= S.margin; x1 += S.margin; z0 -= S.margin; z1 += S.margin;
  const nx = Math.ceil((x1 - x0) / cell), nz = Math.ceil((z1 - z0) / cell), kept = [];
  const near = kit.props.filter((p) => !p.far), wSum = near.reduce((a, p) => a + p.weight, 0), groundY = kitGroundY(track, kit);
  const seaY = groundAt && kit.sea ? groundY : null;                          // land with a sea: the kit's ground level is the water's
  for (let cz = 0; cz < nz; cz++) for (let cx = 0; cx < nx; cx++) {
    const r1 = rng(), r2 = rng(), r3 = rng(), r4 = rng(), r5 = rng(), r6 = rng();
    const rank = r1 / kit.fill;
    if (rank >= 1) continue;                                                  // never shown at any density
    const px = x0 + (cx + r2) * cell, pz = z0 + (cz + r3) * cell;
    let best = 1e18, bj = 0;
    for (let j = 0; j < N; j += S.frameStride) { const dx = F[j].position.x - px, dz = F[j].position.z - pz, d2 = dx * dx + dz * dz; if (d2 < best) { best = d2; bj = j; } }
    if (best > S.reach * S.reach) continue;
    let w = r4 * wSum, prop = near[near.length - 1];
    for (const p of near) { w -= p.weight; if (w <= 0) { prop = p; break; } }
    // a kit that crowds the road (kit.near) thins out beyond it: every cell keeps its prop within `near` metres of the road,
    // a share falling to `thin` over as many metres again and staying there (the draw a ground prop has no other use for)
    if (kit.near !== undefined && placedOnGround(prop)) { const d = Math.sqrt(best); if (d > kit.near && r6 > 1 - (1 - kit.thin) * Math.min(1, (d - kit.near) / kit.near)) continue; }
    const scale = prop.sMin + (prop.sMax - prop.sMin) * r5 * r5;
    let py = placedOnGround(prop) ? groundY : F[bj].position.y + prop.yMin + (prop.yMax - prop.yMin) * r6;
    if (groundAt && placedOnGround(prop)) { py = standOn(groundAt, prop, px, pz, scale, seaY); if (py === null) continue; }
    const tilt = placedOnGround(prop) ? 0 : (prop.tilt || 0);
    const p = { prop: prop.id, x: px, y: py, z: pz, scale, yaw: 2 * Math.PI * ((r5 * 7.13) % 1), tiltX: (r2 - 0.5) * tilt, tiltZ: (r3 - 0.5) * tilt, rank };
    let ok = true;
    for (let j = 0; j < N && ok; j += S.frameStride) if (propClearance(prop, p, F[j]) < S.clearance) ok = false;
    if (!ok) continue;
    const dims = propDims(prop), foot = (placedOnGround(prop) ? dims.foot : dims.R) * scale;
    for (const q of kept) {                                                   // no two props inside each other
      const flat = placedOnGround(prop) && placedOnGround(q.def), d = flat ? Math.hypot(q.p.x - px, q.p.z - pz) : Math.hypot(q.p.x - px, q.p.y - py, q.p.z - pz);
      if (d < 0.85 * (foot + q.foot)) { ok = false; break; }
    }
    if (!ok) continue;
    kept.push({ p, def: prop, foot });
  }
  // the backdrop: `far` props (ground or sea) spread round the track `dMin` to `dMax` metres beyond its extent, drawn after
  // the cells so the near plan never changes; the same clearance, overlap and rank rules
  const cxm = (x0 + x1) / 2, czm = (z0 + z1) / 2, reachOut = Math.hypot(x1 - x0, z1 - z0) / 2 - S.margin * Math.SQRT2;
  for (const prop of kit.props) {
    if (!prop.far) continue;
    for (let k = 0; k < prop.count; k++) {
      const r1 = rng(), r2 = rng(), r3 = rng(), r4 = rng(), r5 = rng();
      const a = 2 * Math.PI * (k + r2) / prop.count, d = reachOut + prop.dMin + (prop.dMax - prop.dMin) * r3;
      const p = { prop: prop.id, x: cxm + Math.cos(a) * d, y: groundY, z: czm + Math.sin(a) * d, scale: prop.sMin + (prop.sMax - prop.sMin) * r4, yaw: 2 * Math.PI * r5, tiltX: 0, tiltZ: 0, rank: r1 };
      let ok = true;
      if (groundAt) { const y = standOn(groundAt, prop, p.x, p.z, p.scale, seaY); if (y === null) ok = false; else p.y = y; }
      for (let j = 0; j < N && ok; j += S.frameStride) if (propClearance(prop, p, F[j]) < S.clearance) ok = false;
      const foot = propDims(prop).foot * p.scale;
      for (const q of kept) if (ok && Math.hypot(q.p.x - p.x, q.p.z - p.z) < 0.85 * (foot + q.foot)) ok = false;
      if (ok) kept.push({ p, def: prop, foot });
    }
  }
  return kept.filter((k) => k.p.rank < density).map((k) => k.p);
}

// ---- geometry helpers. Every part is non-indexed with position, normal and uv, so parts merge freely.
const at = (g, x, y, z) => g.translate(x, y, z);
const plain = (g) => (g.index ? g.toNonIndexed() : g);

/** The triangles of some groups of `g` (BoxGeometry order: +x, -x, +y, -y, +z, -z) as a new non-indexed geometry. */
function pick(g, ids) {
  const src = plain(g), out = new BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) {
    const a = src.attributes[name], k = a.itemSize, vals = [];
    for (const id of ids) { const gr = src.groups[id]; for (let i = gr.start; i < gr.start + gr.count; i++) for (let c = 0; c < k; c++) vals.push(a.array[i * k + c]); }
    out.setAttribute(name, new Float32BufferAttribute(vals, k));
  }
  return out;
}
/** A box split into its walls and its top and bottom (a facade has no windows on its roof). */
function block(w, h, d, x, y, z) {
  const g = at(new BoxGeometry(w, h, d), x, y, z);
  return { walls: pick(g, [0, 1, 4, 5]), caps: pick(g, [2, 3]) };
}

/**
 * UVs in local units, so the scenery shader can lay textures out in metres (uv * instance scale / tile).
 * 'box': planar along the dominant normal axis. 'cyl': around the Y axis at radius r, caps planar.
 */
function projectUV(g, mode = 'box', r = 0.5) {
  const p = g.attributes.position, n = g.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    let u, v;
    if (ay >= ax && ay >= az && (mode === 'box' || ay > 0.85)) { u = x; v = z; }
    else if (mode === 'cyl') { u = (Math.atan2(z, x) + Math.PI) * r; v = y; }
    else if (ax >= az) { u = z; v = y; } else { u = x; v = y; }
    uv[i * 2] = u; uv[i * 2 + 1] = v;
  }
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  return g;
}

// deterministic 3-D value noise for the rock and ice displacement
function h3(x, y, z, s) { let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(z, 0x1b873593) ^ s; h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function noise3(x, y, z, s) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z), fx = x - ix, fy = y - iy, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz), L = (a, b, t) => a + (b - a) * t;
  const c = (dx, dy, dz) => h3(ix + dx, iy + dy, iz + dz, s);
  return L(L(L(c(0, 0, 0), c(1, 0, 0), u), L(c(0, 1, 0), c(1, 1, 0), u), v), L(L(c(0, 0, 1), c(1, 0, 1), u), L(c(0, 1, 1), c(1, 1, 1), u), v), w);
}
const fbm3 = (x, y, z, s, o = 4) => { let t = 0, a = 0.5, f = 1; for (let i = 0; i < o; i++) { t += a * noise3(x * f, y * f, z * f, s + i * 31); a *= 0.5; f *= 2.03; } return t / (1 - Math.pow(0.5, o)); };

/**
 * A rock or ice body: a sphere (or any geometry) pushed in and out along its normal by fbm, welded so it shades smooth.
 * fn(x, y, z) may reshape the point afterwards (flatten a top, stretch a shard).
 */
function rocky(g, amp, freq, seed, fn = null) {
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  const m = mergeVertices(g, 1e-4), p = m.attributes.position, v = new Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const len = v.length() || 1, k = 1 + amp * (fbm3(v.x * freq, v.y * freq, v.z * freq, seed, 5) - 0.5) * 2;
    v.multiplyScalar(k);
    if (fn) fn(v, len);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  m.computeVertexNormals();
  return projectUV(plain(m));
}

/** Flutes on a column: the radius follows a scalloped profile around Y. */
function flute(g, count, depth) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), r = Math.hypot(x, z); if (r < 1e-6) continue;
    const a = Math.atan2(z, x), k = 1 - depth * Math.pow(Math.abs(Math.cos(a * count * 0.5)), 0.6);
    p.setX(i, x * k); p.setZ(i, z * k);
  }
  g.computeVertexNormals();
  return g;
}

const cyl = (rt, rb, h, seg, x, y, z, hs = 1) => at(new CylinderGeometry(rt, rb, h, seg, hs), x, y, z);
const merge = (list) => (list.length === 1 ? list[0] : mergeGeometries(list.map(plain)));
const light = (x, y, z, r) => at(new SphereGeometry(r, 8, 6), x, y, z);

/** Merge parts into one body with a geometry group per surface (in `surfaces` order). */
function body(parts) {
  const surfaces = Object.keys(parts), list = surfaces.map((k) => merge(parts[k].map((g) => (g.attributes.uv && g.userData.uvDone ? g : projectUV(plain(g), g.userData.uvMode || 'box', g.userData.uvR || 0.5)))));
  for (const g of list) for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
  for (const g of list) g.clearGroups();                // a part's own groups (box faces, cone caps) are not surfaces
  return { geo: list.length === 1 ? list[0] : mergeGeometries(list, true), surfaces };
}
const asCyl = (g, r) => { g.userData.uvMode = 'cyl'; g.userData.uvR = r; return g; };
const done = (g) => { g.userData.uvDone = true; return g; };

/**
 * Scale the whole shape so that its bound is exactly `R` (the kit's radius, which the planner keeps clear of the road):
 * the art can change without moving a single prop.
 */
function fit(shape, R) {
  const s = R / propBound(shape);
  shape.body.scale(s, s, s); if (shape.accent) shape.accent.scale(s, s, s);
  if (shape.base) { shape.base.w *= s; shape.base.d *= s; shape.base.y *= s; }
  if (shape.sea) shape.sea.sink *= s;
  return shape;
}
const shape = (parts, accent, R, extra = {}) => { const b = body(parts); return fit({ body: b.geo, accent, surfaces: b.surfaces, ...extra }, R); };

/** The bound each shape is fitted to: the kit radius less 8 mm (the kits' radii are the contract the plan was tested with). */
export const PROP_FIT = Object.freeze({
  tower: 2.132, slab: 1.832, antenna: 3.122, crystal: 1.602, orb: 1.372, monolith: 1.532,
  column: 2.972, arch: 3.062, mesa: 1.832, iceberg: 1.002, spire: 2.582, mast: 3.152,
});

/** Every shape is { body, accent, surfaces, base?, sea? }: Y up, origin in the middle, metres before the instance scale. */
export const PROP_SHAPES = Object.freeze({
  // ---- cyber_grid: a night city below the road. Office towers, a low office block, a TV tower.
  tower: () => {
    const a = block(1, 2.7, 1, 0, -0.65, 0), b = block(0.8, 0.7, 0.8, 0, 1.05, 0), c = block(0.62, 0.35, 0.62, 0, 1.575, 0);
    return shape({
      facade: [a.walls, b.walls, c.walls],
      roof: [a.caps, b.caps, c.caps, at(new BoxGeometry(0.3, 0.12, 0.22), 0.08, 1.81, -0.05), at(new BoxGeometry(0.14, 0.08, 0.14), -0.17, 1.79, 0.15)],
      steel: [asCyl(cyl(0.012, 0.02, 0.3, 6, 0, 1.9, 0), 0.02)],
    }, light(0, 2.06, 0, 0.022), PROP_FIT.tower, { base: { w: 1, d: 1, y: -2, surface: 'facade' } });
  },
  slab: () => {
    const a = block(2.6, 0.55, 1.7, 0, -0.175, 0), b = block(1.5, 0.3, 1.1, -0.4, 0.25, 0);
    return shape({
      facade: [a.walls, b.walls],
      roof: [a.caps, b.caps, at(new BoxGeometry(0.3, 0.1, 0.25), 0.75, 0.15, 0.4), at(new BoxGeometry(0.22, 0.1, 0.3), 0.95, 0.15, -0.35), at(new BoxGeometry(0.4, 0.08, 0.2), -0.4, 0.44, 0.1)],
    }, null, PROP_FIT.slab, { base: { w: 2.6, d: 1.7, y: -0.45, surface: 'facade' } });
  },
  antenna: () => shape({
    concrete: [asCyl(cyl(0.11, 0.2, 4.4, 20, 0, -0.8, 0), 0.15), asCyl(cyl(0.45, 0.42, 0.06, 32, 0, 1.39, 0), 0.43), asCyl(cyl(0.3, 0.36, 0.12, 32, 0, 0.98, 0), 0.33)],
    facade: [asCyl(cyl(0.42, 0.36, 0.32, 32, 0, 1.2, 0, 1), 0.4)],
    steel: [asCyl(cyl(0.025, 0.05, 1.5, 8, 0, 2.15, 0), 0.04)],
  }, merge([light(0, 2.92, 0, 0.035), light(0.44, 1.43, 0, 0.025), light(-0.44, 1.43, 0, 0.025)]), PROP_FIT.antenna,
  { base: { w: 0.4, d: 0.4, y: -3, surface: 'concrete', round: true } }),
  // ---- astral_vortex: an asteroid field. Quartz clusters on rock, pitted asteroids, a black basalt monolith.
  crystal: () => {
    const prisms = [], spec = [[0, 0, 0, 0.26, 2.0, 0, 0], [0.32, -0.25, 0.1, 0.17, 1.3, 0.35, 0.2], [-0.28, -0.3, -0.12, 0.15, 1.1, -0.3, -0.25], [0.05, -0.35, -0.3, 0.12, 0.9, -0.1, -0.45]];
    for (const [x, y, z, r, h, rz, rx] of spec) {
      const g = merge([new CylinderGeometry(r, r, h, 6), at(new ConeGeometry(r, r * 1.6, 6), 0, h / 2 + r * 0.8, 0)]);
      g.rotateX(rx); g.rotateZ(rz); g.translate(x, y, z); prisms.push(g);
    }
    const rock = rocky(new IcosahedronGeometry(0.6, 3), 0.35, 2.2, 7, (v) => { v.y *= 0.55; v.y -= 0.95; });
    return shape({ crystal: prisms, rock: [done(rock)] }, null, PROP_FIT.crystal);
  },
  orb: () => shape({ rock: [done(rocky(new IcosahedronGeometry(1, 5), 0.32, 1.4, 11, (v) => { v.x *= 1.05; v.y *= 0.82; v.z *= 0.93; }))] }, null, PROP_FIT.orb),
  monolith: () => shape({ basalt: [done(rocky(new BoxGeometry(0.6, 3, 0.25, 6, 24, 3), 0.025, 3, 5))] }, null, PROP_FIT.monolith),
  // ---- solar_ruins: a red-rock desert. Fluted sandstone columns and a Roman arch on the canyon floor, mesas around them.
  column: () => shape({
    stone: [asCyl(flute(new CylinderGeometry(0.48, 0.55, 4.4, 48, 8).translate(0, -0.2, 0), 20, 0.06), 0.5),
      at(new BoxGeometry(1.3, 0.3, 1.3), 0, -2.55, 0), asCyl(cyl(0.64, 0.5, 0.22, 32, 0, 2.11, 0), 0.6), at(new BoxGeometry(1.36, 0.24, 1.36), 0, 2.34, 0)],
  }, null, PROP_FIT.column, { base: { w: 1.3, d: 1.3, y: -2.7, surface: 'stone' } }),
  arch: () => {
    const stones = [];                                   // nine voussoirs around a semicircle, the keystone a little proud
    for (let i = 0; i < 9; i++) {
      const a = Math.PI * (i + 0.5) / 9, key = i === 4 ? 1.12 : 1;
      stones.push(new BoxGeometry(0.6 * key, 0.6, 0.7 * key).rotateZ(a).translate(Math.cos(a) * 1.55, 0.9 + Math.sin(a) * 1.55, 0));
    }
    return shape({
      stone: [at(new BoxGeometry(0.62, 3.4, 0.7), -1.56, -1.0, 0), at(new BoxGeometry(0.62, 3.4, 0.7), 1.56, -1.0, 0),
        at(new BoxGeometry(0.8, 0.2, 0.8), -1.56, 0.8, 0), at(new BoxGeometry(0.8, 0.2, 0.8), 1.56, 0.8, 0), ...stones],
    }, null, PROP_FIT.arch, { base: { w: 3.74, d: 0.72, y: -2.7, surface: 'stone' } });
  },
  mesa: () => {
    // a butte: a cylinder pushed in and out along its strata, a flat cap rock, a talus apron at the foot
    const g = new CylinderGeometry(1.2, 1.5, 1.0, 48, 14);
    g.deleteAttribute('uv'); g.deleteAttribute('normal');
    const m = mergeVertices(g, 1e-4), p = m.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), r = Math.hypot(x, z); if (r < 1e-6) continue;
      const a = Math.atan2(z, x), ledge = Math.floor((y + 0.5) * 7) / 7;
      const k = 1 + 0.28 * (fbm3(Math.cos(a) * 1.6, ledge * 2.0, Math.sin(a) * 1.6, 41, 5) - 0.5) * 2 + 0.06 * (fbm3(Math.cos(a) * 6, y * 6, Math.sin(a) * 6, 43, 3) - 0.5);
      p.setX(i, x * k); p.setZ(i, z * k);
    }
    m.computeVertexNormals();
    const body = projectUV(plain(m), 'cyl', 1.3);
    return shape({ strata: [done(body)] }, null, PROP_FIT.mesa, { base: { w: 2.6, d: 2.6, y: -0.5, surface: 'strata', round: true } });
  },
  // ---- arctic_overdrive: a frozen sea. Icebergs float at sea level, ice spires stand on the pack, a banded steel mast.
  iceberg: () => shape({ ice: [done(rocky(new IcosahedronGeometry(1, 5), 0.42, 1.2, 23, (v) => { v.y *= 0.62; if (v.y > 0.22) v.y = 0.22 + (v.y - 0.22) * 0.35; }))] },
    null, PROP_FIT.iceberg, { sea: { sink: 0.18 } }),
  spire: () => shape({ ice: [done(rocky(new ConeGeometry(0.45, 5, 14, 16), 0.18, 2.4, 29))] }, null, PROP_FIT.spire,
    { base: { w: 0.9, d: 0.9, y: -2.5, surface: 'ice', round: true } }),
  mast: () => shape({
    steel: [asCyl(cyl(0.1, 0.2, 6, 10, 0, 0, 0, 12), 0.15), at(new BoxGeometry(1.6, 0.08, 0.3), 0, 2.2, 0), at(new BoxGeometry(1.0, 0.06, 0.25), 0, 0.6, 0),
      new CylinderGeometry(0.18, 0.18, 0.05, 16).rotateZ(Math.PI / 2).translate(0.2, 1.4, 0)],
  }, merge([light(-0.8, 2.27, 0, 0.07), light(0.8, 2.27, 0, 0.07), light(0, 3.06, 0, 0.07)]), PROP_FIT.mast,
  { base: { w: 0.4, d: 0.4, y: -3, surface: 'steel', round: true } }),
});

/** Largest distance from the origin to any vertex of the prop (body and accent), in metres at scale 1. */
export function propBound(shape) {
  let r2 = 0;
  for (const g of [shape.body, shape.accent]) {
    if (!g) continue;
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) r2 = Math.max(r2, p.getX(i) ** 2 + p.getY(i) ** 2 + p.getZ(i) ** 2);
  }
  return Math.sqrt(r2);
}

const triangles = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
const SHAFT = 60;                                     // shaft length in unit metres: deep enough to reach any ground
const RIM_LEVEL = 1.15;                               // brightness of a piece's lit trim at its brightest: a thin line just over the bloom threshold
const ROAD_GAP = 20;                                  // metres kept between a shaft and the road

/**
 * One material per surface: the surface's maps laid out in metres. The scenery shader multiplies every map's UV by the
 * instance's scale over the tile size, and the bloom guard keeps lit (non-emissive) light under the bloom threshold.
 */
export function surfaceMaterial(spec, vertexColors = false) {
  const maps = sceneryMaps(spec.kind, spec.style), lit = (spec.emissive || 0) > 0;
  const m = new MeshStandardMaterial({
    color: 0xffffff, map: maps.map, normalMap: maps.normalMap, roughnessMap: maps.orm, metalnessMap: maps.orm, roughness: 1, metalness: 1,
    emissive: lit ? 0xffffff : 0x000000, emissiveMap: lit ? maps.emissiveMap : null, emissiveIntensity: spec.emissive || 0,
    envMapIntensity: spec.env ?? 1, vertexColors,
  });
  if (spec.tint && !lit) { m.emissive.set(spec.tint); m.emissiveIntensity = spec.tintLevel ?? 0.1; }   // a faint inner light (quartz)
  if (vertexColors) m.normalScale.set(0.45, 0.45);   // a modelled piece has its own relief: the map only adds grain
  bloomGuard(m);
  const guard = m.onBeforeCompile, tile = SURFACE[spec.kind].tile;
  m.onBeforeCompile = (shader, renderer) => {
    guard(shader, renderer);
    shader.uniforms.uTile = { value: tile };
    shader.vertexShader = 'uniform float uTile;\n' + shader.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
      #ifdef USE_INSTANCING
        float sceneryUv = length( instanceMatrix[ 0 ].xyz ) / uTile;
      #else
        float sceneryUv = 1.0 / uTile;
      #endif
      #ifdef USE_MAP
        vMapUv *= sceneryUv;
      #endif
      #ifdef USE_NORMALMAP
        vNormalMapUv *= sceneryUv;
      #endif
      #ifdef USE_ROUGHNESSMAP
        vRoughnessMapUv *= sceneryUv;
      #endif
      #ifdef USE_METALNESSMAP
        vMetalnessMapUv *= sceneryUv;
      #endif
      #ifdef USE_EMISSIVEMAP
        vEmissiveMapUv *= sceneryUv;
      #endif`);
    hazePatch(shader);
    if (spec.glow || spec.windows) keepUnderBloom(shader);
    if (spec.glow) cityGlow(shader, spec.glow);
    if (spec.windows) officeLights(shader, spec.windows);
  };
  m.customProgramCacheKey = () => `sceneryHaze${spec.windows ? 'Offices' : ''}${spec.glow ? 'City' + spec.glow.street[2] : ''}`;
  return m;
}

/** The shaft under a prop with a base: its walls (and a round one for a round base), top at y = 0, SHAFT units deep. */
function shaftGeometry(base) {
  const g = base.round ? new CylinderGeometry(base.w / 2, base.w / 2, SHAFT, 20, 1, true) : pick(new BoxGeometry(base.w, SHAFT, base.d), [0, 1, 4, 5]);
  g.translate(0, base.y - SHAFT / 2, 0);
  const out = projectUV(plain(g), base.round ? 'cyl' : 'box', base.w / 2);
  for (const k of Object.keys(out.attributes)) if (!['position', 'normal', 'uv'].includes(k)) out.deleteAttribute(k);
  return out;
}

/**
 * @param {{track: Object, kit: Object, density: number, groundY?: number|null}} opts  the TrackDef, a theme's scenery kit
 *   (ThemeDef.scenery), the starting density (QualityProfile.density) and the height of the theme's ground (null: none);
 *   or groundAt(x, z), the theme's land (terrain.js), which ground props then stand on.
 */
export function createScenery({ track, kit, density, groundY = null, groundAt = null }) {
  const group = new Group();
  group.name = 'scenery';
  const list = planScenery(track, kit, 1, groundAt).sort((a, b) => a.rank - b.rank);
  const F = track.frames;
  let minY = Infinity;
  for (const f of F) minY = Math.min(minY, f.position.y);
  const mats = new Map(), owned = [], sets = [];      // sets: { ranks, meshes, tris } per cell of a prop
  const matOf = (key, vc = false) => {                // vc: the geometry carries baked colour (a modelled piece)
    const id = vc ? key + '|vc' : key;
    if (!mats.has(id)) {
      // a modelled piece carries its colour per vertex: the kit's modelSurfaces, else the kit's near-white defaults
      const spec = vc ? (kit.modelSurfaces?.[key] ?? MODEL_SURFACES[key] ?? kit.surfaces[key] ?? MODEL_SURFACES.concrete) : (kit.surfaces[key] ?? MODEL_SURFACES[key] ?? MODEL_SURFACES.concrete);
      const m = surfaceMaterial(spec, vc); mats.set(id, m); owned.push(m);
    }
    return mats.get(id);
  };
  const e = new Euler(), qn = new Quaternion(), pv = new Vector3(), sv = new Vector3(), m = new Matrix4(), zero = new Matrix4(), tint = new Color();

  /** May a shaft of footprint radius r run from y = top down to the ground at (x, z)? Not if any road passes through it. */
  const shaftClear = (x, z, top, r) => {
    for (const f of F) {
      if (f.position.y > top + ROAD_GAP || f.position.y < groundY) continue;
      if (Math.hypot(f.position.x - x, f.position.z - z) < r + 0.5 * f.width + ROAD_GAP) return false;
    }
    return true;
  };

  for (const prop of kit.props) {
    const mine = list.filter((p) => p.prop === prop.id);
    if (!mine.length) continue;
    const model = modelShape(prop.id);                 // a modelled piece (modelKit.js) wins over the built-in shape of that id
    if (!model && !PROP_SHAPES[prop.id]) continue;     // a piece whose file has not loaded: left out
    const shape = model || PROP_SHAPES[prop.id](), fitR = PROP_FIT[prop.id] ?? shape.bound;
    const bakedOf = (k) => {                            // a surface with textures inside the piece's own file
      const mat = bakedMaterial(shape.maps[k], kit.modelSurfaces?.[k] ?? MODEL_SURFACES[k] ?? {});
      owned.push(mat, ...new Set(Object.values(shape.maps[k]).filter(Boolean)));   // disposing a texture frees the GPU copy; it uploads again on the next world
      return mat;
    };
    const bodyMats = shape.surfaces.map((k) => (shape.maps?.[k] ? bakedOf(k) : matOf(k, !!shape.body.attributes.color)));
    const bodyMat = bodyMats.length === 1 ? bodyMats[0] : bodyMats;             // a one-surface body has no groups, and a material array draws nothing without them
    let accentMat = null, rimMat = null, shaft = null;
    if (shape.accent) { accentMat = new MeshBasicMaterial({ color: glowColor(prop.glow ?? 0xff3030, GLOW.sceneryLight) }); accentMat.userData.glow = true; owned.push(accentMat); }
    if (shape.rim) { rimMat = glowMaterial(prop.rimLevel ?? RIM_LEVEL); owned.push(rimMat); }                                      // lit trim, light strands
    if (shape.base && groundY !== null) shaft = shaftGeometry(shape.base);
    const geos = [shape.body, shape.accent, shape.rim, shaft].filter(Boolean), tris = geos.reduce((s, g) => s + triangles(g), 0);
    owned.push(...geos);
    // cells of neighbours (cells.js): the ones outside the picture are not drawn. Each keeps the order of the ranks.
    for (const cell of cellsOf(mine.map((p) => [p.x, p.y, p.z]), cellSize(mine.length, tris, bodyMats.length + geos.length - 1))) {
      const meshes = [], mk = (g, mat) => { const im = new InstancedMesh(g, mat, cell.length); group.add(im); meshes.push(im); return im; };
      const b = mk(shape.body, bodyMat), a = accentMat && mk(shape.accent, accentMat), rim = rimMat && mk(shape.rim, rimMat), sh = shaft && mk(shaft, matOf(shape.base.surface));
      if (rim) rim.renderOrder = RENDER_ORDER.effect;
      cell.forEach((k, i) => {
        const p = mine[k];
        let y = p.y;
        if (shape.sea && groundY !== null) {                 // floats at sea level, if it stays clear of the lowest road
          const sy = groundY + shape.sea.sink * p.scale;
          if (sy + fitR * p.scale < minY - 40) y = sy;
        }
        m.compose(pv.set(p.x, y, p.z), qn.setFromEuler(e.set(p.tiltX, p.yaw, p.tiltZ, 'YXZ')), sv.setScalar(p.scale));
        b.setMatrixAt(i, m); if (a) a.setMatrixAt(i, m); if (rim) rim.setMatrixAt(i, m);
        const r = mulberry32(hash32(Math.round(p.x * 10), Math.round(p.z * 10), kit.seed >>> 0))();
        tint.setRGB(1, 1, 1).multiplyScalar(0.82 + 0.3 * r).lerp(tint.clone().setRGB(1, 0.94, 0.86), Math.max(0, r - 0.6));   // weathering
        b.setColorAt(i, tint);
        if (sh) {
          const top = y + shape.base.y * p.scale, rr = 0.5 * Math.hypot(shape.base.w, shape.base.d) * p.scale;
          const ok = !p.tiltX && !p.tiltZ && top > groundY && shaftClear(p.x, p.z, top, rr);
          sh.setMatrixAt(i, ok ? m : zero.makeScale(0, 0, 0).setPosition(pv)); sh.setColorAt(i, tint);
        }
      });
      for (const im of meshes) bounded(im);
      sets.push({ ranks: cell.map((k) => mine[k].rank), meshes, tris });
    }
  }
  const stats = { planned: list.length, shown: 0, tris: 0 };

  /** Shows the props whose rank is below d (instances are sorted by rank, so this only sets counts). */
  function setDensity(d) {
    stats.shown = 0; stats.tris = 0;
    for (const s of sets) {
      let n = 0; while (n < s.ranks.length && s.ranks[n] < d) n++;
      for (const im of s.meshes) im.count = n;
      stats.shown += n; stats.tris += n * s.tris;
    }
  }
  setDensity(density);

  return {
    group,
    stats,
    setDensity,
    dispose() {
      group.removeFromParent();
      for (const s of sets) for (const im of s.meshes) im.dispose();
      for (const o of owned) o.dispose();
      sets.length = 0; owned.length = 0; mats.clear();
    },
  };
}
