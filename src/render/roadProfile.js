// src/render/roadProfile.js — the 24-slot road cross-section, swept over the 800 Stage 1 frames (Stage 2, 6.3).
// Pure geometry on typed arrays. No scene objects, no DOM. Runs in Node and in the browser.
// Port of reference/roadProfile.mjs: the reference's getFrameAt(track, t) is track.getFrameAt(t, scratch) here, and
// tilt and offset are the engine's (offset writes { lat, up } into a caller-supplied object instead of returning [lat, up]).
import { FRAME_COUNT, createTrackFrame } from '../contracts.js';
import { tilt, offset } from '../engine/trackProfile.js';

export { FRAME_COUNT };
export const HALF_SLOTS = 12;           // outline slots per half ring
export const RING_SLOTS = 24;           // unified ring: [L11 .. L0, R0 .. R11], clockwise seen from behind
export const DECK_SLOTS = 7;            // h0 .. h6 of each half are on the drivable surface
export const DECK_FRACS = [0, 0.1, 0.2, 0.275, 0.35, 0.425, 0.5];   // lateral arc position of h0..h6, in widths
export const DIM = Object.freeze({
  crown: 0.12,            // open profile: the deck falls by this much from the centre line to each edge
  crownFade: 30,          // metres over which the crown fades out before a profile that is not open
  curbHeight: 0.45, curbRun: 0.26,                 // 60 degree bevel: run = height / tan(60 deg)
  lipOut: 0.9, lipOutBare: 0.3, lipTop: 0.62, lipBottom: 0.35,
  shoulderIn: 1.0, shoulderDown: 0.9, keelHalf: 0.6, keelDepth: 2.8,
  railTaper: 8,           // metres of curb taper on the railed side of a railless stretch
  medianRise: 1.5,        // metres of branch separation (2 * extra + 2 * lift) at which the median curb is full size
  canopyArc: 220 * Math.PI / 180, canopySegments: 16,
  minRings: 2, maxRings: 12,  // rings per frame interval: at least 2, more where the road twists or bends hard
  ringTol: 0.02,              // metres: the estimated gap between a flat triangle and the true surface that triggers one more ring
});

// Scratch objects: one interpolated frame per caller kind, and the offset() outputs. Nothing below allocates per call
// in visualOffset / contactOffset, which a car may call every frame.
const _fPrep = createTrackFrame(), _fRing = createTrackFrame(), _fVis = createTrackFrame();
const _q = { lat: 0, up: 0 }, _oP = { lat: 0, up: 0 }, _oA = { lat: 0, up: 0 }, _oB = { lat: 0, up: 0 };

const smooth = (u) => { const c = u < 0 ? 0 : u > 1 ? 1 : u; return c * c * (3 - 2 * c); };

/** Outline index of slot k (0..11) on side s (-1 left, +1 right). */
export const slotIndex = (s, k) => (s < 0 ? HALF_SLOTS - 1 - k : HALF_SLOTS + k);

/**
 * Per-frame helper arrays that the ring evaluation needs.
 * crownW[i]:  1 on open road, fading to 0 over DIM.crownFade metres before and after any frame that is not open.
 * railD[i]:   metres from frame i to the nearest railless interval (0 inside one).
 * ringsIn[i]: how many rings the interval [frame i, frame i + 1) gets. first[i] is the ring index of frame i, first[800] the closing ring.
 *
 * Ring density. A deck quad between two rings is two flat triangles. Where the cross slope of the road changes along the
 * road, the quad is twisted and its diagonal lies off the true surface by (slope change over the quad) * (quad width) / 4:
 * 0.10 m in a corkscrew and 0.13 m in the first metres of a halfpipe at two rings per frame. So an interval gets the
 * smallest ring count whose estimated error is under DIM.ringTol:
 *   err(R) = twist * 0.1 * W / (4 R)  +  (W / 2) * roll^2 / (8 R^2)  +  kappa * ds^2 / (8 R^2)
 *   twist  = roll + morph;  roll = roll change over the frame interval (radians);
 *   morph  = (change of the eased profileBlend over the interval) * (90 degrees in a halfpipe, 70 degrees in a tunnel);
 *   kappa  = the larger |curvature| of the two frames.
 * The eased blend is read through the public query at the frame and at the middle of the interval (it is linear in between).
 */
