// The measurements behind validate.mjs's `road` check (Stage 2 prompt 8.3). Ports of the reference scripts
// run-road.mjs (parts 1, 3, 4, 5), run-closed.mjs and run-cell.mjs, one track at a time, adding into an accumulator.
import { Vector3 } from 'three';
import { createTrackFrame } from '../../src/contracts.js';
import { tilt, offset } from '../../src/engine/trackProfile.js';
import * as RP from '../../src/render/roadProfile.js';
import { staticPaintItems } from '../../src/render/roadBuilder.js';

const N = RP.FRAME_COUNT, S = RP.RING_SLOTS, DV = 2 * RP.DECK_SLOTS;
export const ROAD_TYPES = ['open', 'halfpipe', 'tunnel', 'split'];
const deckSlot = (k) => (k < RP.DECK_SLOTS ? RP.HALF_SLOTS - RP.DECK_SLOTS + k : RP.HALF_SLOTS + (k - RP.DECK_SLOTS));

export function createRoadAccumulator() {
  return {
    tracks: 0, nan: 0, maxConform: 0, hullCross: 0, hullMinClear: Infinity, badWinding: 0, badIndex: 0, badNormal: 0,
    lips: 0, gaps: 0, lipsBad: 0, capAreaErr: 0, openEdges: 0, openWorst: 0, openWorstId: '', forkCaps: 0, canopyRuns: 0,
    rings: { max: 0, sum: 0 }, tris: { deck: 0, trim: 0, canopy: 0, median: 0, paint: 0 }, paintItems: 0, paintTris: 0,
    resid: {}, residWorst: {}, raw: {}, vo: Object.fromEntries(ROAD_TYPES.map((k) => [k, [Infinity, -Infinity]])),
    msRings: 0, msBuffers: 0, lines: [],
  };
}

