// src/render/roadFurniture.js — the road's furniture from the modelled kit: guardrails along the edges, and piers from
// the deck down to the ground (realism pass).
//
// FURNITURE                                     spacing and limits
// furnitureSet(def) -> { rail, cap, shaft, foot, lamp } the kit pieces a theme uses under its road skin (lamp: street
//                                                lamps on Asphalt roads in the night themes, else null)
// FURNITURE_MODELS                               every kit piece furnitureSet can name, for modelsUsedBy (either skin can
//                                                be chosen at any time, so all of them are fetched)
// planRails(rings, step) -> [{ p, x, y, z, len }]     pure: one 4 m rail segment per entry, on both outer edges of open,
//                                                railed, solid road (no halfpipe, tunnel, gap or railless stretch)
// planPiers(track, rings, groundY, step) -> [{ p, across, height, ground, width }]   pure: a pier every `step` metres of
//                                                open, level-enough road, unless another stretch of road passes through
//                                                its column
// createRoadFurniture({ track, rings, def, groundY }) -> { group, stats, dispose() }
//
// Presentation only: nothing here is read by physics. The instances of a kit piece are split into cells of neighbours, one
// InstancedMesh each, so that only the stretches of road in the picture are drawn (cells.js); a piece that has not loaded
// (modelKit.js) is left out, so the road still draws without the files.
import { Group, InstancedMesh, Matrix4, MeshBasicMaterial, Vector3 } from 'three';
import { FRAME_COUNT } from '../contracts.js';
import { RING_SLOTS, slotIndex } from './roadProfile.js';
import { modelShape, MODEL_SURFACES } from './modelKit.js';
import { surfaceMaterial } from './scenery.js';
import { GLOW, glowColor } from './glow.js';
import { cellsOf, cellSize, bounded } from './cells.js';

export const FURNITURE = Object.freeze({
  railStep: 4,          // metres: the kit's rail pieces are 4 m long
  lampEvery: 12,        // rail segments between street lamps (48 m)
  lampOut: 0.45,        // metres outside the rail line: the post clears the rail
  lampColor: 0xffe2b8, lampLevel: 0.95,   // a warm white lamp head
  pierStep: 64,         // metres of road between piers
  minUp: 0.8,           // a pier only under road whose normal is this close to vertical
  minHeight: 10,        // metres from the deck's keel to the ground
  minHeightLand: 5.5,   // the same on land (terrain.js): room for the cap and the footing
  pierClear: 12,        // metres kept between a pier column and any other stretch of road
  farArc: 60,           // metres of road either side of a pier that are its own deck, not "another stretch"
});

/** The kit pieces of a theme under its road skin: guardrail, pier cap, shaft and footing. */
export function furnitureSet(def) {
  if (def.roadSkin === 'neon') return { rail: 'rail_neon', cap: 'pylon_cap', shaft: 'pylon_shaft', foot: 'pier_footing', lamp: null };
  return {
    rail: def.id === 'cyber_grid' || def.id === 'astral_vortex' ? 'rail_parapet' : 'rail_wbeam', cap: 'pier_cap', shaft: 'pier_shaft', foot: 'pier_footing',
    lamp: LAMP_THEMES.has(def.id) ? 'lamp_post' : null,
  };
}

/** Every piece furnitureSet names under either skin, so the loader fetches them before the first road is furnished. */
export const FURNITURE_MODELS = Object.freeze(['rail_wbeam', 'rail_parapet', 'rail_neon', 'pier_cap', 'pier_shaft', 'pylon_cap', 'pylon_shaft', 'pier_footing', 'lamp_post']);
/** Themes whose Asphalt roads are lit by street lamps (the night ones). */
const LAMP_THEMES = new Set(['cyber_grid', 'arctic_overdrive', 'astral_vortex']);

const OPEN = 0;
const v3 = (a, i) => [a[i], a[i + 1], a[i + 2]];

/**
 * Rail segments on both outer edges. A run is a maximal sequence of ring intervals that are open, railed and solid; each
 * run's lip-top polyline is resampled every `step` metres and every pair of samples is one segment:
 * p = its midpoint, x = outward across the road, y = the road normal, z = along the segment, len = its length.
 */