export function prepFrames(track, opts = {}) {
  const N = FRAME_COUNT, ds = track.length / N, F = track.frames;
  const minRings = opts.minRings ?? DIM.minRings, maxRings = Math.max(minRings, opts.maxRings ?? DIM.maxRings), tol = opts.ringTol ?? DIM.ringTol;
  const ringsIn = new Uint8Array(N), first = new Uint32Array(N + 1);
  for (let i = 0; i < N; i++) {
    const A = F[i], B = F[(i + 1) % N];
    const roll = Math.abs(Math.atan2(B.normal.x * A.binormal.x + B.normal.y * A.binormal.y + B.normal.z * A.binormal.z, B.normal.x * A.normal.x + B.normal.y * A.normal.y + B.normal.z * A.normal.z));
    let morph = 0;
    if (A.profileType === 'halfpipe' || A.profileType === 'tunnel') {
      const b0 = track.getFrameAt(i / N, _fPrep).profileBlend, bMid = track.getFrameAt((i + 0.5) / N, _fPrep).profileBlend;
      morph = 2 * Math.abs(bMid - b0) * (A.profileType === 'halfpipe' ? Math.PI / 2 : 70 * Math.PI / 180);
    }
    const twist = roll + morph;
    const kappa = Math.max(Math.hypot(A.curveLat, A.curveVert), Math.hypot(B.curveLat, B.curveVert)), W = Math.max(A.width, B.width);
    let R = minRings;
    while (R < maxRings && twist * 0.1 * W / (4 * R) + 0.5 * W * roll * roll / (8 * R * R) + kappa * ds * ds / (8 * R * R) > tol) R++;
    ringsIn[i] = R; first[i + 1] = first[i] + R;
  }
  const dOpen = new Float32Array(N).fill(1e9), railD = new Float32Array(N).fill(1e9);
  // an interval [i, i+1) takes its profile and its rail flag from frame i, so frame i+1 is also "touched" by it
  for (let i = 0; i < N; i++) {
    if (F[i].profileType !== 'open') { dOpen[i] = 0; dOpen[(i + 1) % N] = 0; }
    if (!F[i].hasRails) { railD[i] = 0; railD[(i + 1) % N] = 0; }
  }
  for (const d of [dOpen, railD]) {
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < 2 * N; i++) { const a = i % N, b = (i + 1) % N; if (d[a] + ds < d[b]) d[b] = d[a] + ds; }
      for (let i = 2 * N; i > 0; i--) { const a = i % N, b = (i - 1 + N) % N; if (d[a] + ds < d[b]) d[b] = d[a] + ds; }
    }
  }
  const crownW = new Float32Array(N);
  for (let i = 0; i < N; i++) crownW[i] = smooth(dOpen[i] / DIM.crownFade);
  return { crownW, railD, ds, ringsIn, first };
}

/**
 * Build the ring table: world positions of the 24 outline slots for every ring, plus what the mesh builders need.
 * Frame interval i holds prep.ringsIn[i] rings at t = (i + q / ringsIn[i]) / 800. The last ring repeats ring 0 with
 * arc = length, so UVs do not wrap.
 */
