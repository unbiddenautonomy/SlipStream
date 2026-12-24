// src/render/groundCover.js — what lies on the land beside the road: plants and loose rock by the thousand (environment rebuild).
//
// planCover(plan, spec, density?) -> [{ id, x, y, z, scale, yaw, lean: [x, z], rank }]   pure, deterministic
// coverModels(spec) -> ids                                                             the kit pieces a cover asks for
// createCover({ plan, spec, density }) -> { group, stats, setDensity(d), dispose() }
//
// spec = ThemeDef.cover = { seed, groups: [{ ids, fill, full, reach, patch, sMin, sMax, slope, lean?, thin? }] }:
//   ids     kit pieces (modelKit.js), drawn in turn by a hash
//   fill    the chance that a COVER.cell square holds one of the group, right beside the road in the middle of a patch
//   full    metres from the road's edge within which the group is at full strength; it thins out to nothing at `reach`
//   patch   metres: the size of the patches the group grows in (bare ground between them)
//   slope   the steepest ground it stands on (rise over run)
//   lean    how far it tips to follow the ground (0 a plant: upright; 1 a slab: flat on the slope)
//   thin    too slight or too flat to cast a shadow worth drawing (grass, rubble)
//   afloat  it floats on the theme's sea (ThemeDef.terrain.sea) where the water is at least COVER.draft deep: broken sea ice
//   along   it lies along the road instead of facing any way (ploughed snow)
//   adrift  [below, above]: it stands on nothing; it drifts between those heights about the road's own level, tumbled
//           any way up (rocks beside a road in open space)
//   clear   metres it keeps from the road's edge, when that is more than the verge (drifting rocks stay out of a jet's corridor)
//   range   the share of the usual drawing distance (COVER.far) it is drawn to: less than 1 for a piece of many triangles
// A piece with textures inside its own file (an asteroid) is drawn with them here too, so a small one adrift beside the
// road is the same rock as the large ones far off.
// The plan reads the land only (terrain.js): its height, and its distance to the road, which already knows every
// stretch of the lap. Nothing stands on the road, on its level verge or under a bridge; in a jet race the verge is the
// flight corridor's width, so nothing stands in the corridor either.
// Instances are grouped in squares, one InstancedMesh per square and piece, so the camera's frustum and the shadow
// map's each cull what they cannot see. Each square is also dropped beyond the distance at which its piece is a few
// pixels across (coverRange): a tuft of grass is drawn for 300 m, a tree for over a kilometre. The squares are
// three.js LOD objects, which the renderer updates from the camera by itself. Presentation only.
import { Color, Euler, Group, InstancedMesh, LOD, Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import { MODEL_INFO, MODEL_SURFACES, modelShape } from './modelKit.js';
import { bakedMaterial } from './modelMaterials.js';
import { surfaceMaterial } from './scenery.js';

export const COVER = Object.freeze({
  cell: 3,              // metres: one candidate per square of this size
  far: 520,             // metres a piece stays drawn per metre of its radius (about 2.5 pixels across on a 720-line screen)
  chunk: 0.75, chunkMin: 160, chunkMax: 640,   // the squares instances are grouped in: this share of their piece's range, within these metres
  farLow: 0.6,          // the share of a piece's range kept at density 0 (the range grows to all of it at density 1)
  clear: 1.2,           // metres kept beyond the level verge
  probe: 1.5,           // metres: the span the ground's slope is measured over
  shore: 0.8,           // metres above a theme's sea below which nothing grows or lies
  draft: 0.4,           // metres of water a floating piece needs under it
});

function hash2(ix, iz, seed) { let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1) ^ seed; h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise(x, z, seed) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz, ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed), c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}
const sstep = (a, b, x) => { const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a); return t * t * (3 - 2 * t); };

/** The kit pieces a cover spec asks for (main.js loads them with the scenery's). */
export function coverModels(spec) { return spec ? [...new Set(spec.groups.flatMap((g) => g.ids))] : []; }

/** Metres from the camera within which a group's piece is drawn: COVER.far times its radius at the group's mean scale, times the group's `range`. */
export function coverRange(id, g) { return COVER.far * (g.range ?? 1) * MODEL_INFO[id].bound * (g.sMin + (g.sMax - g.sMin) / 3); }

