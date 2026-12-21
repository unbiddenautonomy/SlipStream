// A free-form body skin: one continuous surface for an enveloping (closed-wheel) car body.
// Pure three.js geometry, no DOM. Car space: +X right, +Y up, -Z nose.
//
// The skin is drawn the way a car is drawn: by CHARACTER LINES that run the length of the car (centre line, roof edge, belt
// line, fender crest, shoulder, sill ...). Each line is two curves x(z) and y(z) given as a few [z, value] keys (monotone cubic
// between them, so a line never overshoots a key). At every z the cross-section is a spline through the lines' points, from the
// centre line outward and down to the sill; a line's `s` says how smoothly the section passes it (1 smooth, 0 a hard crease).
// The right half is built and mirrored. Wheel arches are cut by lifting the lines marked `arch` onto the arch circle.
// The strips between two lines are the paint map: `surf(strip, z)` names the surface of every quad, so glass, vents and carbon
// are regions between character lines and need no geometry of their own.
import { BufferGeometry, BufferAttribute, Vector3 } from 'three';
import { pchip, fixWinding, mirrorX, merge } from './carGeo.js';

/** A curve from keys [[z, v], ...] (or a constant). */
export function keyed(keys) { if (typeof keys === 'number') return () => keys; return pchip(keys.map((k) => k[0]), keys.map((k) => k[1])); }

/**
 * def: { lines: [{ x, y, s = 1, arch = false }], n: [columns per strip], taper?: keys (a factor on every x), arches?: [{ z, y, r }], z0, z1 }
 * Returns { section(z) -> [[x, y], ...], point(z, strip, t, out), K }.
 */
export function skinDef(def) {
  const L = def.lines.map((l) => ({ x: keyed(l.x), y: keyed(l.y), s: l.s ?? 1, arch: !!l.arch })), K = L.length, taper = keyed(def.taper ?? 1), arches = def.arches || [];
  const lift = (z) => { let a = -Infinity; for (const w of arches) { const d = z - w.z; if (Math.abs(d) < w.r) a = Math.max(a, w.y + Math.sqrt(w.r * w.r - d * d)); } return a; };
  function section(z) {
    const t = taper(z), a = lift(z), P = new Array(K);
    for (let k = 0; k < K; k++) { let y = L[k].y(z); if (L[k].arch && a > y) y = a; P[k] = [L[k].x(z) * t, y]; }
    // tangents (chord-length Catmull-Rom, scaled by the line's smoothness); the centre line is mirrored, the sill runs straight on
    const T = new Array(K);
    for (let k = 0; k < K; k++) {
      const p = P[k], a0 = k > 0 ? P[k - 1] : [-P[1][0], P[1][1]], b0 = k < K - 1 ? P[k + 1] : [2 * p[0] - P[k - 1][0], 2 * p[1] - P[k - 1][1]];
      const d0 = Math.hypot(p[0] - a0[0], p[1] - a0[1]), d1 = Math.hypot(b0[0] - p[0], b0[1] - p[1]), d = d0 + d1;
      T[k] = d > 1e-9 ? [L[k].s * (b0[0] - a0[0]) / d, L[k].s * (b0[1] - a0[1]) / d] : [0, 0];
    }
    P.T = T; return P;
  }
  /** A point of strip k (between line k and k + 1) at t in 0..1 of a section. */
  function at(P, k, t, out) {
    const a = P[k], b = P[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), ta = P.T[k], tb = P.T[k + 1], t2 = t * t, t3 = t2 * t;
    const h0 = 2 * t3 - 3 * t2 + 1, h1 = t3 - 2 * t2 + t, h2 = -2 * t3 + 3 * t2, h3 = t3 - t2;
    out[0] = h0 * a[0] + h1 * len * ta[0] + h2 * b[0] + h3 * len * tb[0]; out[1] = h0 * a[1] + h1 * len * ta[1] + h2 * b[1] + h3 * len * tb[1];
    return out;
  }
  return { K, n: def.n, z0: def.z0, z1: def.z1, arches, section, at, point(z, k, t, out = new Vector3()) { const o = at(section(z), k, t, [0, 0]); return out.set(o[0], o[1], z); } };
}