/** Builds the road of one track and adds every measurement to `acc`. */
export function measureTrack(id, tr, acc) {
  let t0 = performance.now();
  const prep = RP.prepFrames(tr), rings = RP.buildRings(tr, prep);
  acc.msRings += performance.now() - t0; t0 = performance.now();
  const buf = RP.buildRoadBuffers(rings), caps = RP.buildGapCaps(rings), canopy = RP.buildCanopy(rings), median = RP.buildMedian(rings);
  const items = staticPaintItems(tr, rings, caps), paint = RP.buildPaint(rings, items);      // pads, gap lips, start line, railless edge bands, grid boxes
  acc.msBuffers += performance.now() - t0;
  acc.tracks++;
  const before = { nan: acc.nan, conform: acc.maxConform, cross: acc.hullCross, wind: acc.badWinding, idx: acc.badIndex, nor: acc.badNormal };

  for (const a of [rings.pos, buf.deck.position, buf.deck.normal, buf.deck.uv, buf.trim.position, buf.trim.normal, buf.trim.uv, caps.position, caps.normal,
    canopy.position, canopy.arcCloseS, median.position, median.normal, median.uv, paint.position, paint.local]) {
    for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) { acc.nan++; break; }
  }

  // 1. conformance: every deck slot of every ring is the physics surface point, lowered by the crown
  const C = rings.count, w = new Vector3();
  for (let r = 0; r < C - 1; r++) {
    const t = rings.t[r];
    for (let k = 0; k < DV; k++) {
      let x = rings.deckX[r * DV + k];
      const side = k < RP.DECK_SLOTS ? -1 : 1;
      if (x === 0) x = side * 1e-9;                         // sign(0) in offset(): the mesh uses the branch side
      tr.trackToWorld(t, x, -RP.crownDrop(rings, r, x - side * (rings.type[r] === 3 ? Math.abs(rings.deckX[r * DV + RP.DECK_SLOTS]) : 0)), w);
      const o = (r * S + deckSlot(k)) * 3;
      const e = Math.hypot(w.x - rings.pos[o], w.y - rings.pos[o + 1], w.z - rings.pos[o + 2]);
      if (e > acc.maxConform) acc.maxConform = e;
    }
  }

  // 3. hull against deck in the ring plane: no crossing, and clearance of the hull points from the deck polyline
  for (let r = 0; r < C - 1; r++) {
    const pl = (s) => [rings.plane[(r * S + s) * 2], rings.plane[(r * S + s) * 2 + 1]];
    const isSplit = rings.type[r] === 3;
    for (let side = -1; side <= 1; side += 2) {
      const hull = [9, 10, 11].map((k) => pl(RP.slotIndex(side, k)));
      if (isSplit) hull.push(pl(RP.slotIndex(side, 0)));
      const deck = [0, 1, 2, 3, 4, 5, 6].map((k) => pl(RP.slotIndex(side, k)));
      for (let h = 0; h < hull.length - 1; h++) for (let q = 0; q < deck.length - 1; q++) {
        if (isSplit && h === hull.length - 2 && q === 0) continue;       // inner wall shares h0 with the deck
        if (segCross(hull[h][0], hull[h][1], hull[h + 1][0], hull[h + 1][1], deck[q][0], deck[q][1], deck[q + 1][0], deck[q + 1][1])) acc.hullCross++;
      }
      for (const hp of hull.slice(0, 3)) for (let q = 0; q < deck.length - 1; q++) {
        const ax = deck[q][0], ay = deck[q][1], bx = deck[q + 1][0], by = deck[q + 1][1], dx = bx - ax, dy = by - ay;
        const u = Math.max(0, Math.min(1, ((hp[0] - ax) * dx + (hp[1] - ay) * dy) / (dx * dx + dy * dy)));
        acc.hullMinClear = Math.min(acc.hullMinClear, Math.hypot(hp[0] - ax - u * dx, hp[1] - ay - u * dy));
      }
    }
  }

  // 4. winding and indices; every vertex normal has unit length (a zero normal is a NaN fragment)
  for (const [name, g] of [['deck', buf.deck], ['trim', buf.trim], ['median', median]]) {
    const P = g.position, Nn = g.normal, I = g.index, nv = P.length / 3;
    for (let q = 0; q < I.length; q += 3) {
      const a = I[q], b = I[q + 1], c = I[q + 2];
      if (a >= nv || b >= nv || c >= nv) { acc.badIndex++; continue; }
      const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
      const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, area = Math.hypot(nx, ny, nz);
      if (area < 1e-4) continue;
      const d = (nx * (Nn[a * 3] + Nn[b * 3] + Nn[c * 3]) + ny * (Nn[a * 3 + 1] + Nn[b * 3 + 1] + Nn[c * 3 + 1]) + nz * (Nn[a * 3 + 2] + Nn[b * 3 + 2] + Nn[c * 3 + 2])) / (3 * area);
      if (d < 0.2) { acc.badWinding++; if (acc.badWinding < 6) acc.lines.push(`winding ${id} ${name} tri ${q / 3} dot ${d.toFixed(3)}`); }
    }
  }
  for (const g of [caps, canopy, paint]) { const nv = g.position.length / 3; for (const i of g.index) if (i >= nv) acc.badIndex++; }
  for (const g of [buf.deck, buf.trim, median, caps]) {
    const Nn = g.normal;
    for (let i = 0; i < Nn.length; i += 3) if (!(Math.abs(Math.hypot(Nn[i], Nn[i + 1], Nn[i + 2]) - 1) < 1e-3)) acc.badNormal++;
  }

  // 5. caps: two per gap, triangle area = polygon area
  acc.lips += caps.lips.length; acc.gaps += tr.gaps.length;
  if (caps.lips.length !== 2 * tr.gaps.length) { acc.lipsBad++; acc.lines.push(`${id}: ${caps.lips.length} gap lips for ${tr.gaps.length} gaps`); }
  for (const lip of caps.lips) {
    const poly = []; for (let s = 0; s < S; s++) poly.push(rings.plane[(lip.ring * S + s) * 2], rings.plane[(lip.ring * S + s) * 2 + 1]);
    let area = 0; for (let i = 0; i < S; i++) { const j = (i + 1) % S; area += poly[i * 2] * poly[j * 2 + 1] - poly[j * 2] * poly[i * 2 + 1]; }
    const tris = RP.triangulate(poly); let ta = 0;
    for (let q = 0; q < tris.length; q += 3) { const a = tris[q], b = tris[q + 1], c = tris[q + 2]; ta += (poly[b * 2] - poly[a * 2]) * (poly[c * 2 + 1] - poly[a * 2 + 1]) - (poly[b * 2 + 1] - poly[a * 2 + 1]) * (poly[c * 2] - poly[a * 2]); }
    acc.capAreaErr = Math.max(acc.capAreaErr, Math.abs(Math.abs(ta) - Math.abs(area)) / Math.abs(area));
  }

  // counts
  acc.rings.max = Math.max(acc.rings.max, C); acc.rings.sum += C;
  acc.tris.deck = Math.max(acc.tris.deck, buf.deck.index.length / 3); acc.tris.trim = Math.max(acc.tris.trim, buf.trim.index.length / 3);
  acc.tris.canopy = Math.max(acc.tris.canopy, canopy.index.length / 3); acc.tris.median = Math.max(acc.tris.median, median.index.length / 3);
  acc.tris.paint = Math.max(acc.tris.paint, paint.index.length / 3); acc.paintItems += items.length; acc.paintTris += paint.index.length / 3;
  acc.forkCaps += buf.trim.forkCaps; acc.canopyRuns += canopy.runs.length;

  // run-closed.mjs: every edge of deck + trim + gap caps is shared by exactly two triangles (welded by exact position)
  const open = openEdges(buf, caps);
  acc.openEdges += open; if (open > acc.openWorst) { acc.openWorst = open; acc.openWorstId = id; }

  // run-cell.mjs: the drawn deck sampled inside its triangles against physics surface + visualOffset
  cellResidual(id, tr, prep, rings, acc);

  if (acc.nan > before.nan || acc.maxConform > Math.max(before.conform, 0.001) || acc.hullCross > before.cross || acc.badWinding > before.wind
    || acc.badIndex > before.idx || acc.badNormal > before.nor || open) {
    acc.lines.push(`${id}: nan ${acc.nan - before.nan}, conform ${acc.maxConform.toFixed(6)}, hull crossings ${acc.hullCross - before.cross}, ` +
      `winding ${acc.badWinding - before.wind}, indices ${acc.badIndex - before.idx}, normals ${acc.badNormal - before.nor}, open edges ${open}`);
  }
  return { prep, rings, buf, caps, canopy, median, items, paint };
}

function segCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax), d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx), d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  return d1 * d2 < -1e-9 && d3 * d4 < -1e-9;
}

/** Edges of deck + trim + gap caps not shared by exactly two triangles. */
export function openEdges(buf, caps) {
  const edges = new Map();
  const key = (P, i) => `${P[i * 3]},${P[i * 3 + 1]},${P[i * 3 + 2]}`;   // shared outline points are copies of the same ring entry
  for (const g of [buf.deck, buf.trim, caps]) {
    const P = g.position, I = g.index;
    for (let q = 0; q < I.length; q += 3) {
      const k = [key(P, I[q]), key(P, I[q + 1]), key(P, I[q + 2])];
      if (k[0] === k[1] || k[1] === k[2] || k[0] === k[2]) continue;            // degenerate triangle (collapsed curb or zero-width notch)
      for (let e = 0; e < 3; e++) { const a = k[e], b = k[(e + 1) % 3], eid = a < b ? a + '|' + b : b + '|' + a; edges.set(eid, (edges.get(eid) || 0) + 1); }
    }
  }
  let open = 0; for (const n of edges.values()) if (n !== 2) open++;
  return open;
}

const SAMPLES = [ // (g, u) in the cell, g along the road, u across
  [1 / 3, 2 / 3], [2 / 3, 1 / 3], [0.5, 0.5], [0.5, 0], [0.5, 1], [0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25],
];
const _f = createTrackFrame(), _o = { lat: 0, up: 0 };