export function planRails(rings, step = FURNITURE.railStep) {
  const out = [], n = rings.count;
  const ok = (r) => rings.type[r] === OPEN && rings.type[r + 1] === OPEN && rings.solid[r] && rings.rail[r] > 0.95 && rings.rail[r + 1] > 0.95 && !rings.apart[r];
  for (const side of [-1, 1]) {
    let run = [];
    const flush = () => { if (run.length > 1) resample(run, side, step, out); run = []; };
    for (let r = 0; r < n - 1; r++) {
      if (!ok(r)) { flush(); continue; }
      if (!run.length) run.push(r);
      run.push(r + 1);
    }
    flush();
  }
  return out;

  function resample(run, side, stepLen, list) {
    const pt = (r) => v3(rings.pos, (r * RING_SLOTS + slotIndex(side, 8)) * 3);
    let prev = pt(run[0]), acc = 0, last = prev, lastR = run[0];
    for (let k = 1; k < run.length; k++) {
      const cur = pt(run[k]), d = Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]);
      let used = 0;
      while (acc + (d - used) >= stepLen) {
        const t = (used + stepLen - acc) / d, q = [prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t, prev[2] + (cur[2] - prev[2]) * t];
        list.push(segment(last, q, run[k], side));
        used += stepLen - acc; acc = 0; last = q; lastR = run[k];
      }
      acc += d - used; prev = cur;
    }
    if (acc > 0.5 * stepLen) list.push(segment(last, prev, lastR, side));      // the stub at the end of a run
  }
  function segment(a, b, r, side) {
    const z = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), len = z.length(); z.divideScalar(len || 1);
    const o = r * 12, n = new Vector3(rings.basis[o + 9], rings.basis[o + 10], rings.basis[o + 11]), bi = new Vector3(rings.basis[o + 6], rings.basis[o + 7], rings.basis[o + 8]);
    const x = new Vector3().crossVectors(n, z).normalize();
    if (x.dot(bi) * side < 0) x.negate();                                        // outward, away from the road
    const y = new Vector3().crossVectors(z, x).normalize();                    // the road normal, square to the segment
    const zz = new Vector3().crossVectors(x, y);                               // right-handed: the piece's +z
    return { p: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], x: x.toArray(), y: y.toArray(), z: zz.toArray(), len };
  }
}

const FOOT_CORNERS = Object.freeze([[3.6, 2.4], [3.6, -2.4], [-3.6, 2.4], [-3.6, -2.4]]);   // the footing's corners: across, along

/**
 * Piers under the deck: one every `step` metres along open, solid, unsplit road whose normal is within reach of
 * vertical, standing on the ground at groundY (a height, or the land's height function). top is the keel's lowest point (the cap's origin), across the horizontal
 * direction across the road, height from top to the ground (at `ground`), width the road's width there.
 */
export function planPiers(track, rings, groundY, step = FURNITURE.pierStep) {
  if (groundY === null || groundY === undefined) return [];
  const land = typeof groundY === 'function' ? groundY : null;       // the theme's land (terrain.js): each pier stands where it is
  const F = track.frames, L = rings.length, out = [];
  let next = step / 2;
  for (let r = 0; r < rings.count - 1; r++) {
    if (rings.arc[r] < next) continue;
    next = rings.arc[r] + step;
    const o = r * 12, ny = rings.basis[o + 10];
    if (rings.type[r] !== OPEN || !rings.solid[r] || rings.apart[r] || ny < FURNITURE.minUp) continue;
    const a = v3(rings.pos, (r * RING_SLOTS + slotIndex(-1, 11)) * 3), b = v3(rings.pos, (r * RING_SLOTS + slotIndex(1, 11)) * 3);
    const top = [(a[0] + b[0]) / 2, Math.min(a[1], b[1]), (a[2] + b[2]) / 2];
    let bx = rings.basis[o + 6], bz = rings.basis[o + 8]; const h = Math.hypot(bx, bz) || 1; bx /= h; bz /= h;
    // on land the footing stands on the lowest ground under its corners, so it never hangs off a slope
    let ground = groundY;
    if (land) { ground = land(top[0], top[2]); for (const [u, v] of FOOT_CORNERS) ground = Math.min(ground, land(top[0] + bx * u - bz * v, top[2] + bz * u + bx * v)); }
    const height = top[1] - ground;
    if (height < (land ? FURNITURE.minHeightLand : FURNITURE.minHeight)) continue;
    let clear = true;                                                           // no other stretch of road through the column
    for (let j = 0; j < FRAME_COUNT && clear; j++) {
      const f = F[j], sep = Math.abs(j * L / FRAME_COUNT - rings.arc[r]);
      if (Math.min(sep, L - sep) < FURNITURE.farArc) continue;
      if (f.position.y > top[1] + 2 || f.position.y < ground) continue;
      if (Math.hypot(f.position.x - top[0], f.position.z - top[2]) < 0.5 * f.width + FURNITURE.pierClear) clear = false;
    }
    if (clear) out.push({ p: top, across: [bx, 0, bz], height, ground, width: rings.width[r] });
  }
  return out;
}

/**
 * @param {{track: Object, rings: Object, def: Object, groundY: number|null}} opts  the TrackDef, roadProfile's rings, the
 *   skinned ThemeDef (roadSkins.js) and the ground's height (null: no ground, no piers).
 */