/** The z of every ring: a uniform step, finer steps across the wheel arches, and the `cuts` (where a paint region starts or ends). */
export function skinRings(sk, { ds = 0.05, dsArch = 0.025, cuts = [] } = {}) {
  const zs = [], n = Math.round((sk.z1 - sk.z0) / ds);
  for (let i = 0; i <= n; i++) zs.push(sk.z0 + (sk.z1 - sk.z0) * i / n);
  for (const w of sk.arches) { const m = Math.ceil(2 * w.r / dsArch); for (let i = 0; i <= m; i++) { const a = Math.PI * i / m, z = w.z - w.r * Math.cos(a); if (z > sk.z0 && z < sk.z1) zs.push(z); } }   // even steps along the arc, not along z: the arch stays round at its feet
  for (const c of cuts) if (c > sk.z0 && c < sk.z1) zs.push(c);
  zs.sort((a, b) => a - b);
  const out = [zs[0]]; for (const z of zs) { if (z - out[out.length - 1] > 0.012) out.push(z); else if (cuts.includes(z)) out[out.length - 1] = z; }
  out[0] = sk.z0; out[out.length - 1] = sk.z1;
  return out;
}

/**
 * Build the skin. `surf(strip, z)` returns the surface name of a quad (z is the middle of the quad), or null for a hole.
 * Returns { [surface]: BufferGeometry } (non-indexed position + normal, both sides of the car).
 */
export function skin(sk, surf, opts = {}) {
  const zs = skinRings(sk, opts), R = zs.length, cols = [], start = []; let C = 0;
  for (let k = 0; k < sk.K - 1; k++) { start.push(C); C += sk.n[k] + 1; cols.push(sk.n[k]); }
  const P = new Float32Array(R * C * 3), N = new Float32Array(R * C * 3), o = [0, 0], e = 1e-3;
  for (let i = 0; i < R; i++) {
    const S = sk.section(zs[i]);
    for (let k = 0; k < sk.K - 1; k++) for (let j = 0; j <= cols[k]; j++) {
      const q = (i * C + start[k] + j) * 3, t = j / cols[k]; sk.at(S, k, t, o); P[q] = o[0]; P[q + 1] = o[1]; P[q + 2] = zs[i];
      // the tangent across the section, taken inside the strip (so a crease keeps two normals)
      const ta = Math.max(0, t - e), tb = Math.min(1, t + e); sk.at(S, k, ta, o); const ax = o[0], ay = o[1]; sk.at(S, k, tb, o); N[q] = o[0] - ax; N[q + 1] = o[1] - ay;
    }
  }
  const du = new Vector3(), dz = new Vector3(), nn = new Vector3();
  for (let i = 0; i < R; i++) for (let c = 0; c < C; c++) {
    const q = (i * C + c) * 3, a = (Math.max(0, i - 1) * C + c) * 3, b = (Math.min(R - 1, i + 1) * C + c) * 3;
    du.set(N[q], N[q + 1], 0); dz.set(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
    if (du.lengthSq() < 1e-14) du.set(0, -1, 0);                    // a strip folded onto the arch edge: it faces outward
    nn.crossVectors(dz, du); if (nn.lengthSq() < 1e-16) nn.set(1, 0, 0); nn.normalize();
    if (c === 0) { nn.x = 0; nn.normalize(); }                      // the centre line has no sideways lean
    N[q] = nn.x; N[q + 1] = nn.y; N[q + 2] = nn.z;
  }
  const bins = {}, A = new Vector3(), B = new Vector3(), Cc = new Vector3();
  const tri = (bin, a, b, c, dep = 0) => {
    A.fromArray(P, a * 3); B.fromArray(P, b * 3); Cc.fromArray(P, c * 3);
    if (B.sub(A).cross(Cc.sub(A)).lengthSq() < 1e-14) return;
    for (const v of [a, b, c]) { bin.p.push(P[v * 3] - dep * N[v * 3], P[v * 3 + 1] - dep * N[v * 3 + 1], P[v * 3 + 2] - dep * N[v * 3 + 2]); bin.n.push(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]); }
  };
  // recesses: `opts.inset(name)` is how far a surface sits below the skin. The rim of every recess gets a wall (surface `opts.wall`).
  const inset = opts.inset || (() => 0), edges = new Map(), key = (v) => `${Math.round(P[v * 3] * 1e4)},${Math.round(P[v * 3 + 1] * 1e4)},${Math.round(P[v * 3 + 2] * 1e4)}`;
  const edge = (a, b, dep, q) => {
    const ka = key(a), kb = key(b); if (ka === kb) return; const id = dep + '|' + (ka < kb ? ka + '|' + kb : kb + '|' + ka), e = edges.get(id);
    if (e) e.n++; else edges.set(id, { a, b, dep, q, n: 1 });
  };
  for (let i = 0; i < R - 1; i++) for (let k = 0; k < sk.K - 1; k++) {
    const name = surf(k, (zs[i] + zs[i + 1]) / 2); if (name == null) continue;
    const bin = bins[name] || (bins[name] = { p: [], n: [] });
    const dep = inset(name);
    for (let j = 0; j < cols[k]; j++) {
      const a = i * C + start[k] + j, b = a + 1, c = a + C, d = c + 1; tri(bin, a, b, c, dep); tri(bin, b, d, c, dep);
      if (dep > 0) { const q = [a, b, c, d]; edge(a, b, dep, q); edge(b, d, dep, q); edge(d, c, dep, q); edge(c, a, dep, q); }
    }
  }
  if (edges.size) {
    const wall = bins[opts.wall ?? 'wall'] || (bins[opts.wall ?? 'wall'] = { p: [], n: [] }), M = new Vector3(), nn2 = new Vector3(), a2 = new Vector3(), b2 = new Vector3();
    for (const e of edges.values()) {
      if (e.n !== 1) continue;
      A.fromArray(P, e.a * 3); B.fromArray(P, e.b * 3); if (Math.abs(A.x) < 1e-6 && Math.abs(B.x) < 1e-6) continue;      // the mirror plane is not a rim
      a2.set(A.x - e.dep * N[e.a * 3], A.y - e.dep * N[e.a * 3 + 1], A.z - e.dep * N[e.a * 3 + 2]); b2.set(B.x - e.dep * N[e.b * 3], B.y - e.dep * N[e.b * 3 + 1], B.z - e.dep * N[e.b * 3 + 2]);
      M.set(0, 0, 0); for (const v of e.q) { M.x += P[v * 3] / 4; M.y += P[v * 3 + 1] / 4; M.z += P[v * 3 + 2] / 4; }
      nn2.copy(B).sub(A).cross(Cc.copy(a2).sub(A)); if (nn2.lengthSq() < 1e-16) continue; nn2.normalize();
      if (nn2.dot(M.sub(A)) < 0) nn2.negate();                                                                              // the wall faces into its recess
      for (const v of [A, B, a2, B, b2, a2]) { wall.p.push(v.x, v.y, v.z); wall.n.push(nn2.x, nn2.y, nn2.z); }
    }
  }
  const out = {};
  for (const name of Object.keys(bins)) {
    const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(bins[name].p), 3)); g.setAttribute('normal', new BufferAttribute(new Float32Array(bins[name].n), 3));
    fixWinding(g); out[name] = merge([g, mirrorX(g)]);
  }
  return out;
}

