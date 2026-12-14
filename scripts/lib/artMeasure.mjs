// The measurements behind validate.mjs's `art` check (Stage 2 prompt 8.3). Ports of the reference scripts
// run-obstacles.mjs, run-landmarks.mjs and run-plan.mjs, one track at a time, adding into an accumulator.
import { FRAME_COUNT } from '../../src/contracts.js';
import { blockedIntervals } from '../../src/engine/obstacles.js';
import { obstacleParts, obstaclePaint, ROLE, FLAG, STRIDE, MAX_PARTS, PARTS_PER_KIND } from '../../src/render/obstaclePose.js';
import * as RP from '../../src/render/roadProfile.js';

export const POSES_PER_OBSTACLE = 96;

export function createArtAccumulator() {
  return {
    tracks: 0, lines: [],
    // obstacles (run-obstacles.mjs)
    obstacles: 0, kinds: {}, samples: 0, hitMismatch: 0, intrusion: 0, overCount: 0, maxParts: 0, perGeoMax: [0, 0, 0],
    paintItemsMax: 0, paintTrisMax: 0, paintBad: 0, bad: {},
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