export function createRoadFurniture({ track, rings, def, groundY }) {
  const group = new Group(); group.name = 'roadFurniture';
  const set = furnitureSet(def), owned = [], meshes = [], mats = new Map();
  const glowMat = new MeshBasicMaterial({ color: glowColor(def.palette.rail, GLOW.rail * 0.8) });
  glowMat.userData.glow = true; owned.push(glowMat);
  const lampMat = new MeshBasicMaterial({ color: glowColor(FURNITURE.lampColor, FURNITURE.lampLevel) });
  lampMat.userData.glow = true; owned.push(lampMat);
  const matOf = (k) => {
    if (k === 'glow' || k === 'glow2') return glowMat;
    if (k === 'lamp') return lampMat;
    if (!mats.has(k)) { const m = surfaceMaterial(MODEL_SURFACES[k] || MODEL_SURFACES.concrete, true); mats.set(k, m); owned.push(m); }
    return mats.get(k);
  };
  const stats = { rails: 0, piers: 0, lamps: 0 };
  /** A kit piece with these matrices, one InstancedMesh per cell (nothing when the piece has not loaded or the list is empty). */
  const place = (id, matrices, thin = false) => {
    const shape = modelShape(id);
    if (!shape || !matrices.length) return;
    const list = shape.surfaces.map(matOf);
    const at = matrices.map((mm) => [mm.elements[12], mm.elements[13], mm.elements[14]]);
    for (const cell of cellsOf(at, cellSize(at.length, shape.body.index.count / 3, list.length))) {
      const im = new InstancedMesh(shape.body, list.length === 1 ? list[0] : list, cell.length);
      cell.forEach((k, i) => im.setMatrixAt(i, matrices[k]));
      bounded(im).name = id; group.add(im); meshes.push(im);
      if (thin) im.userData.thin = true;               // a rail every 4 m of both edges: too thin and too many to cast a shadow (sunShadow.js)
    }
  };

  // guardrails
  const rails = planRails(rings).map((s) => new Matrix4().set(
    s.x[0], s.y[0], s.z[0] * s.len / FURNITURE.railStep, s.p[0],
    s.x[1], s.y[1], s.z[1] * s.len / FURNITURE.railStep, s.p[1],
    s.x[2], s.y[2], s.z[2] * s.len / FURNITURE.railStep, s.p[2],
    0, 0, 0, 1));
  place(set.rail, rails, true); stats.rails = rails.length;

  // street lamps: on the rail line every lampEvery segments, a little outside it, the arm reaching over the road
  if (set.lamp) {
    const lamps = planRails(rings).filter((_, i) => i % FURNITURE.lampEvery === 0).map((s) => new Matrix4().set(
      s.x[0], s.y[0], s.z[0], s.p[0] + s.x[0] * FURNITURE.lampOut,
      s.x[1], s.y[1], s.z[1], s.p[1] + s.x[1] * FURNITURE.lampOut,
      s.x[2], s.y[2], s.z[2], s.p[2] + s.x[2] * FURNITURE.lampOut,
      0, 0, 0, 1));
    place(set.lamp, lamps); stats.lamps = lamps.length;
  }

  // piers: a cap under the keel, a shaft scaled to the height, a footing on the ground. Upright whatever the road does.
  const piers = planPiers(track, rings, groundY), caps = [], shafts = [], feet = [];
  const capH = 3.7, footH = 1.4;
  for (const q of piers) {
    const [ax, , az] = q.across, zx = -az, zz = ax;                            // z = x cross up, horizontal along the road
    const sx = Math.min(2, Math.max(0.6, 0.9 * q.width / 16));
    caps.push(new Matrix4().set(ax * sx, 0, zx, q.p[0], 0, 1, 0, q.p[1], az * sx, 0, zz, q.p[2], 0, 0, 0, 1));
    const len = q.height - capH - footH;
    if (len > 0) shafts.push(new Matrix4().set(ax, 0, zx, q.p[0], 0, len, 0, q.p[1] - capH, az, 0, zz, q.p[2], 0, 0, 0, 1));
    feet.push(new Matrix4().set(ax, 0, zx, q.p[0], 0, 1, 0, q.ground + footH, az, 0, zz, q.p[2], 0, 0, 0, 1));
  }
  place(set.cap, caps); place(set.shaft, shafts); place(set.foot, feet); stats.piers = caps.length;

  return {
    group, stats,
    dispose() {
      group.removeFromParent();
      for (const im of meshes) im.dispose();                                    // the kit's geometries are shared: not disposed here
      for (const o of owned) o.dispose();
      meshes.length = 0; owned.length = 0; mats.clear();
    },
  };
}
