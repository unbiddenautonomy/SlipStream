// The measurements behind validate.mjs's `art` check (Stage 2 prompt 8.3). Ports of the reference scripts
// run-obstacles.mjs, run-landmarks.mjs and run-plan.mjs, one track at a time, adding into an accumulator.
import { FRAME_COUNT } from '../../src/contracts.js';
import { blockedIntervals } from '../../src/engine/obstacles.js';
import { obstacleParts, obstaclePaint, ROLE, FLAG, STRIDE, MAX_PARTS, PARTS_PER_KIND } from '../../src/render/obstaclePose.js';
import * as RP from '../../src/render/roadProfile.js';
import { planLandmarks, BEACONS, beaconReach, createLandmarks } from '../../src/render/anchors.js';
import { planSigns, createTrackSigns } from '../../src/render/trackSigns.js';
import { planScenery, createScenery, propClearance } from '../../src/render/scenery.js';
import { obstacleModelParts, partExtent, MSTRIDE, MAX_MODEL_PARTS } from '../../src/render/obstacleModels.js';
import { meshesOf, countIntrusions, hideInCorridor } from '../../src/render/jetCorridor.js';

export const POSES_PER_OBSTACLE = 96;

export function createArtAccumulator() {
  return {
    tracks: 0, lines: [],
    // obstacles (run-obstacles.mjs)
    obstacles: 0, kinds: {}, samples: 0, hitMismatch: 0, intrusion: 0, overCount: 0, maxParts: 0, perGeoMax: [0, 0, 0],
    paintItemsMax: 0, paintTrisMax: 0, paintBad: 0, bad: {},
    // landmarks (run-landmarks.mjs)
    anchors: 0, beacons: 0, hoops: 0, gantries: 0, masts: 0, dropped: 0, lmParts: 0, lmPartsMax: 0, hoopsMax: 0, badBasis: 0, minFit: Infinity,
    // signs (run-plan.mjs)
    turn: 0, sharp: 0, fork: 0, turnMax: 0, forkMax: 0, noTurn: 0, badBoard: 0, badSide: 0,
    // scenery (run-plan.mjs)
    sceneryRuns: 0, subset: 0, propGap: Infinity, props: { max: 0, min: Infinity, sum: 0 },
  };
}

/** The obstacle deck markings of a track: items and the paint mesh they make (rings: buildRings of the track). */
export function obstaclePaintOf(tr, rings, defs = tr.obstacles) {
  const items = [], F = tr.frames;
  for (const d of defs) obstaclePaint(d, F[Math.round(d.t * FRAME_COUNT) % FRAME_COUNT].width, tr.length, items);
  return { items, paint: RP.buildPaint(rings, items) };
}

/**
 * Poses every obstacle of `tr` at 96 times across its cycle and adds to `acc`: HIT parts against the engine's blocked
 * intervals, parts at car height outside a blocked interval, part counts against PARTS_PER_KIND, the deck markings.
 * Returns this track's { items, tris } of obstacle paint.
 */
