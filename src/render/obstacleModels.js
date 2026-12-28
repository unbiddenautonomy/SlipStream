// src/render/obstacleModels.js — the five hazards drawn with the modelled obstacle set (obstacles2.glb, modelKit.js).
//
// OBSTACLE_PIECES                          the kit pieces used here, for modelsUsedBy (fetched at boot)
// PIECE_BOX[id]                            each piece's local bounds [x0, x1, y0, y1, z0, z1] in metres (checked against
//                                          the files by obstacleModels.test.mjs)
// KIND_PIECES[kind]                        the pieces one kind needs; a kind is drawn with models only when all are loaded
// obstacleModelParts(def, W, time, skin, out, at?) -> n    pure: writes n instances, MSTRIDE numbers each
// keepsPart(kind, role, skin) -> boolean   which of obstaclePose's parts still draw over a modelled kind
// partExtent(out, o) -> [lo, hi, bottom]   an instance's extent across the road and its lowest point (frame metres)
// createObstacleModels({ track, def }) -> { group, ready(kind), setObstacles(shown, frames), update(tau, brokenUntil?, panelsDown?), setLook(def), dispose() }
//
// Presentation only, like obstacleSkins.js: every instance is posed from obstaclePose's own parts and the engine's
// blocked intervals, and fitted inside the footprint the box parts had, so whatever stands on the road below car height
// lies inside a blocked interval (validate's art check measures this). Frame-local coordinates as in obstaclePose:
// x across the road (the frame's binormal), y up from the surface, z forward along the road. A modelled piece faces a
// driver with its -z side, so it is drawn with local x along -binormal and local z along the tangent (a turn, not a mirror).
import { Group, InstancedMesh, Matrix4, MeshBasicMaterial } from 'three';
import { blockedIntervals, obstacleX, panelCount } from '../engine/obstacles.js';
import { GEO, ROLE, STRIDE, MAX_PARTS, POSE, FLAG, obstacleParts } from './obstaclePose.js';
import { modelShape, MODEL_SURFACES } from './modelKit.js';
import { surfaceMaterial } from './scenery.js';
import { GLOW, glowColor } from './glow.js';

export const OBSTACLE_PIECES = Object.freeze([
  'turret_island', 'turret_base', 'turret_head', 'barricade_slats', 'truss_leg', 'truss_beam', 'checker_band',
  'scan_emitter', 'signal_box', 'crusher_housing', 'crusher_ram',
]);
const PIECE = Object.freeze(Object.fromEntries(OBSTACLE_PIECES.map((id, i) => [id, i])));

/** Local bounds of each piece, [x0, x1, y0, y1, z0, z1] (metres, as built). */
export const PIECE_BOX = Object.freeze({
  turret_island: Object.freeze([-1.6, 1.6, -0.1, 0.6, -2.5, 2.5]),
  turret_base: Object.freeze([-0.74, 0.74, -0.1, 1.95, -0.74, 0.74]),
  turret_head: Object.freeze([-1.16, 1.16, 0, 0.71, -0.6, 0.6]),
  barricade_slats: Object.freeze([-1.8, 1.8, -0.08, 2.24, -0.62, 1.45]),
  truss_leg: Object.freeze([-0.8, 0.8, -0.4, 7.0, -0.8, 0.8]),
  truss_beam: Object.freeze([-2.03, 2.03, 0, 0.9, -0.45, 0.45]),
  checker_band: Object.freeze([-2.0, 2.0, 0, 0.2, -0.01, 0.01]),
  scan_emitter: Object.freeze([-0.47, 0.47, -0.3, 0.05, -0.3, 0.3]),
  signal_box: Object.freeze([-1.02, 1.02, -0.84, 0, -0.3, 0.13]),
  crusher_housing: Object.freeze([-1.5, 1.25, -0.1, 2.56, -1.12, 1.12]),
  crusher_ram: Object.freeze([-1.0, 0, -0.29, 0.29, -0.29, 0.29]),
});

export const KIND_PIECES = Object.freeze({
  pylon: Object.freeze(['turret_island', 'turret_base', 'turret_head']),
  barrier_low: Object.freeze(['barricade_slats']),
  laser_sweep: Object.freeze(['truss_leg', 'truss_beam', 'scan_emitter']),
  crusher: Object.freeze(['truss_leg', 'truss_beam', 'crusher_housing', 'crusher_ram']),
  pulse_ring: Object.freeze(['truss_leg', 'truss_beam', 'checker_band', 'signal_box']),
});