export function buildRings(track, prep = prepFrames(track)) {
  const N = FRAME_COUNT, F = track.frames, L = track.length, ds = L / N;
  const count = prep.first[N] + 1;
  const pos = new Float32Array(count * RING_SLOTS * 3);       // world positions of the outline
  const plane = new Float32Array(count * RING_SLOTS * 2);     // (lat, up) of the outline in the frame plane
  const deckX = new Float32Array(count * 2 * DECK_SLOTS);     // track x of the deck slots, [L6..L0, R0..R6]
  const deckTilt = new Float32Array(count * 2 * DECK_SLOTS);  // surface tilt incl. crown at each deck slot
  const basis = new Float32Array(count * 12);                 // P, T, B, N of the interpolated frame
  const arc = new Float32Array(count), width = new Float32Array(count), blend = new Float32Array(count);
  const rail = new Float32Array(count), median = new Float32Array(count), crown = new Float32Array(count);
  const type = new Uint8Array(count);                         // 0 open, 1 halfpipe, 2 tunnel, 3 split
  const solid = new Uint8Array(count);                        // 1 when the interval that STARTS at this ring is road
  const frameOf = new Uint16Array(count), tOf = new Float64Array(count);
  const apart = new Uint8Array(count);                        // 1 when the two hull halves have separated at this ring (a fork past its first frame)
  const TYPES = { open: 0, halfpipe: 1, tunnel: 2, split: 3 };

  let fi = 0;
  for (let r = 0; r < count; r++) {
    while (fi < N - 1 && r >= prep.first[fi + 1]) fi++;
    const i = r === count - 1 ? 0 : fi, g = r === count - 1 ? 0 : (r - prep.first[i]) / prep.ringsIn[i], j = (i + 1) % N, A = F[i];
    // The interpolated frame comes from the public query, so the mesh and trackToWorld agree by construction.
    // Its profileBlend, splitOffset and splitLift are the EASED morphs (Stage 1 plan 03 section 3.13): never read them from track.frames.
    const f = track.getFrameAt(r === count - 1 ? 0 : (i + g) / N, _fRing);
    const px = f.position.x, py = f.position.y, pz = f.position.z, tx = f.tangent.x, ty = f.tangent.y, tz = f.tangent.z;
    const nx = f.normal.x, ny = f.normal.y, nz = f.normal.z, bx = f.binormal.x, by = f.binormal.y, bz = f.binormal.z;
    const W = f.width, bl = f.profileBlend, pt = f.profileType, isSplit = pt === 'split';
    // below a micrometre the halves count as joined: the two centre-line slots must then coincide bit for bit
    let extra = isSplit ? f.splitOffset - W / 4 : 0, lift = isSplit ? f.splitLift : 0;
    if (extra < 1e-6) extra = 0; if (lift < 1e-6) lift = 0;
    const cw = pt === 'open' ? prep.crownW[i] + (prep.crownW[j] - prep.crownW[i]) * g : 0;
    const rd = prep.railD[i] + (prep.railD[j] - prep.railD[i]) * g;
    const c = A.hasRails ? smooth(rd / DIM.railTaper) : 0;
    const med = isSplit ? smooth((2 * extra + 2 * lift) / DIM.medianRise) : 0;

    const o = r * 12;
    basis[o] = px; basis[o + 1] = py; basis[o + 2] = pz; basis[o + 3] = tx; basis[o + 4] = ty; basis[o + 5] = tz;
    basis[o + 6] = bx; basis[o + 7] = by; basis[o + 8] = bz; basis[o + 9] = nx; basis[o + 10] = ny; basis[o + 11] = nz;
    arc[r] = r === count - 1 ? L : (i + g) * ds; width[r] = W; blend[r] = bl; rail[r] = c; median[r] = med; crown[r] = cw;
    type[r] = TYPES[pt]; solid[r] = A.isGap ? 0 : 1; frameOf[r] = i; tOf[r] = r === count - 1 ? 1 : (i + g) / N; apart[r] = extra > 0 || lift > 0 ? 1 : 0;

    for (let side = -1; side <= 1; side += 2) {
      let latE = 0, upE = 0, thE = 0;
      for (let k = 0; k < DECK_SLOTS; k++) {
        const x = side * (extra + DECK_FRACS[k] * W);
        let lat, up, th;
        if (isSplit) { lat = x; up = -side * lift; th = 0; }
        else { const q = offset(pt, W, bl, x, 0, _q); lat = q.lat; up = q.up; th = tilt(pt, W, bl, x); }
        const u2 = DECK_FRACS[k] / 0.5;
        up -= cw * DIM.crown * u2 * u2;                                  // crown: only where cw > 0 (open road)
        const crownSlope = -side * cw * DIM.crown * 2 * u2 / (0.5 * W);  // d(up)/d(lat)
        const idx = r * RING_SLOTS + slotIndex(side, k);
        plane[idx * 2] = lat; plane[idx * 2 + 1] = up;
        const dk = r * 2 * DECK_SLOTS + (side < 0 ? DECK_SLOTS - 1 - k : DECK_SLOTS + k);
        deckX[dk] = x; deckTilt[dk] = th + Math.atan(crownSlope);
        if (k === DECK_SLOTS - 1) { latE = lat; upE = up; thE = th; }
      }
      // curb, lip and hull. eX is the across-surface direction toward +x at the edge, nL the local surface normal.
      const ex = Math.cos(thE), ey = Math.sin(thE), nlx = -Math.sin(thE), nly = Math.cos(thE);
      const out = DIM.lipOutBare + (DIM.lipOut - DIM.lipOutBare) * c, upBase = isSplit ? -side * lift : 0;
      const put = (k, lat, up) => { const idx = r * RING_SLOTS + slotIndex(side, k); plane[idx * 2] = lat; plane[idx * 2 + 1] = up; };
      put(7, latE + side * DIM.curbRun * c * ex + DIM.curbHeight * c * nlx, upE + side * DIM.curbRun * c * ey + DIM.curbHeight * c * nly);
      put(8, latE + side * out * ex + DIM.lipTop * c * nlx, upE + side * out * ey + DIM.lipTop * c * nly);
      put(9, latE + side * out * ex - DIM.lipBottom * nlx, upE + side * out * ey - DIM.lipBottom * nly);
      put(10, side * Math.max(Math.abs(latE) - DIM.shoulderIn, extra + DIM.keelHalf + 0.2), upBase - DIM.shoulderDown);
      put(11, side * (extra + DIM.keelHalf), upBase - DIM.keelDepth);
    }
    for (let sI = 0; sI < RING_SLOTS; sI++) {
      const idx = r * RING_SLOTS + sI, lat = plane[idx * 2], up = plane[idx * 2 + 1];
      pos[idx * 3] = px + bx * lat + nx * up; pos[idx * 3 + 1] = py + by * lat + ny * up; pos[idx * 3 + 2] = pz + bz * lat + nz * up;
    }
  }
  return { count, pos, plane, deckX, deckTilt, basis, arc, t: tOf, width, blend, rail, median, crown, type, solid, frameOf, apart, length: L };
}