/**
 * Where everything stands. `rank` in [0, 1) says at which density an instance appears: the plan at density d is the
 * plan at 1 filtered by rank < d.
 * @param {Object} plan  terrain.js terrainOf(...): heightAt, roadDist, bounds, verge.
 * @param {Object} spec  ThemeDef.cover.
 */
export function planCover(plan, spec, density = 1) {
  const C = COVER, out = [], G = spec.groups, seed = (plan.seed ^ Math.imul(spec.seed | 0, 0x9e3779b1)) | 0;
  const reach = Math.max(...G.map((g) => g.reach)), inner = plan.verge + C.clear, b = plan.bounds, sea = plan.sea ?? null;
  const i0 = Math.floor((b.x0 - reach) / C.cell), i1 = Math.ceil((b.x1 + reach) / C.cell), j0 = Math.floor((b.z0 - reach) / C.cell), j1 = Math.ceil((b.z1 + reach) / C.cell);
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
    const x = (i + hash2(i, j, seed + 1)) * C.cell, z = (j + hash2(i, j, seed + 2)) * C.cell, d = plan.roadDist(x, z);
    if (d < inner || d > reach) continue;
    // one draw decides which group, if any, has this square; what is left of it within the group's share is the rank
    let r = hash2(i, j, seed + 3), g = null, gi = 0;
    for (; gi < G.length; gi++) {
      const q = G[gi];
      if (d > q.reach || d < (q.clear ?? 0)) continue;
      const patch = 0.12 + 0.88 * sstep(0.4, 0.62, 0.6 * vnoise(x / q.patch, z / q.patch, seed + 11 * gi + 5) + 0.4 * vnoise(x / (0.31 * q.patch), z / (0.31 * q.patch), seed + 11 * gi + 6));
      const p = q.fill * patch * (1 - sstep(q.full, q.reach, d));
      if (r < p) { g = q; r /= p; break; }
      r -= p;
    }
    if (!g || r >= density) continue;
    const h = plan.heightAt(x, z);
    let y = h, sx = 0, sz = 0;
    const k2 = hash2(i, j, seed + 9), k3 = hash2(i, j, seed + 10);
    if (g.adrift) y = plan.datumAt(x, z) + g.adrift[0] + (g.adrift[1] - g.adrift[0]) * k2;
    else if (g.afloat) { if (sea === null || h > sea - C.draft) continue; y = sea; }
    else {
      sx = (plan.heightAt(x + C.probe, z) - h) / C.probe; sz = (plan.heightAt(x, z + C.probe) - h) / C.probe;
      if (Math.hypot(sx, sz) > g.slope || (sea !== null && h < sea + C.shore)) continue;
    }
    const k = hash2(i, j, seed + 4), lean = g.lean ?? 0, turn = hash2(i, j, seed + 8);
    // along the road: square to the way its distance grows, either way round, a few degrees off
    const yaw = g.along ? Math.atan2(plan.roadDist(x - C.probe, z) - plan.roadDist(x + C.probe, z), plan.roadDist(x, z - C.probe) - plan.roadDist(x, z + C.probe)) + (turn < 0.5 ? Math.PI : 0) + 0.5 * (turn - 0.5) : 2 * Math.PI * turn;
    out.push({
      id: g.ids[Math.floor(hash2(i, j, seed + 7) * g.ids.length)], x, y, z, scale: g.sMin + (g.sMax - g.sMin) * k * k, yaw,
      lean: g.adrift ? [2 * Math.PI * k3, 2 * Math.PI * hash2(i, j, seed + 12)] : [-Math.atan(sz) * lean, Math.atan(sx) * lean], rank: r, thin: !!g.thin, group: gi,   // about x and about z: up tips toward the ground's normal
    });
  }
  return out;
}

/**
 * @param {{plan: Object, spec: Object, density: number}} opts  the land (terrainOf), ThemeDef.cover and the quality's density.
 */