export const MSTRIDE = 10;                            // piece, x, y, z, sx, sy, sz, yaw, up, flags
export const MAX_MODEL_PARTS = 2 + 9 + 9 + 1;         // pulse ring on the widest road: 2 legs, 9 beam modules, 9 bands, a signal box
export const MODEL_POSE = Object.freeze({
  legScale: 0.8,                                      // truss legs at 1.28 m across
  legOut: 0.7,                                        // leg centre this far outside the road edge: its inner face clears the road
  barricadeHeight: 0.75,                              // barricades at 1.7 m
  turretSpin: 0.6,                                    // pylon turret heads turn at this many radians a second
  emitterDepth: 1.2,                                  // the laser's scan emitter, thicker than built
  ramThickness: 0.7,
});

let _o = null, _a = 0, _n = 0;
function put(piece, x, y, z, sx, sy, sz, yaw = 0, up = 0, flags = 0) {
  const o = _a + _n * MSTRIDE;
  _o[o] = piece; _o[o + 1] = x; _o[o + 2] = y; _o[o + 3] = z; _o[o + 4] = sx; _o[o + 5] = sy; _o[o + 6] = sz; _o[o + 7] = yaw; _o[o + 8] = up; _o[o + 9] = flags;
  _n++;
}
/** Truss gantry: two legs just outside the road, beam modules across with their underside at `under`. Returns the module layout. */
function truss(W, under, band) {
  const M = MODEL_POSE, s = M.legScale, half = PIECE_BOX.truss_leg[1] * s;
  const legX = W / 2 + M.legOut, legH = under / PIECE_BOX.truss_leg[3];
  for (let k = -1; k <= 1; k += 2) put(PIECE.truss_leg, k * legX, 0, 0, s, legH, s);
  const L = 2 * (legX + half), unit = PIECE_BOX.truss_beam[1] - PIECE_BOX.truss_beam[0], n = Math.ceil(L / unit), sx = L / (n * unit);
  for (let i = 0; i < n; i++) {
    const x = -L / 2 + (i + 0.5) * L / n;
    put(PIECE.truss_beam, x, under, 0, sx, 1, 1);
    if (band) put(PIECE.checker_band, x, under + 0.35, PIECE_BOX.truss_beam[4] - 0.02, sx * unit / (PIECE_BOX.checker_band[1] - PIECE_BOX.checker_band[0]), 1, 1);
  }
}

const tmp = new Float32Array(MAX_PARTS * STRIDE), iv = [0, 0, 0, 0];

/**
 * Writes the modelled instances of one obstacle at race time `time` into `out` (MSTRIDE numbers each, from `at`) and
 * returns their number. Each instance: piece index into OBSTACLE_PIECES, frame position x, y, z of its origin, scale
 * sx, sy, sz, yaw about up (radians), up = 1 when its local x points up (a vertical ram), flags (FLAG.TRANSIT on a
 * moving crusher that blocks nothing yet).
 */