/**
 * Signed metres, along the local surface normal, from the physics surface at (t, x) to the deck that is drawn there.
 *   open:     minus the crown (0 on the centre line, -0.12 m at the edges of a fully open stretch)
 *   split:    0 (each branch is flat)
 *   halfpipe, tunnel: the flat facet between two deck slots lies ABOVE the curved physics surface (the profile is concave),
 *             by up to 0.14 m in the widest halfpipe. Zero on every slot line.
 * It is smooth along the road, so a car that adds it does not shake. What is left between the drawn deck and
 * physics surface + visualOffset is the flatness of single triangles, kept small by the ring density (prepFrames).
 */
export function visualOffset(track, prep, t, x) {
  const f = track.getFrameAt(t, _fVis), W = f.width, pt = f.profileType;
  if (pt === 'split') return 0;
  if (pt === 'open') {
    const q = (t - Math.floor(t)) * FRAME_COUNT, iq = Math.floor(q + 1e-9), g = Math.min(1, Math.max(0, q - iq)), i = iq % FRAME_COUNT;
    const cw = prep.crownW[i] + (prep.crownW[(i + 1) % FRAME_COUNT] - prep.crownW[i]) * g, u = Math.min(1, Math.abs(2 * x / W));
    return -cw * DIM.crown * u * u;
  }
  const a = Math.min(0.5, Math.abs(x) / W), sg = x < 0 ? -1 : 1;
  let k = 0; while (k < DECK_SLOTS - 2 && a > DECK_FRACS[k + 1]) k++;
  const u = (a - DECK_FRACS[k]) / (DECK_FRACS[k + 1] - DECK_FRACS[k]);
  const P = offset(pt, W, f.profileBlend, sg * a * W, 0, _oP), A = offset(pt, W, f.profileBlend, sg * DECK_FRACS[k] * W, 0, _oA), B = offset(pt, W, f.profileBlend, sg * DECK_FRACS[k + 1] * W, 0, _oB);
  const th = tilt(pt, W, f.profileBlend, sg * a * W);
  return (A.lat + (B.lat - A.lat) * u - P.lat) * -Math.sin(th) + (A.up + (B.up - A.up) * u - P.up) * Math.cos(th);
}

/** What a body of the given half-width rests on: the highest of the drawn deck under its left edge, centre and right edge. */
export function contactOffset(track, prep, t, x, halfWidth = 0.9) {
  return Math.max(visualOffset(track, prep, t, x - halfWidth), visualOffset(track, prep, t, x), visualOffset(track, prep, t, x + halfWidth));
}

/** Visual drop of the road surface below the physics surface at (ring, x): the crown. Everything that stands on the road subtracts it. */
export function crownDrop(rings, r, x) {
  const u2 = Math.min(1, Math.abs(x) / (0.5 * rings.width[r]));
  return rings.crown[r] * DIM.crown * u2 * u2;
}

/**
 * Deck and trim render buffers. The deck has 14 vertices per ring (smooth normals), the trim 26 (one pair of vertices
 * for each of its 13 faces, so every face has its own normal), all derived from the same 24 outline slots.
 */
