// src/render/scenery.js — macro scenery around the track (Stage 2, 6.9).
//
// planScenery(track, kit, density) -> [{ prop, x, y, z, scale, yaw, tiltX, tiltZ, rank }]   pure; port of planScenery in
//   reference/worldPlan.mjs
// PROP_SHAPES[id]() -> { body, accent }   the twelve props as unit geometries (port of reference/sceneryProps.mjs)
// propBound(shape) -> metres              the largest distance from the origin to a vertex
// createScenery({ track, kit, density }) -> { group, stats, setDensity(d), dispose() }
//
// Six draws per grid cell whatever happens, so a lower density only removes props and the ones that remain do not move:
// the plan at density d is exactly the plan at density 1 filtered by rank < d. createScenery therefore plans once at
// density 1, sorts each prop's instances by rank, and setDensity only sets InstancedMesh.count.
import {
  BoxGeometry, ConeGeometry, CylinderGeometry, Euler, Group, IcosahedronGeometry, InstancedMesh, Matrix4, MeshBasicMaterial,
  MeshStandardMaterial, OctahedronGeometry, Quaternion, SphereGeometry, TorusGeometry, Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FRAME_COUNT } from '../contracts.js';
import { mulberry32, hash32 } from '../engine/prng.js';
import { GLOW, glowColor, bloomGuard } from './glow.js';

const N = FRAME_COUNT;
export const SCATTER = Object.freeze({ cell: 180, margin: 900, reach: 1100, clearance: 45, frameStride: 4 });

/**
 * Scenery placement. kit = { seed, fill, props: [{ id, weight, radius, sMin, sMax, yMin, yMax, tilt? }] }.
 * `rank` in [0, 1) says at which density a prop appears.
 */
export function planScenery(track, kit, density) {
  const F = track.frames, S = SCATTER, rng = mulberry32(hash32(track.geometryHash >>> 0, kit.seed >>> 0, 0x5343454e));
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (const f of F) { x0 = Math.min(x0, f.position.x); x1 = Math.max(x1, f.position.x); z0 = Math.min(z0, f.position.z); z1 = Math.max(z1, f.position.z); }
  x0 -= S.margin; x1 += S.margin; z0 -= S.margin; z1 += S.margin;
  const nx = Math.ceil((x1 - x0) / S.cell), nz = Math.ceil((z1 - z0) / S.cell), out = [];
  const wSum = kit.props.reduce((a, p) => a + p.weight, 0);
  for (let cz = 0; cz < nz; cz++) for (let cx = 0; cx < nx; cx++) {
    const r1 = rng(), r2 = rng(), r3 = rng(), r4 = rng(), r5 = rng(), r6 = rng();
    const rank = r1 / kit.fill;
    if (rank >= density) continue;
    const px = x0 + (cx + r2) * S.cell, pz = z0 + (cz + r3) * S.cell;
    let best = 1e18, bj = 0;
    for (let j = 0; j < N; j += S.frameStride) { const dx = F[j].position.x - px, dz = F[j].position.z - pz, d2 = dx * dx + dz * dz; if (d2 < best) { best = d2; bj = j; } }
    if (best > S.reach * S.reach) continue;
    let w = r4 * wSum, prop = kit.props[kit.props.length - 1];
    for (const p of kit.props) { w -= p.weight; if (w <= 0) { prop = p; break; } }
    const scale = prop.sMin + (prop.sMax - prop.sMin) * r5 * r5, py = F[bj].position.y + prop.yMin + (prop.yMax - prop.yMin) * r6, R = prop.radius * scale;
    let ok = true;
    for (let j = 0; j < N && ok; j += S.frameStride) {
      const f = F[j], dx = f.position.x - px, dy = f.position.y - py, dz = f.position.z - pz, lim = R + 0.5 * f.width + S.clearance;
      if (dx * dx + dy * dy + dz * dz < lim * lim) ok = false;
    }
    if (!ok) continue;
    out.push({ prop: prop.id, x: px, y: py, z: pz, scale, yaw: 2 * Math.PI * ((r5 * 7.13) % 1), tiltX: (r2 - 0.5) * (prop.tilt || 0), tiltZ: (r3 - 0.5) * (prop.tilt || 0), rank });
  }
  return out;
}

const at = (g, x, y, z) => g.translate(x, y, z);
const flat = (g) => g.rotateX(Math.PI / 2);                    // a torus that lies in the x-z plane
const merge = (list) => (list.length === 1 ? list[0] : mergeGeometries(list.map((g) => (g.index ? g.toNonIndexed() : g))));