export function obstacleModelParts(def, W, time, skin, out, at = 0) {
  _o = out; _a = at; _n = 0;
  const c = obstacleX(def, W), h = def.widthRatio * W / 2, M = MODEL_POSE, B = PIECE_BOX;
  switch (def.kind) {
    case 'pylon': {                                   // a scanning turret on a concrete island exactly as wide as the pylon
      const s = (2 * h - 0.02) / (B.turret_island[1] - B.turret_island[0]);
      put(PIECE.turret_island, c, 0, 0, s, s, s);
      put(PIECE.turret_base, c, 0, 0, s, s, s);
      put(PIECE.turret_head, c, B.turret_base[3] * s, 0, s, s, s, M.turretSpin * time + 6.283 * def.phaseOffset);
      break;
    }
    case 'barrier_low': {                             // striped barricades side by side across the barrier
      const unit = B.barricade_slats[1] - B.barricade_slats[0], n = panelCount(2 * h), sx = 2 * h / (n * unit);
      for (let i = 0; i < n; i++) put(PIECE.barricade_slats, c - h + (i + 0.5) * 2 * h / n, 0, 0, sx, M.barricadeHeight, 1);
      break;
    }
    case 'laser_sweep': {                             // a truss gantry; the scan emitter rides the beam over the curtain
      const under = POSE.laserBeam - 0.45;
      truss(W, under, false);
      blockedIntervals(def, W, time, iv);
      put(PIECE.scan_emitter, (iv[0] + iv[1]) / 2, under, 0, 2 * h / (B.scan_emitter[1] - B.scan_emitter[0]), M.emitterDepth, M.emitterDepth);
      break;
    }
    case 'crusher': {                                 // a tall truss gantry; the housing is the falling block, two rams hold it
      const under = POSE.crusherBeam - 0.45;
      truss(W, under, false);
      const n = obstacleParts(def, W, time, tmp);
      let lift = 0, flags = 0;
      for (let p = 0; p < n; p++) {
        const o = p * STRIDE;
        if (tmp[o] === GEO.BOX && tmp[o + 1] === ROLE.BODY && Math.abs(tmp[o + 5] - POSE.crusherHeight) < 1e-6) { lift = tmp[o + 3] - POSE.crusherHeight / 2; flags = tmp[o + 7] & FLAG.TRANSIT; break; }
      }
      const bx = B.crusher_housing, sx = (2 * h - 0.04) / (bx[1] - bx[0]), sy = POSE.crusherHeight / (bx[3] - bx[2]), sz = POSE.crusherDepth / (bx[5] - bx[4]);
      // local x runs along -binormal: the housing's middle, (x0 + x1) / 2 local, lands on c
      put(PIECE.crusher_housing, c + sx * (bx[0] + bx[1]) / 2, lift - bx[2] * sy, 0, sx, sy, sz, 0, 0, flags);
      const top = lift + POSE.crusherHeight, len = Math.max(0.001, under - top);
      for (let k = -1; k <= 1; k += 2) put(PIECE.crusher_ram, c + k * 0.5 * h, under, 0, len, M.ramThickness, M.ramThickness, 0, 1, flags);
      break;
    }
    case 'pulse_ring': {                              // a signal gantry with a chequered band; the signal box marks the gate
      const under = POSE.ringBeam - 0.45, gate = (1 - def.widthRatio) * W, lim = (W - gate) / 2, cg = Math.min(lim, Math.max(-lim, c));
      truss(W, under, true);
      put(PIECE.signal_box, cg, under, 0, 1, 1, 1);
      break;
    }
    default: break;
  }
  _o = null;
  return _n;
}

/** Which of obstaclePose's parts still draw over a modelled kind: the lights and curtains, never the box bodies. */
export function keepsPart(kind, role, skin) {
  if (role === ROLE.BODY) return false;
  if (kind === 'pylon') return false;                 // the turret's own lamps mark it
  if (kind === 'barrier_low') return role === ROLE.FIELD && skin === 'neon';   // the energy curtain is the sci-fi skin's
  return true;
}

/** An instance's extent across the road and its lowest point, in frame metres (local x runs along -binormal). */
export function partExtent(out, o) {
  const b = PIECE_BOX[OBSTACLE_PIECES[out[o]]], x = out[o + 1], y = out[o + 2], sx = out[o + 4], sy = out[o + 5], sz = out[o + 6], yaw = out[o + 7];
  if (out[o + 8]) {                                   // local x up, local y along +binormal
    const t = Math.max(Math.abs(b[2]), Math.abs(b[3])) * sy;
    return [x - t, x + t, y + b[0] * sx];
  }
  if (yaw) {                                          // a turning part: its whole sweep
    const r = Math.hypot(Math.max(-b[0], b[1]) * sx, Math.max(-b[4], b[5]) * sz);
    return [x - r, x + r, y + b[2] * sy];
  }
  return [x - b[1] * sx, x - b[0] * sx, y + b[2] * sy];
}

const CACHE = 13;                                     // obstacleSkins' frame cache: P xyz, X xyz, Y xyz, Z xyz, W
const EMITTERS = new Set(['glow', 'glow2', 'warn', 'lamp']);

/**
 * @param {{track: Object, def: Object}} opts  the TrackDef (its obstacles size the pools) and the active ThemeDef (road skin).
 */