export function buildRoadBuffers(rings) {
  const C = rings.count, S = RING_SLOTS;
  const vScale = Math.max(1, Math.round(rings.length / 12)) / rings.length;     // tile length within 0.2 percent of 12 m, lap seam closed
  // ---- deck ----
  const DV = 2 * DECK_SLOTS;
  const dPos = new Float32Array(C * DV * 3), dNor = new Float32Array(C * DV * 3), dUv = new Float32Array(C * DV * 2);
  for (let r = 0; r < C; r++) {
    const b = r * 12;
    for (let k = 0; k < DV; k++) {
      const slot = k < DECK_SLOTS ? HALF_SLOTS - DECK_SLOTS + k : HALF_SLOTS + (k - DECK_SLOTS);     // L6..L0, R0..R6
      const src = (r * S + slot) * 3, dst = (r * DV + k) * 3;
      dPos[dst] = rings.pos[src]; dPos[dst + 1] = rings.pos[src + 1]; dPos[dst + 2] = rings.pos[src + 2];
      const th = rings.deckTilt[r * DV + k], nl = -Math.sin(th), nu = Math.cos(th);
      dNor[dst] = rings.basis[b + 6] * nl + rings.basis[b + 9] * nu; dNor[dst + 1] = rings.basis[b + 7] * nl + rings.basis[b + 10] * nu; dNor[dst + 2] = rings.basis[b + 8] * nl + rings.basis[b + 11] * nu;
      const frac = k < DECK_SLOTS ? -DECK_FRACS[DECK_SLOTS - 1 - k] : DECK_FRACS[k - DECK_SLOTS];
      dUv[(r * DV + k) * 2] = 0.5 + frac; dUv[(r * DV + k) * 2 + 1] = rings.arc[r] * vScale;
    }
  }
  const dIdx = [];
  for (let r = 0; r < C - 1; r++) {
    if (!rings.solid[r]) continue;
    const merged = !rings.apart[r] && !rings.apart[r + 1];
    for (let k = 0; k < DV - 1; k++) {
      if (k === DECK_SLOTS - 1 && !merged) continue;               // L0-R0: the median is open when either ring is split
      if (k === DECK_SLOTS - 1) continue;                          // L0 and R0 coincide when merged: zero-width quad
      const a = r * DV + k, b = a + 1, c = a + DV, d = c + 1;
      dIdx.push(a, b, d, a, d, c);
    }
  }
  // ---- trim: faces (curb bevel, lip top, outer wall) get their own vertex pairs, the underside is smooth ----
  // per half: bevel h6,h7 | top h7,h8 | wall h8,h9 | under h9,h10,h11 | inner h11,h0   => 11 vertices; plus the bottom pair
  const FACES = [[6, 7, 0.0, 0.125], [7, 8, 0.125, 0.25], [8, 9, 0.25, 0.375], [9, 10, 0.375, 0.5625], [10, 11, 0.5625, 0.75], [11, 0, 0.75, 1.0]];
  const TV = 2 * FACES.length * 2 + 2;   // 26 per ring
  const tPos = new Float32Array(C * TV * 3), tNor = new Float32Array(C * TV * 3), tUv = new Float32Array(C * TV * 2);
  const tIdx = [];
  const face2 = (r, v, slotA, slotB, side, uA, uB) => {
    // writes the two vertices of one face; normal = left normal of the outline direction (clockwise outline)
    const ia = r * S + slotA, ib = r * S + slotB, b = r * 12;
    let dx = rings.plane[ib * 2] - rings.plane[ia * 2], dy = rings.plane[ib * 2 + 1] - rings.plane[ia * 2 + 1];
    // a collapsed face (curb at zero height, keel point on the centre line) still needs a unit normal:
    // a zero normal becomes a NaN fragment, and the bloom blur spreads one NaN over the whole frame
    const len = Math.hypot(dx, dy); let nl = 0, nu = 1;
    if (len >= 1e-6) { nl = -dy / len; nu = dx / len; }
    for (let e = 0; e < 2; e++) {
      const src = (e ? ib : ia) * 3, dst = (r * TV + v + e) * 3;
      tPos[dst] = rings.pos[src]; tPos[dst + 1] = rings.pos[src + 1]; tPos[dst + 2] = rings.pos[src + 2];
      tNor[dst] = rings.basis[b + 6] * nl + rings.basis[b + 9] * nu; tNor[dst + 1] = rings.basis[b + 7] * nl + rings.basis[b + 10] * nu; tNor[dst + 2] = rings.basis[b + 8] * nl + rings.basis[b + 11] * nu;
      tUv[(r * TV + v + e) * 2] = e ? uB : uA; tUv[(r * TV + v + e) * 2 + 1] = rings.arc[r] * vScale;
    }
  };
  for (let r = 0; r < C; r++) {
    let v = 0;
    for (let side = -1; side <= 1; side += 2) {
      for (const [ka, kb, uA, uB] of FACES) {
        // outline order is clockwise: on the right side slots ascend (h6 -> h7 ...), on the left they descend
        if (side > 0) face2(r, v, slotIndex(side, ka), slotIndex(side, kb), side, uA, uB);
        else face2(r, v, slotIndex(side, kb), slotIndex(side, ka), side, uB, uA);
        v += 2;
      }
    }
    face2(r, v, slotIndex(1, 11), slotIndex(-1, 11), 0, 0.75, 0.875);          // bottom strip R11 -> L11
  }
  for (let r = 0; r < C - 1; r++) {
    if (!rings.solid[r]) continue;
    const merged = !rings.apart[r] && !rings.apart[r + 1];
    for (let f = 0; f < 2 * FACES.length + 1; f++) {
      const isInner = f < 2 * FACES.length && (f % FACES.length) === FACES.length - 1, isBottom = f === 2 * FACES.length;
      if (isInner && merged) continue;       // inner walls only where the hull halves have separated
      if (isBottom && !merged) continue;     // the keel bottom bridges the halves only while merged
      const a = r * TV + f * 2, b = a + 1, c = a + TV, d = c + 1;
      tIdx.push(a, b, d, a, d, c);
    }
  }
  // ---- fork ends: one triangle closes the merged hull where the two halves part, and one where they rejoin ----
  // (keel edge L11-R11 and the deck centre line; without it the hull is open toward the void between the branches)
  const xP = [], xN = [], xU = [], xI = [], M = C - 1;
  const sepAt = (r) => rings.apart[r] || rings.apart[r + 1];
  for (let r = 0; r < M; r++) {
    const prev = (r + M - 1) % M;
    if (!rings.solid[r] || !rings.solid[prev] || !!sepAt(r) === !!sepAt(prev)) continue;
    const ring = r, facing = sepAt(r) ? 1 : -1, b = ring * 12, base = C * TV + xP.length / 3;
    for (const slot of [slotIndex(-1, 11), slotIndex(-1, 0), slotIndex(1, 11)]) {
      const o = (ring * S + slot) * 3; xP.push(rings.pos[o], rings.pos[o + 1], rings.pos[o + 2]);
      xN.push(facing * rings.basis[b + 3], facing * rings.basis[b + 4], facing * rings.basis[b + 5]);
      xU.push(0.8125, rings.arc[ring] * vScale);
    }
    if (facing > 0) xI.push(base, base + 1, base + 2); else xI.push(base, base + 2, base + 1);
  }
  const join = (a, extra) => { const o = new Float32Array(a.length + extra.length); o.set(a); o.set(extra, a.length); return o; };
  return {
    deck: { position: dPos, normal: dNor, uv: dUv, index: new Uint32Array(dIdx), vertsPerRing: DV },
    trim: { position: join(tPos, xP), normal: join(tNor, xN), uv: join(tUv, xU), index: new Uint32Array(tIdx.concat(xI)), vertsPerRing: TV, forkCaps: xI.length / 3 },
    vScale,
  };
}