/** In-cell deviation of the drawn deck from the physics surface, and the residual after visualOffset, by profile type. */
export function cellResidual(id, tr, prep, rings, acc) {
  const C = rings.count, P = rings.pos;
  for (let r = 0; r < C - 1; r++) {
    if (!rings.solid[r]) continue;
    const ty = ROAD_TYPES[rings.type[r]];
    const fA = tr.frames[rings.frameOf[r]], fNext = tr.frames[(rings.frameOf[r] + 1) % N];
    const isSwitch = rings.frameOf[r + 1] !== rings.frameOf[r] && fA.profileType !== fNext.profileType;
    const key = isSwitch ? 'switch' : ty;
    for (let k = 0; k < DV - 1; k++) {
      if (k === RP.DECK_SLOTS - 1) continue;
      const slot = deckSlot(k);
      const a = (r * S + slot) * 3, b = a + 3, c = ((r + 1) * S + slot) * 3, d = c + 3;
      const xa = rings.deckX[r * DV + k], xb = rings.deckX[r * DV + k + 1], xc = rings.deckX[(r + 1) * DV + k], xd = rings.deckX[(r + 1) * DV + k + 1];
      for (const [g, u] of SAMPLES) {
        // triangle (a, b, d) covers u >= g, triangle (a, d, c) covers u <= g
        let wa, wb, wc, wd;
        if (u >= g) { wa = 1 - u; wb = u - g; wd = g; wc = 0; } else { wa = 1 - g; wc = g - u; wd = u; wb = 0; }
        const mx = wa * P[a] + wb * P[b] + wc * P[c] + wd * P[d], my = wa * P[a + 1] + wb * P[b + 1] + wc * P[c + 1] + wd * P[d + 1], mz = wa * P[a + 2] + wb * P[b + 2] + wc * P[c + 2] + wd * P[d + 2];
        let x = wa * xa + wb * xb + wc * xc + wd * xd; if (x === 0) x = k < RP.DECK_SLOTS ? -1e-9 : 1e-9;
        const t = rings.t[r] + (rings.t[r + 1] - rings.t[r]) * g;
        const f = tr.getFrameAt(t, _f);
        const q = offset(f.profileType, f.width, f.profileBlend, x, f.splitLift, _o), lat = q.lat, up = q.up;
        const th = tilt(f.profileType, f.width, f.profileBlend, x), cs = Math.cos(th), sn = Math.sin(th);
        const sx = f.position.x + f.binormal.x * lat + f.normal.x * up, sy = f.position.y + f.binormal.y * lat + f.normal.y * up, sz = f.position.z + f.binormal.z * lat + f.normal.z * up;
        const nx = f.normal.x * cs - f.binormal.x * sn, ny = f.normal.y * cs - f.binormal.y * sn, nz = f.normal.z * cs - f.binormal.z * sn;
        const dev = (mx - sx) * nx + (my - sy) * ny + (mz - sz) * nz;
        const ex = f.profileType === 'split' ? Math.max(0, f.splitOffset - f.width / 4) : 0;
        const xr = f.profileType === 'split' ? Math.sign(x) * Math.max(0, Math.abs(x) - ex) : x;
        const pt = f.profileType;                            // read before visualOffset refills its own scratch frame
        const model = RP.visualOffset(tr, prep, t, xr);
        const vo = acc.vo[pt]; if (model < vo[0]) vo[0] = model; if (model > vo[1]) vo[1] = model;
        if (!(acc.raw[key] >= dev)) acc.raw[key] = dev;     // the drawn deck's largest height above the physics surface
        const e = Math.abs(dev - model);
        if (!(acc.resid[key] >= e)) { acc.resid[key] = e; acc.residWorst[key] = `${id} ring ${r} k ${k} g ${g.toFixed(2)} u ${u.toFixed(2)} dev ${dev.toFixed(4)} model ${model.toFixed(4)}`; }
      }
    }
  }
}