/** A flat cap over the whole section at z (both sides), facing nz = -1 (nose) or +1 (tail). `floor` closes it along the bottom. */
export function skinCap(sk, z, nz, floor) {
  const S = sk.section(z), pts = [], o = [0, 0];
  for (let k = 0; k < sk.K - 1; k++) for (let j = 0; j < sk.n[k]; j++) { sk.at(S, k, j / sk.n[k], o); pts.push([o[0], o[1]]); }
  pts.push(S[sk.K - 1].slice()); pts.push([0, floor ?? S[sk.K - 1][1]]);
  const cy = (pts[0][1] + pts[pts.length - 1][1]) / 2, p = [], n = [];
  for (let i = 0; i < pts.length - 1; i++) for (const s of [1, -1]) {
    const a = pts[i], b = pts[i + 1], flip = (s > 0) === (nz > 0);
    const v = flip ? [[0, cy], b, a] : [[0, cy], a, b];
    for (const q of v) { p.push(s * q[0], q[1], z); n.push(0, 0, nz); }
  }
  const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(p), 3)); g.setAttribute('normal', new BufferAttribute(new Float32Array(n), 3));
  return fixWinding(g);
}

/** Position and outward normal on the skin (right side) at (z, strip, t): for seating lamps and strips. */
export function skinPoint(sk, z, k, t) {
  const e = 2e-3, p = sk.point(z, k, t), a = sk.point(z, k, Math.max(0, t - e)), b = sk.point(z, k, Math.min(1, t + e)), c = sk.point(z - e, k, t), d = sk.point(z + e, k, t);
  return { p, n: d.sub(c).cross(b.sub(a)).normalize() };
}
/** A polyline lying on the skin: [[z, strip, t], ...] -> [[x, y, z], ...], lifted along the normal; `side` -1 mirrors it. */
export function skinPath(sk, path, lift = 0.004, side = 1) { return path.map(([z, k, t]) => { const { p, n } = skinPoint(sk, z, k, t); return [side * (p.x + n.x * lift), p.y + n.y * lift, p.z + n.z * lift]; }); }