/** Ear-clipping triangulation of a simple polygon given as [x0, y0, x1, y1, ...]. Returns index triples, same winding as the input. */
export function triangulate(poly) {
  const n = poly.length / 2, idx = [...Array(n).keys()], out = [];
  let area = 0;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; area += poly[i * 2] * poly[j * 2 + 1] - poly[j * 2] * poly[i * 2 + 1]; }
  const sgn = area >= 0 ? 1 : -1;
  const cross = (a, b, c) => (poly[b * 2] - poly[a * 2]) * (poly[c * 2 + 1] - poly[a * 2 + 1]) - (poly[b * 2 + 1] - poly[a * 2 + 1]) * (poly[c * 2] - poly[a * 2]);
  let guard = 0;
  while (idx.length > 3 && guard++ < 10 * n) {
    let cut = false;
    for (let i = 0; i < idx.length; i++) {
      const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length];
      if (sgn * cross(a, b, c) <= 1e-12) continue;                      // reflex or degenerate corner
      let inside = false;
      for (const p of idx) {
        if (p === a || p === b || p === c) continue;
        if (sgn * cross(a, b, p) > 1e-12 && sgn * cross(b, c, p) > 1e-12 && sgn * cross(c, a, p) > 1e-12) { inside = true; break; }
      }
      if (inside) continue;
      out.push(a, b, c); idx.splice(i, 1); cut = true; break;
    }
    if (!cut) { idx.splice(0, 1); }                                     // degenerate leftovers (collapsed curb): drop a vertex
  }
  if (idx.length === 3) out.push(idx[0], idx[1], idx[2]);
  return out;
}

/** End caps at the two lips of every gap. Faces point into the gap. Returns { position, normal, index, lips: [{ring, facing}] }. */
export function buildGapCaps(rings) {
  const C = rings.count, S = RING_SLOTS, P = [], Nn = [], I = [], lips = [];
  const cap = (r, facing) => {
    // facing +1: road ends here, face looks along +T. facing -1: road starts here, face looks along -T.
    const loops = rings.apart[r] ? [[...Array(12).keys()], [...Array(12).keys()].map((k) => k + 12)] : [[...Array(24).keys()]];
    for (const loop of loops) {
      const poly = []; for (const s of loop) poly.push(rings.plane[(r * S + s) * 2], rings.plane[(r * S + s) * 2 + 1]);
      const tris = triangulate(poly), base = P.length / 3, b = r * 12;
      for (const s of loop) { const o = (r * S + s) * 3; P.push(rings.pos[o], rings.pos[o + 1], rings.pos[o + 2]); Nn.push(facing * rings.basis[b + 3], facing * rings.basis[b + 4], facing * rings.basis[b + 5]); }
      // the outline is clockwise seen from behind (looking along +T), so it is counter-clockwise seen from the front
      for (let q = 0; q < tris.length; q += 3) { if (facing > 0) I.push(base + tris[q], base + tris[q + 1], base + tris[q + 2]); else I.push(base + tris[q], base + tris[q + 2], base + tris[q + 1]); }
    }
    lips.push({ ring: r, facing });
  };
  for (let r = 0; r < C - 1; r++) {
    const prevSolid = rings.solid[(r - 1 + (C - 1)) % (C - 1)];
    if (!rings.solid[r] && prevSolid) cap(r, 1);
    if (rings.solid[r] && !prevSolid) cap(r, -1);
  }
  return { position: new Float32Array(P), normal: new Float32Array(Nn), index: new Uint32Array(I), lips };
}