export function createObstacleModels({ track, def }) {
  const group = new Group(); group.name = 'obstacleModels';
  let look = def, shown = [], frames = new Float32Array(0);
  const owned = [], mats = new Map(), meshes = new Array(OBSTACLE_PIECES.length).fill(null);
  const lamp = new MeshBasicMaterial({ color: glowColor(def.palette.hazardGlow, GLOW.marker) });
  lamp.userData.glow = true; owned.push(lamp);
  const matOf = (k) => {
    if (EMITTERS.has(k)) return lamp;
    if (!mats.has(k)) { const m = surfaceMaterial(MODEL_SURFACES[k] || MODEL_SURFACES.concrete, true); mats.set(k, m); owned.push(m); }
    return mats.get(k);
  };
  const loaded = OBSTACLE_PIECES.map((id) => modelShape(id));
  const readyKind = Object.fromEntries(Object.entries(KIND_PIECES).map(([k, ids]) => [k, ids.every((id) => loaded[PIECE[id]])]));
  // pools: the most instances any obstacle of this track needs of each piece
  const cap = new Array(OBSTACLE_PIECES.length).fill(0), out = new Float32Array(MAX_MODEL_PARTS * MSTRIDE);
  for (const d of track.obstacles) {
    if (!readyKind[d.kind]) continue;
    const n = obstacleModelParts(d, 33, 0, 'neon', out);           // the widest road has the most beam modules
    for (let p = 0; p < n; p++) cap[out[p * MSTRIDE]]++;
  }
  cap.forEach((n, i) => {
    if (!n) return;
    const shape = loaded[i], list = shape.surfaces.map(matOf);
    const im = new InstancedMesh(shape.body, list.length === 1 ? list[0] : list, n);
    im.frustumCulled = false; im.count = 0; im.name = OBSTACLE_PIECES[i];
    group.add(im); meshes[i] = im;
  });
  const m = new Matrix4(), count = new Array(OBSTACLE_PIECES.length).fill(0);

  return {
    group,
    /** True when every piece of this kind is loaded: the kind is drawn with models and its box bodies are hidden. */
    ready(kind) { return !!readyKind[kind]; },
    /** The obstacles obstacleSkins shows, with its frame cache (CACHE numbers each). */
    setObstacles(list, cache) { shown = list; frames = cache; },
    /** Poses every shown obstacle at obstacle time `tau`, without the barricades that are down then (race.brokenUntil and race.panelsDown, by id). */
    update(tau, brokenUntil = null, panelsDown = null) {
      count.fill(0);
      const skin = look.roadSkin;
      for (let i = 0; i < shown.length; i++) {
        const gone = brokenUntil && brokenUntil[shown[i].id] > tau ? (panelsDown ? panelsDown[shown[i].id] : ~0) : 0;      // a bit per barricade, from the left
        if (!readyKind[shown[i].kind]) continue;
        const c = i * CACHE, W = frames[c + 12];
        const px = frames[c], py = frames[c + 1], pz = frames[c + 2];
        const Bx = frames[c + 3], By = frames[c + 4], Bz = frames[c + 5];
        const Nx = frames[c + 6], Ny = frames[c + 7], Nz = frames[c + 8];
        const Tx = -frames[c + 9], Ty = -frames[c + 10], Tz = -frames[c + 11];
        const n = obstacleModelParts(shown[i], W, tau, skin, out);
        for (let p = 0; p < n; p++) {
          const o = p * MSTRIDE, piece = out[o], im = meshes[piece];
          if (!im || (gone & (1 << p))) continue;
          const x = out[o + 1], y = out[o + 2], z = out[o + 3], sx = out[o + 4], sy = out[o + 5], sz = out[o + 6], yaw = out[o + 7];
          // the piece's axes in the world: local x along -binormal and local z along the tangent, turned by yaw about the normal
          const cy = Math.cos(yaw), sn = Math.sin(yaw);
          let ax = -Bx * cy - Tx * sn, ay = -By * cy - Ty * sn, az = -Bz * cy - Tz * sn;      // local x
          let bx = Nx, by = Ny, bz = Nz;                                                    // local y
          const cx = -Bx * sn + Tx * cy, cyy = -By * sn + Ty * cy, cz = -Bz * sn + Tz * cy;  // local z
          if (out[o + 8]) { ax = Nx; ay = Ny; az = Nz; bx = Bx; by = By; bz = Bz; }          // a ram: local x up, local y along +binormal
          m.set(
            ax * sx, bx * sy, cx * sz, px + Bx * x + Nx * y + Tx * z,
            ay * sx, by * sy, cyy * sz, py + By * x + Ny * y + Ty * z,
            az * sx, bz * sy, cz * sz, pz + Bz * x + Nz * y + Tz * z,
            0, 0, 0, 1);
          im.setMatrixAt(count[piece]++, m);
        }
      }
      meshes.forEach((im, i) => { if (im) { im.count = Math.min(count[i], im.instanceMatrix.count); im.instanceMatrix.needsUpdate = true; } });
    },
    setLook(nextDef) { look = nextDef; glowColor(nextDef.palette.hazardGlow, GLOW.marker, lamp.color); },
    dispose() {
      group.removeFromParent();
      for (const im of meshes) if (im) im.dispose();                     // the kit's geometries are shared: not disposed here
      for (const o of owned) o.dispose();
      owned.length = 0; mats.clear(); shown = [];
    },
  };
}