export function measureObstacles(id, tr, acc, rings = RP.buildRings(tr, RP.prepFrames(tr))) {
  const out = new Float32Array(MAX_PARTS * STRIDE), iv = [0, 0, 0, 0], F = tr.frames, L = tr.length;
  const mout = new Float32Array(MAX_MODEL_PARTS * MSTRIDE);
  const { items, paint } = obstaclePaintOf(tr, rings);
  for (const it of items) if (!(it.s0 >= 0 && it.s0 < L && it.s1 > it.s0 && it.halfWidth > 0)) acc.paintBad++;
  for (const v of paint.position) if (!Number.isFinite(v)) { acc.paintBad++; break; }
  const tris = paint.index.length / 3;
  acc.paintItemsMax = Math.max(acc.paintItemsMax, items.length); acc.paintTrisMax = Math.max(acc.paintTrisMax, tris);
  const geoTotal = [0, 0, 0];
  for (const d of tr.obstacles) {
    acc.obstacles++; acc.kinds[d.kind] = (acc.kinds[d.kind] || 0) + 1;
    const W = F[Math.round(d.t * FRAME_COUNT) % FRAME_COUNT].width;
    for (let g = 0; g < 3; g++) geoTotal[g] += PARTS_PER_KIND[d.kind][g];
    const period = d.frequency > 0 ? 1 / d.frequency : 1;
    for (let k = 0; k < POSES_PER_OBSTACLE; k++) {
      const time = 3.7 + period * (k + 0.37) / POSES_PER_OBSTACLE + (k % 3) * period;
      const n = obstacleParts(d, W, time, out), nb = blockedIntervals(d, W, time, iv);
      acc.samples++; acc.maxParts = Math.max(acc.maxParts, n);
      const count = [0, 0, 0], hits = [];
      for (let p = 0; p < n; p++) {
        const o = p * STRIDE, geo = out[o], x = out[o + 2], y = out[o + 3], sx = out[o + 4], sy = out[o + 5], flags = out[o + 7];
        count[geo]++;
        if (flags & FLAG.HIT) hits.push([x - sx / 2, x + sx / 2]);
        if ((flags & FLAG.TRANSIT) || out[o + 1] === ROLE.WARN) continue;   // a moving crusher block and a flashing telegraph do not block
        const lo = x - sx / 2, hi = x + sx / 2, bottom = y - sy / 2;
        if (bottom < 2.0 && hi > -W / 2 + 1e-6 && lo < W / 2 - 1e-6) {
          let inside = false;
          for (let b = 0; b < nb; b++) if (lo >= iv[2 * b] - 0.05 && hi <= iv[2 * b + 1] + 0.05) inside = true;
          if (!inside) { acc.intrusion++; const key = `${d.kind} geo${geo} role${out[o + 1]}`; acc.bad[key] = (acc.bad[key] || 0) + 1; }
        }
      }
      // the modelled pieces drawn over the same obstacle (obstacleModels.js) answer to the same rule
      const nm = obstacleModelParts(d, W, time, 'asphalt', mout);
      acc.modelParts = (acc.modelParts || 0) + nm;
      for (let p = 0; p < nm; p++) {
        const o = p * MSTRIDE;
        if (mout[o + 9] & FLAG.TRANSIT) continue;
        const [lo, hi, bottom] = partExtent(mout, o);
        if (bottom < 2.0 && hi > -W / 2 + 1e-6 && lo < W / 2 - 1e-6) {
          let inside = false;
          for (let b = 0; b < nb; b++) if (lo >= iv[2 * b] - 0.05 && hi <= iv[2 * b + 1] + 0.05) inside = true;
          if (!inside) { acc.intrusion++; const key = `${d.kind} model ${mout[o]}`; acc.bad[key] = (acc.bad[key] || 0) + 1; }
        }
      }
      for (let g = 0; g < 3; g++) if (count[g] > PARTS_PER_KIND[d.kind][g]) acc.overCount++;
      hits.sort((a, b) => a[0] - b[0]);
      const eng = [];
      for (let b = 0; b < nb; b++) if (iv[2 * b + 1] - iv[2 * b] > 1e-6) eng.push([iv[2 * b], iv[2 * b + 1]]);   // a gate that touches the road edge has one empty interval
      let ok = hits.length === eng.length;
      for (let b = 0; b < eng.length && ok; b++) if (Math.abs(hits[b][0] - eng[b][0]) > 1e-4 || Math.abs(hits[b][1] - eng[b][1]) > 1e-4) ok = false;
      if (!ok) {
        acc.hitMismatch++;
        const key = `hit ${d.kind}`; if (!acc.bad[key]) acc.lines.push(`${id}: first HIT mismatch on ${d.kind} at time ${time.toFixed(3)}`);
        acc.bad[key] = (acc.bad[key] || 0) + 1;
      }
    }
  }
  for (let g = 0; g < 3; g++) acc.perGeoMax[g] = Math.max(acc.perGeoMax[g], geoTotal[g]);
  return { items: items.length, tris };
}

/** The largest beaconReach over the nine kinds, with the kind. */
export function worstBeaconReach() {
  let worst = 0, kind = '';
  for (const [k, rows] of Object.entries(BEACONS)) { const r = beaconReach(rows); if (r > worst) { worst = r; kind = k; } }
  return { reach: worst, kind };
}