/**
 * Tunnel canopy: a 220 degree arc from curb top to curb top, one strip per ring over every tunnel run.
 * aArc is -1..1 across the arc (0 at the apex); aClose is how far the glass has closed (0 open, 1 shut).
 */
export function buildCanopy(rings) {
  const C = rings.count, S = RING_SLOTS, SEG = DIM.canopySegments, half = DIM.canopyArc / 2;
  const P = [], A = [], I = [], runs = [];
  let prevBase = -1, runStart = -1;
  for (let r = 0; r < C; r++) {
    if (rings.type[r] !== 2) { if (runStart >= 0) runs.push([runStart, r - 1]); prevBase = -1; runStart = -1; continue; }
    if (runStart < 0) runStart = r;
    const fl = (r * S + slotIndex(1, 7)) * 2, b = r * 12;
    const footLat = rings.plane[fl], footUp = rings.plane[fl + 1];
    const rho = footLat / Math.sin(half), cy = footUp - rho * Math.cos(half);      // cos(110 deg) < 0: the centre is above the feet
    const close = smooth((rings.blend[r] - 0.15) / 0.6), base = P.length / 3;
    for (let k = 0; k <= SEG; k++) {
      const a = -half + (2 * half * k) / SEG, lat = rho * Math.sin(a), up = cy + rho * Math.cos(a);
      P.push(rings.basis[b] + rings.basis[b + 6] * lat + rings.basis[b + 9] * up, rings.basis[b + 1] + rings.basis[b + 7] * lat + rings.basis[b + 10] * up, rings.basis[b + 2] + rings.basis[b + 8] * lat + rings.basis[b + 11] * up);
      A.push(a / half, close, rings.arc[r]);
    }
    if (prevBase >= 0 && rings.solid[r - 1]) for (let k = 0; k < SEG; k++) { const a = prevBase + k, bb = a + 1, c = base + k, d = c + 1; I.push(a, bb, d, a, d, c); }
    prevBase = base;
  }
  if (runStart >= 0) runs.push([runStart, C - 1]);
  return { position: new Float32Array(P), arcCloseS: new Float32Array(A), index: new Uint32Array(I), runs };
}

/** Median curbs: the inner rail of each branch through every split run. 4 outline points per branch and ring. */
export function buildMedian(rings) {
  const C = rings.count, S = RING_SLOTS, P = [], Nn = [], U = [], I = [];
  const vScale = Math.max(1, Math.round(rings.length / 12)) / rings.length;
  let prev = -1;
  for (let r = 0; r < C; r++) {
    if (rings.type[r] !== 3) { prev = -1; continue; }
    const b = r * 12, m = rings.median[r], base = P.length / 3;
    for (let side = -1; side <= 1; side += 2) {
      const e = (r * S + slotIndex(side, 0)) * 2, lat0 = rings.plane[e], up0 = rings.plane[e + 1];
      // mirror image of the outer curb: it rises toward the median (-side)
      const pts = [[lat0, up0], [lat0 - side * DIM.curbRun * m, up0 + DIM.curbHeight * m], [lat0 - side * 0.55 * m, up0 + DIM.curbHeight * m], [lat0 - side * 0.55 * m, up0 - DIM.lipBottom * m]];
      // order the points clockwise (seen from behind): right branch runs bottom -> top -> foot, left branch foot -> top -> bottom
      const seq = side > 0 ? [3, 2, 1, 0] : [0, 1, 2, 3];
      for (let q = 0; q < 3; q++) {
        const A0 = pts[seq[q]], B0 = pts[seq[q + 1]];
        const dx = B0[0] - A0[0], dy = B0[1] - A0[1], len = Math.hypot(dx, dy), nl = len < 1e-6 ? 0 : -dy / len, nu = len < 1e-6 ? 1 : dx / len;
        for (const p of [A0, B0]) {
          P.push(rings.basis[b] + rings.basis[b + 6] * p[0] + rings.basis[b + 9] * p[1], rings.basis[b + 1] + rings.basis[b + 7] * p[0] + rings.basis[b + 10] * p[1], rings.basis[b + 2] + rings.basis[b + 8] * p[0] + rings.basis[b + 11] * p[1]);
          Nn.push(rings.basis[b + 6] * nl + rings.basis[b + 9] * nu, rings.basis[b + 7] * nl + rings.basis[b + 10] * nu, rings.basis[b + 8] * nl + rings.basis[b + 11] * nu);
        }
        // bevel face maps to the rail band of the trim texture, the rest to the lip band
        const isBevel = (side > 0 && q === 2) || (side < 0 && q === 0);
        U.push(isBevel ? (side > 0 ? 0.125 : 0) : 0.125, rings.arc[r] * vScale, isBevel ? (side > 0 ? 0 : 0.125) : 0.25, rings.arc[r] * vScale);
      }
    }
    if (prev >= 0 && rings.solid[r - 1]) for (let f = 0; f < 6; f++) { const a = prev + f * 2, bb = a + 1, c = base + f * 2, d = c + 1; I.push(a, bb, d, a, d, c); }
    prev = base;
  }
  return { position: new Float32Array(P), normal: new Float32Array(Nn), uv: new Float32Array(U), index: new Uint32Array(I) };
}