/** Every shape is { body, accent }: Y up, origin in the middle, metres before the instance scale. accent may be null. */
export const PROP_SHAPES = Object.freeze({
  // ---- cyber_grid: a dark city under the road, drawn by its edge lights
  tower: () => ({
    body: new BoxGeometry(1, 4, 1),
    accent: merge([-1, 1].flatMap((sx) => [-1, 1].map((sz) => at(new BoxGeometry(0.05, 4, 0.05), sx * 0.5, 0, sz * 0.5)))),
  }),
  slab: () => ({ body: new BoxGeometry(3, 0.6, 2), accent: at(new BoxGeometry(3.02, 0.06, 2.02), 0, 0.2, 0) }),
  antenna: () => ({ body: new ConeGeometry(0.25, 6, 6), accent: at(new SphereGeometry(0.12, 6, 4), 0, 3.0, 0) }),
  // ---- astral_vortex: bodies that float above and below the road
  crystal: () => ({ body: new OctahedronGeometry(1, 0).scale(0.5, 1.6, 0.5), accent: flat(new TorusGeometry(0.62, 0.02, 4, 16)) }),
  orb: () => ({ body: new IcosahedronGeometry(1, 1), accent: flat(new TorusGeometry(1.35, 0.02, 4, 16)) }),
  monolith: () => ({ body: new BoxGeometry(0.6, 3, 0.25), accent: at(new BoxGeometry(0.04, 2.4, 0.02), 0, 0, 0.135) }),
  // ---- solar_ruins: stone that rises from far below
  column: () => ({
    body: merge([new CylinderGeometry(0.5, 0.6, 5, 10), at(new BoxGeometry(1.4, 0.3, 1.4), 0, 2.65, 0)]),
    accent: at(flat(new TorusGeometry(0.58, 0.03, 4, 12)), 0, 1.2, 0),
  }),
  arch: () => ({
    body: merge([at(new BoxGeometry(0.5, 4, 0.5), -1.5, 0, 0), at(new BoxGeometry(0.5, 4, 0.5), 1.5, 0, 0), at(new BoxGeometry(3.5, 0.5, 0.6), 0, 2.25, 0)]),
    accent: at(new BoxGeometry(0.3, 0.3, 0.64), 0, 2.25, 0),
  }),
  obelisk: () => ({ body: new CylinderGeometry(0.15, 0.5, 6, 4), accent: at(new ConeGeometry(0.15, 0.4, 4), 0, 3.2, 0) }),
  // ---- arctic_overdrive: ice below, masts with red lights
  iceberg: () => ({ body: new IcosahedronGeometry(1, 0).scale(1, 0.7, 1), accent: null }),
  spire: () => ({ body: new ConeGeometry(0.4, 5, 5), accent: at(new SphereGeometry(0.08, 6, 4), 0, 2.5, 0) }),
  mast: () => ({
    body: merge([new CylinderGeometry(0.2, 0.2, 6, 6), at(new BoxGeometry(1.6, 0.12, 0.12), 0, 2.2, 0)]),
    accent: merge([at(new SphereGeometry(0.1, 6, 4), -0.8, 2.2, 0), at(new SphereGeometry(0.1, 6, 4), 0.8, 2.2, 0), at(new SphereGeometry(0.1, 6, 4), 0, 3.05, 0)]),
  }),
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

/**
 * @param {{track: Object, kit: Object, density: number}} opts  the TrackDef, a theme's scenery kit (ThemeDef.scenery) and
 *   the starting density (QualityProfile.density).
 */
export function createScenery({ track, kit, density }) {
  const group = new Group();
  group.name = 'scenery';
  const list = planScenery(track, kit, 1).sort((a, b) => a.rank - b.rank);
  const body = bloomGuard(new MeshStandardMaterial({ color: kit.body.color, metalness: kit.body.metalness, roughness: kit.body.roughness }));
  const owned = [body], sets = [];                    // sets: { ranks, meshes, tris } per prop
  const e = new Euler(), qn = new Quaternion(), pv = new Vector3(), sv = new Vector3(), m = new Matrix4();
  for (const prop of kit.props) {
    const mine = list.filter((p) => p.prop === prop.id);
    if (!mine.length) continue;
    const shape = PROP_SHAPES[prop.id](), meshes = [];
    const mk = (g, mat) => { const im = new InstancedMesh(g, mat, mine.length); im.frustumCulled = false; group.add(im); meshes.push(im); owned.push(g); return im; };
    const b = mk(shape.body, body);
    let a = null;
    if (shape.accent) {
      const mat = new MeshBasicMaterial({ color: glowColor(prop.glow, GLOW.sceneryLight) });
      mat.userData.glow = true; owned.push(mat);
      a = mk(shape.accent, mat);
    }
    mine.forEach((p, i) => {
      m.compose(pv.set(p.x, p.y, p.z), qn.setFromEuler(e.set(p.tiltX, p.yaw, p.tiltZ, 'YXZ')), sv.setScalar(p.scale));
      b.setMatrixAt(i, m); if (a) a.setMatrixAt(i, m);
    });
    sets.push({ ranks: mine.map((p) => p.rank), meshes, tris: meshes.reduce((s, im) => s + triangles(im.geometry), 0) });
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
      sets.length = 0; owned.length = 0;
    },
  };
}