/** Is a part's basis unit, mutually perpendicular, right-handed and finite? */
export function basisOk(p, eps = 1e-6) {
  const { X, Y, Z } = p;
  for (const v of [...p.p, ...X, ...Y, ...Z, ...p.s]) if (!Number.isFinite(v)) return false;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (Math.abs(dot(X, X) - 1) > eps || Math.abs(dot(Y, Y) - 1) > eps || Math.abs(dot(Z, Z) - 1) > eps) return false;
  if (Math.abs(dot(X, Y)) > eps || Math.abs(dot(Y, Z)) > eps || Math.abs(dot(Z, X)) > eps) return false;
  const det = X[0] * (Y[1] * Z[2] - Y[2] * Z[1]) - X[1] * (Y[0] * Z[2] - Y[2] * Z[0]) + X[2] * (Y[0] * Z[1] - Y[1] * Z[0]);
  return det > 0.999;
}

/** Landmarks of one track (run-landmarks.mjs). Returns the plan. */
export function measureLandmarks(id, tr, acc) {
  const lm = planLandmarks(tr);
  acc.anchors += tr.anchors.length; acc.beacons += lm.beacons; acc.hoops += lm.hoops; acc.gantries += lm.gantries; acc.masts += lm.masts; acc.dropped += lm.dropped;
  acc.lmParts += lm.parts.length; acc.lmPartsMax = Math.max(acc.lmPartsMax, lm.parts.length); acc.hoopsMax = Math.max(acc.hoopsMax, lm.hoops);
  acc.minFit = Math.min(acc.minFit, lm.minFit);
  let bad = 0; for (const p of lm.parts) if (!basisOk(p)) bad++;
  if (bad) acc.lines.push(`${id}: ${bad} landmark parts with a bad basis`);
  acc.badBasis += bad;
  return lm;
}

/** Turn and fork boards of one track (run-plan.mjs, signs part). Returns the plan. */
export function measureSigns(id, tr, acc) {
  const signs = planSigns(tr), F = tr.frames;
  let nt = 0, nf = 0;
  for (const s of signs) {
    const f = F[s.frame];
    if (f.profileType !== 'open' || !f.hasRails || f.isGap || f.t !== s.t) acc.badBoard++;
    if (s.kind === 'turn') { nt++; if (s.sharp) acc.sharp++; if (s.side !== -s.dir) acc.badSide++; } else nf++;
  }
  acc.turn += nt; acc.fork += nf; acc.turnMax = Math.max(acc.turnMax, nt); acc.forkMax = Math.max(acc.forkMax, nf); if (!nt) acc.noTurn++;
  return signs;
}

/** Scenery of one track with one kit (run-plan.mjs, scenery part): the rank rule, the props at density 1, their clearance. */
export function measureScenery(id, tr, kit, acc) {
  const all = [0.35, 0.7, 1.0].map((d) => planScenery(tr, kit, d));
  acc.sceneryRuns++;
  const key = (p) => `${p.x},${p.y},${p.z},${p.scale}`, byRank = (d) => all[2].filter((p) => p.rank < d).map(key).join('|');
  if (all[0].map(key).join('|') === byRank(0.35) && all[1].map(key).join('|') === byRank(0.7)) acc.subset++;
  else acc.lines.push(`${id}: scenery of a lower density is not the rank-filtered plan`);
  const n = all[2].length;
  acc.props.max = Math.max(acc.props.max, n); acc.props.min = Math.min(acc.props.min, n); acc.props.sum += n;
  const F = tr.frames;
  for (const p of all[2]) {
    const def = kit.props.find((k) => k.id === p.prop);
    for (let j = 0; j < F.length; j++) {
      const d = propClearance(def, p, F[j]);
      if (d < acc.propGap) acc.propGap = d;
    }
  }
}

/**
 * Scenery in the jet corridor (Stage 4 prompt 8.5, 10.2): build the landmarks, boards and props of one track in its
 * theme `def` as worldScene draws them, count the instances that reach inside the corridor `jt` (tk.jet) before and
 * after the draw rule of jetCorridor.js. Returns { before, after, instances }.
 */
export function measureCorridorScenery(tr, def, jt) {
  const lm = createLandmarks({ track: tr, def }), sg = createTrackSigns({ track: tr, def }), sc = createScenery({ track: tr, kit: def.scenery, density: 1 });
  const meshes = meshesOf(lm.group, sg.group, sc.group);
  const instances = meshes.reduce((a, m) => a + (m.isInstancedMesh ? m.count : 1), 0);
  const before = countIntrusions(meshes, tr, jt);
  hideInCorridor(meshes, tr, jt);
  const after = countIntrusions(meshes, tr, jt);
  lm.dispose(); sg.dispose(); sc.dispose();
  return { before, after, instances };
}