export function createCover({ plan, spec, density = 1 }) {
  const group = new Group(); group.name = 'groundCover';
  const list = planCover(plan, spec, 1), C = COVER, mats = new Map(), owned = [], sets = [];
  const matOf = (k) => { if (!mats.has(k)) { const m = surfaceMaterial(spec.surfaces?.[k] ?? MODEL_SURFACES[k] ?? MODEL_SURFACES.rock, true); mats.set(k, m); owned.push(m); } return mats.get(k); };
  // a piece with textures inside its own file: one material per piece, as scenery.js draws it at full size
  const bakedOf = (id, k, maps) => {
    const key = id + '|' + k;
    if (!mats.has(key)) { const m = bakedMaterial(maps, spec.surfaces?.[k] ?? MODEL_SURFACES[k] ?? {}); mats.set(key, m); owned.push(m, ...new Set(Object.values(maps).filter(Boolean))); }
    return mats.get(key);
  };
  const by = new Map();                               // square|group|piece -> its instances
  for (const p of list) {
    if (!MODEL_INFO[p.id] || !modelShape(p.id)) continue;                      // a piece whose file has not loaded: left out
    const far = coverRange(p.id, spec.groups[p.group]), chunk = Math.min(C.chunkMax, Math.max(C.chunkMin, C.chunk * far));
    const key = Math.floor(p.x / chunk) + '|' + Math.floor(p.z / chunk) + '|' + p.group + '|' + p.id;
    if (!by.has(key)) by.set(key, { far, items: [] });
    by.get(key).items.push(p);
  }
  const m = new Matrix4(), q = new Quaternion(), e = new Euler(), pv = new Vector3(), sv = new Vector3(), tint = new Color(), mid = new Vector3();
  for (const { far, items: mine } of by.values()) {
    mine.sort((a, b) => a.rank - b.rank);
    const shape = modelShape(mine[0].id), ml = shape.surfaces.map((k) => (shape.maps?.[k] ? bakedOf(mine[0].id, k, shape.maps[k]) : matOf(k)));
    const im = new InstancedMesh(shape.body, ml.length === 1 ? ml[0] : ml, mine.length);
    mid.set(0, 0, 0); for (const p of mine) { mid.x += p.x; mid.y += p.y; mid.z += p.z; } mid.divideScalar(mine.length);
    let radius = 0;
    mine.forEach((p, i) => {
      radius = Math.max(radius, Math.hypot(p.x - mid.x, p.y - mid.y, p.z - mid.z));
      m.compose(pv.set(p.x - mid.x, p.y - mid.y, p.z - mid.z), q.setFromEuler(e.set(p.lean[0], p.yaw, p.lean[1], 'XZY')), sv.setScalar(p.scale));
      im.setMatrixAt(i, m);
      const r = hash2(Math.round(p.x * 8), Math.round(p.z * 8), 77);
      im.setColorAt(i, tint.setRGB(0.84 + 0.26 * r, 0.84 + 0.24 * r, 0.82 + 0.22 * r));     // sun-bleached or fresh, piece by piece
    });
    im.computeBoundingSphere(); im.computeBoundingBox();
    im.name = mine[0].id; if (mine[0].thin) im.userData.thin = true;
    // the square stands at the middle of its instances and is drawn while the camera is within the piece's range of any of them
    const square = new LOD(); square.name = 'cover:' + mine[0].id; square.position.copy(mid);
    square.addLevel(im, 0); square.addLevel(new Object3D(), far + radius);
    square.updateMatrixWorld(true);
    group.add(square);
    sets.push({ im, square, far, radius, ranks: mine.map((p) => p.rank), tris: shape.body.index.count / 3 });
  }
  const stats = { planned: list.length, shown: 0, tris: 0, meshes: sets.length };
  /** Shows the instances whose rank is below d (each mesh is sorted by rank, so this only sets counts) and draws them less far at a low density. */
  function setDensity(d) {
    stats.shown = 0; stats.tris = 0;
    const k = C.farLow + (1 - C.farLow) * Math.min(1, Math.max(0, d));
    for (const s of sets) {
      let n = 0; while (n < s.ranks.length && s.ranks[n] < d) n++;
      s.im.count = n; s.square.visible = n > 0; s.square.levels[1].distance = s.far * k + s.radius;
      stats.shown += n; stats.tris += n * s.tris;
    }
  }
  setDensity(density);
  return {
    group, stats, setDensity,
    dispose() {
      group.removeFromParent();
      for (const s of sets) s.im.dispose();           // the kit's geometries are shared: not disposed here
      for (const o of owned) o.dispose();
      sets.length = 0; owned.length = 0; mats.clear();
    },
  };
}
