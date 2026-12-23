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
//   thin    too slight to cast a shadow (grass)
// The plan reads the land only (terrain.js): its height, and its distance to the road, which already knows every
// stretch of the lap. Nothing stands on the road, on its level verge or under a bridge; in a jet race the verge is the
// flight corridor's width, so nothing stands in the corridor either.
// Instances are grouped in COVER.chunk squares, one InstancedMesh per square and piece, so the camera's frustum and the
// shadow map's each cull what they cannot see. Presentation only.
import { Color, Euler, Group, InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import { MODEL_INFO, MODEL_SURFACES, modelShape } from './modelKit.js';
import { surfaceMaterial } from './scenery.js';

export const COVER = Object.freeze({
  cell: 3,              // metres: one candidate per square of this size
  chunk: 640,           // metres: the squares instances are grouped in for culling
  clear: 1.2,           // metres kept beyond the level verge
  probe: 1.5,           // metres: the span the ground's slope is measured over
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

/**
 * Where everything stands. `rank` in [0, 1) says at which density an instance appears: the plan at density d is the
 * plan at 1 filtered by rank < d.
 * @param {Object} plan  terrain.js terrainOf(...): heightAt, roadDist, bounds, verge.
 * @param {Object} spec  ThemeDef.cover.
 */
export function planCover(plan, spec, density = 1) {
  const C = COVER, out = [], G = spec.groups, seed = (plan.seed ^ Math.imul(spec.seed | 0, 0x9e3779b1)) | 0;
  const reach = Math.max(...G.map((g) => g.reach)), inner = plan.verge + C.clear, b = plan.bounds;
  const i0 = Math.floor((b.x0 - reach) / C.cell), i1 = Math.ceil((b.x1 + reach) / C.cell), j0 = Math.floor((b.z0 - reach) / C.cell), j1 = Math.ceil((b.z1 + reach) / C.cell);
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
    const x = (i + hash2(i, j, seed + 1)) * C.cell, z = (j + hash2(i, j, seed + 2)) * C.cell, d = plan.roadDist(x, z);
    if (d < inner || d > reach) continue;
    // one draw decides which group, if any, has this square; what is left of it within the group's share is the rank
    let r = hash2(i, j, seed + 3), g = null, gi = 0;
    for (; gi < G.length; gi++) {
      const q = G[gi];
      if (d > q.reach) continue;
      const patch = 0.12 + 0.88 * sstep(0.4, 0.62, 0.6 * vnoise(x / q.patch, z / q.patch, seed + 11 * gi + 5) + 0.4 * vnoise(x / (0.31 * q.patch), z / (0.31 * q.patch), seed + 11 * gi + 6));
      const p = q.fill * patch * (1 - sstep(q.full, q.reach, d));
      if (r < p) { g = q; r /= p; break; }
      r -= p;
    }
    if (!g || r >= density) continue;
    const h = plan.heightAt(x, z), sx = (plan.heightAt(x + C.probe, z) - h) / C.probe, sz = (plan.heightAt(x, z + C.probe) - h) / C.probe;
    if (Math.hypot(sx, sz) > g.slope) continue;
    const k = hash2(i, j, seed + 4), lean = g.lean ?? 0;
    out.push({
      id: g.ids[Math.floor(hash2(i, j, seed + 7) * g.ids.length)], x, y: h, z, scale: g.sMin + (g.sMax - g.sMin) * k * k, yaw: 2 * Math.PI * hash2(i, j, seed + 8),
      lean: [-Math.atan(sz) * lean, Math.atan(sx) * lean], rank: r, thin: !!g.thin,       // about x and about z: up tips toward the ground's normal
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
  const by = new Map();                               // chunk|piece -> its instances
  for (const p of list) {
    if (!MODEL_INFO[p.id] || !modelShape(p.id)) continue;                      // a piece whose file has not loaded: left out
    const key = Math.floor(p.x / C.chunk) + '|' + Math.floor(p.z / C.chunk) + '|' + p.id;
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(p);
  }
  const m = new Matrix4(), q = new Quaternion(), e = new Euler(), pv = new Vector3(), sv = new Vector3(), tint = new Color();
  for (const mine of by.values()) {
    mine.sort((a, b) => a.rank - b.rank);
    const shape = modelShape(mine[0].id), ml = shape.surfaces.map(matOf);
    const im = new InstancedMesh(shape.body, ml.length === 1 ? ml[0] : ml, mine.length);
    mine.forEach((p, i) => {
      m.compose(pv.set(p.x, p.y, p.z), q.setFromEuler(e.set(p.lean[0], p.yaw, p.lean[1], 'XZY')), sv.setScalar(p.scale));
      im.setMatrixAt(i, m);
      const r = hash2(Math.round(p.x * 8), Math.round(p.z * 8), 77);
      im.setColorAt(i, tint.setRGB(0.84 + 0.26 * r, 0.84 + 0.24 * r, 0.82 + 0.22 * r));     // sun-bleached or fresh, piece by piece
    });
    im.computeBoundingSphere(); im.computeBoundingBox();
    im.name = mine[0].id; if (mine[0].thin) im.userData.thin = true;
    group.add(im);
    sets.push({ im, ranks: mine.map((p) => p.rank), tris: shape.body.index.count / 3 });
  }
  const stats = { planned: list.length, shown: 0, tris: 0, meshes: sets.length };
  /** Shows the instances whose rank is below d (each mesh is sorted by rank, so this only sets counts). */
  function setDensity(d) {
    stats.shown = 0; stats.tris = 0;
    for (const s of sets) {
      let n = 0; while (n < s.ranks.length && s.ranks[n] < d) n++;
      s.im.count = n; s.im.visible = n > 0;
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