/**
 * Deck paint: copies of deck vertices under a rectangle in track coordinates, so the paint lies exactly on the mesh.
 * item = { kind, s0, s1, x, halfWidth } in metres (s along the lap with 0 <= s0 < length; s1 may run past the lap end;
 * x lateral). The patch is the deck cells that touch the rectangle; the fragment shader cuts the exact edge from aLocal
 * (metres from the item start, metres from its centre line) and aSize (length, half width).
 * item.edge = true makes an edge band instead: the patch is the outermost deck cell on both sides, aLocal.y is the
 * absolute x and aSize.y the half width of the road AT THAT RING, so the shader gets the distance to the road edge
 * as aSize.y - |aLocal.y| whatever the width does along the item.
 * item.freq and item.phase (optional) go to aAnim: the obstacle markings read their cycle from them.
 */
export function buildPaint(rings, items) {
  const C = rings.count, DV = 2 * DECK_SLOTS, S = RING_SLOTS, P = [], Loc = [], Size = [], Kind = [], Anim = [], I = [];
  const L = rings.length;
  for (const it of items) {
    const len = it.s1 - it.s0;
    // rings whose arc is inside [s0, s1], widened by one ring on each side. s may run past the lap end (wrap).
    for (let pass = 0; pass < 2; pass++) {
      const shift = pass * L, lo = it.s0 - shift, hi = it.s1 - shift;
      if (hi < 0 || lo > L) continue;
      let r0 = 0; while (r0 < C - 1 && rings.arc[r0 + 1] <= lo) r0++;
      let r1 = r0; while (r1 < C - 1 && rings.arc[r1] < hi) r1++;
      let prevRow = null;
      for (let r = r0; r <= r1; r++) {
        // deck columns that touch [x - hw, x + hw] on this ring
        const row = [];
        for (let k = 0; k < DV; k++) {
          const x = rings.deckX[r * DV + k];
          const xl = k > 0 ? rings.deckX[r * DV + k - 1] : x, xr = k < DV - 1 ? rings.deckX[r * DV + k + 1] : x;
          row.push(it.edge ? (k <= 1 || k >= DV - 2) : (xr >= it.x - it.halfWidth && xl <= it.x + it.halfWidth));
        }
        const base = P.length / 3;
        for (let k = 0; k < DV; k++) {
          const slot = k < DECK_SLOTS ? HALF_SLOTS - DECK_SLOTS + k : HALF_SLOTS + (k - DECK_SLOTS), src = (r * S + slot) * 3;
          P.push(rings.pos[src], rings.pos[src + 1], rings.pos[src + 2]);
          if (it.edge) { Loc.push(rings.arc[r] - lo, rings.deckX[r * DV + k]); Size.push(len, Math.abs(rings.deckX[r * DV + DV - 1])); }
          else { Loc.push(rings.arc[r] - lo, rings.deckX[r * DV + k] - it.x); Size.push(len, it.halfWidth); }
          Kind.push(it.kind); Anim.push(it.freq || 0, it.phase || 0);
        }
        if (prevRow && rings.solid[r - 1]) for (let k = 0; k < DV - 1; k++) {
          if (k === DECK_SLOTS - 1) continue;
          if (!(row[k] && row[k + 1] && prevRow.row[k] && prevRow.row[k + 1])) continue;
          const a = prevRow.base + k, b = a + 1, c = base + k, d = c + 1; I.push(a, b, d, a, d, c);
        }
        prevRow = { base, row };
      }
    }
  }
  return { position: new Float32Array(P), local: new Float32Array(Loc), size: new Float32Array(Size), kind: new Float32Array(Kind), anim: new Float32Array(Anim), index: new Uint32Array(I) };
}
