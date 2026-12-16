// Geometry helpers for the car parts. Pure three.js, no DOM: everything here also runs in Node.
// Every helper returns a NON-INDEXED BufferGeometry with `position` and `normal` only, in metres.
// Car space: +X right, +Y up, -Z is the nose (the ShipModel convention of contract set 3).
import { BufferGeometry, BufferAttribute, Vector2, Vector3, Matrix4, Quaternion, Shape, ExtrudeGeometry, LatheGeometry, CylinderGeometry, TorusGeometry, BoxGeometry } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const _m = new Matrix4(), _q = new Quaternion(), _v = new Vector3(), _u = new Vector3(0, 1, 0);

/** Strip a geometry down to non-indexed position + normal. Disposes the source when it had to be converted. */
export function plain(g) {
  const p = g.index ? g.toNonIndexed() : g;
  if (p !== g) g.dispose();
  for (const k of Object.keys(p.attributes)) if (k !== 'position' && k !== 'normal') p.deleteAttribute(k);
  p.morphAttributes = {};
  return p;
}
export function merge(parts) { const list = parts.filter(Boolean); const g = mergeGeometries(list); for (const p of list) p.dispose(); return g; }
export const move = (g, x = 0, y = 0, z = 0) => g.translate(x, y, z);
export function xform(g, { pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  if (scale[0] !== 1 || scale[1] !== 1 || scale[2] !== 1) g.scale(scale[0], scale[1], scale[2]);
  if (rot[0]) g.rotateX(rot[0]); if (rot[1]) g.rotateY(rot[1]); if (rot[2]) g.rotateZ(rot[2]);
  return g.translate(pos[0], pos[1], pos[2]);
}
/** Mirror in the plane x = 0 (returns a new geometry; the winding is repaired). */
export function mirrorX(g) {
  const out = g.clone(), p = out.attributes.position.array, n = out.attributes.normal.array;
  for (let i = 0; i < p.length; i += 3) { p[i] = -p[i]; n[i] = -n[i]; }
  for (let i = 0; i < p.length; i += 9) for (const a of [p, n]) for (let k = 0; k < 3; k++) { const t = a[i + 3 + k]; a[i + 3 + k] = a[i + 6 + k]; a[i + 6 + k] = t; }
  return out;
}
/** Both sides: the geometry and its mirror image, merged. */
export const both = (g) => merge([g, mirrorX(g)]);

/** Monotone cubic interpolation (Fritsch-Carlson): passes through every point and never overshoots. */
export function pchip(xs, ys) {
  const n = xs.length, h = [], d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) { h[i] = xs[i + 1] - xs[i]; d[i] = (ys[i + 1] - ys[i]) / h[i]; }
  if (n === 2) m[0] = m[1] = d[0];
  else {
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : 3 * (h[i - 1] + h[i]) / ((2 * h[i] + h[i - 1]) / d[i - 1] + (h[i] + 2 * h[i - 1]) / d[i]);
  }
  return (x) => {
    let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
    const t = Math.min(1, Math.max(0, (x - xs[i]) / h[i])), t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1];
  };
}

const LOFT_DEFAULT = { x: 0, f: 0.5, pt: 2.5, pb: 4 };
/** The interpolated section of a loft at z: { w, y0, y1, x, f, pt, pb }. */
export function loftSection(stations) {
  const zs = stations.map((s) => s.z), fn = {};
  for (const k of ['w', 'y0', 'y1', 'x', 'f', 'pt', 'pb']) fn[k] = pchip(zs, stations.map((s) => s[k] ?? LOFT_DEFAULT[k]));
  return (z) => ({ w: fn.w(z), y0: fn.y0(z), y1: fn.y1(z), x: fn.x(z), f: fn.f(z), pt: fn.pt(z), pb: fn.pb(z) });
}
/** A point of a section. theta 0 is +X, PI/2 is the top. Superellipse halves: exponent pt above the waist, pb below. */
export function sectionPoint(sec, theta, out = new Vector3(), z = 0) {
  const c = Math.cos(theta), s = Math.sin(theta), e = s >= 0 ? sec.pt : sec.pb;
  const m = Math.pow(Math.pow(Math.abs(c), e) + Math.pow(Math.abs(s), e), -1 / e);
  const yw = sec.y0 + sec.f * (sec.y1 - sec.y0), hh = s >= 0 ? sec.y1 - yw : yw - sec.y0;
  return out.set(sec.x + sec.w * c * m, yw + hh * s * m, z);
}
/**
 * A lofted body along Z. stations: [{ z, w, y0, y1, x = 0, f = 0.5, pt = 2.5, pb = 4 }] sorted by z:
 * half width, floor, roof, centre offset, waist height as a fraction, corner exponents of the upper and lower half.
 */
export function loft(stations, { ds = 0.08, sides = 28, capStart = true, capEnd = true } = {}) {
  const sec = loftSection(stations), zs = [];
  for (let i = 0; i < stations.length - 1; i++) { const a = stations[i].z, b = stations[i + 1].z, n = Math.max(1, Math.round((b - a) / ds)); for (let j = 0; j < n; j++) zs.push(a + (b - a) * j / n); }
  zs.push(stations[stations.length - 1].z);
  const pos = [], idx = [], p = new Vector3();
  for (const z of zs) { const s = sec(z); for (let k = 0; k < sides; k++) { sectionPoint(s, (k / sides) * Math.PI * 2, p, z); pos.push(p.x, p.y, p.z); } }
  for (let i = 0; i < zs.length - 1; i++) for (let k = 0; k < sides; k++) { const a = i * sides + k, b = i * sides + (k + 1) % sides, c = a + sides, d = b + sides; idx.push(a, b, c, b, d, c); }   // outward: rings run counter-clockwise seen from +Z
  const body = new BufferGeometry(); body.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3)); body.setIndex(idx); body.computeVertexNormals();
  const parts = [plain(body)];
  const cap = (z, nz) => {
    const s = sec(z); if (s.w < 0.012) return;
    const cp = [], cn = [], yw = s.y0 + s.f * (s.y1 - s.y0), a = new Vector3(), b = new Vector3();
    for (let k = 0; k < sides; k++) {
      sectionPoint(s, (k / sides) * Math.PI * 2, a, z); sectionPoint(s, ((k + 1) / sides) * Math.PI * 2, b, z);
      if (nz < 0) cp.push(s.x, yw, z, b.x, b.y, b.z, a.x, a.y, a.z); else cp.push(s.x, yw, z, a.x, a.y, a.z, b.x, b.y, b.z);
      for (let j = 0; j < 3; j++) cn.push(0, 0, nz);
    }
    const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(cp), 3)); g.setAttribute('normal', new BufferAttribute(new Float32Array(cn), 3)); parts.push(g);
  };
  if (capStart) cap(zs[0], -1); if (capEnd) cap(zs[zs.length - 1], 1);
  return merge(parts);
}
/** Position and outward normal on a loft at (z, theta): for placing lamps and strips on a body. */
export function loftPoint(stations, z, theta) {
  const sec = loftSection(stations), e = 1e-3, p = sectionPoint(sec(z), theta, new Vector3(), z);
  const dt = sectionPoint(sec(z), theta + e, new Vector3(), z).sub(p), dz = sectionPoint(sec(z + e), theta, new Vector3(), z + e).sub(p);
  return { p, n: dz.cross(dt).normalize().negate() };
}

/** A box with rounded edges. r is the edge radius. */
export function rbox(w, h, d, r = 0.012, seg = 2) { return plain(new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2, h / 2, d / 2))); }
/** A plain box (12 triangles) for small repeated details. */
export function box(w, h, d) { return plain(new BoxGeometry(w, h, d)); }
/** A cylinder between two points. */
export function rod(a, b, r = 0.012, sides = 8) {
  const A = new Vector3(...a), B = new Vector3(...b), len = A.distanceTo(B), g = new CylinderGeometry(r, r, len, sides, 1);
  _q.setFromUnitVectors(_u, _v.copy(B).sub(A).normalize()); g.applyQuaternion(_q); g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
  return plain(g);
}
/** A round tube through points (straight segments, for thin light strips and hoops). */
export function tube(points, r = 0.008, sides = 6) { const parts = []; for (let i = 0; i < points.length - 1; i++) parts.push(rod(points[i], points[i + 1], r, sides)); return merge(parts); }

function extrude(pts, depth, bevel) {
  const shape = new Shape(pts.map(([u, v]) => new Vector2(u, v)));
  return new ExtrudeGeometry(shape, { depth, steps: 1, curveSegments: 4, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2 });
}
/** A plate standing in the YZ plane (fins, end plates, strakes, pylons). pts are [z, y]; thickness along X, centred on x. */
export function plateYZ(pts, thickness, x = 0, bevel = 0.004) {
  const g = extrude(pts.map(([z, y]) => [-z, y]), thickness - 2 * bevel, bevel);
  _m.set(0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1); g.applyMatrix4(_m);           // u -> -z, v -> y, depth -> x
  return plain(g).translate(x - thickness / 2 + bevel, 0, 0);
}
/** A plate lying in the XZ plane (floors, splitters). pts are [x, z]; thickness upward from y. */
export function plateXZ(pts, thickness, y = 0, bevel = 0.004) {
  const g = extrude(pts.map(([x, z]) => [x, -z]), thickness - 2 * bevel, bevel);
  _m.set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1); g.applyMatrix4(_m);           // u -> x, v -> -z, depth -> y
  return plain(g).translate(0, y + bevel, 0);
}
/** A plate standing in the XY plane (tail and nose panels). pts are [x, y]; thickness toward +Z from z. */
export function plateXY(pts, thickness, z = 0, bevel = 0.004) { return plain(extrude(pts, thickness - 2 * bevel, bevel)).translate(0, 0, z + bevel); }
/** Airfoil outline as [z, y] points: leading edge at the origin, chord toward +Z. camber < 0 is an inverted (downforce) section. */
export function airfoil(chord, thick = 0.12, camber = -0.06, n = 12) {
  const up = [], lo = [];
  for (let i = 0; i <= n; i++) {
    const x = 0.5 * (1 - Math.cos(Math.PI * i / n)), yt = 5 * thick * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4), yc = camber * 4 * x * (1 - x);
    up.push([x * chord, (yc + yt) * chord]); lo.push([x * chord, (yc - yt) * chord]);
  }
  return up.concat(lo.reverse().slice(1, -1));
}
/** A wing element across X: an airfoil of `span`, pitched by `aoa` radians (nose down for positive values), leading edge at (y, z). */
export function wingElement(span, chord, { thick = 0.12, camber = -0.06, aoa = 0, y = 0, z = 0, x = 0 } = {}) {
  const c = Math.cos(aoa), s = Math.sin(aoa);
  const pts = airfoil(chord, thick, camber).map(([pz, py]) => [pz * c - py * s, py * c + pz * s]);
  return plateYZ(pts, span, x, 0).translate(0, y, z);
}
/** A body of revolution. profile is [radius, along]; axis 'x' (wheels) or 'z' (nozzles). */
export function lathe(profile, axis = 'z', seg = 28) {
  const g = new LatheGeometry(profile.map(([r, a]) => new Vector2(Math.max(r, 0), a)), seg);
  // make the solid face outward whatever the direction of the profile: test the normal at the largest radius
  const P = g.attributes.position, Nn = g.attributes.normal; let im = 0, rm = -1;
  for (let i = 0; i < P.count; i++) { const r = Math.hypot(P.getX(i), P.getZ(i)); if (r > rm) { rm = r; im = i; } }
  const inward = P.getX(im) * Nn.getX(im) + P.getZ(im) * Nn.getZ(im) < 0;
  if (axis === 'x') g.rotateZ(-Math.PI / 2); else if (axis === 'z') g.rotateX(Math.PI / 2);
  const out = plain(g);
  if (inward) { const p = out.attributes.position.array, n = out.attributes.normal.array; for (let i = 0; i < n.length; i++) n[i] = -n[i]; for (let i = 0; i < p.length; i += 9) for (const a of [p, n]) for (let k = 0; k < 3; k++) { const t = a[i + 3 + k]; a[i + 3 + k] = a[i + 6 + k]; a[i + 6 + k] = t; } }
  return out;
}
/** A flat ring (disc with a hole) facing +X at x: lamp rings and brake discs. */
export function ringX(r0, r1, x = 0, seg = 32, thickness = 0.006) { return lathe([[r0, -thickness / 2], [r1, -thickness / 2], [r1, thickness / 2], [r0, thickness / 2], [r0, -thickness / 2]], 'x', seg).translate(x, 0, 0); }
/** A thin torus around the X axis. */
export function torusX(R, r, x = 0, seg = 40, sides = 6) { return plain(new TorusGeometry(R, r, sides, seg).rotateY(Math.PI / 2)).translate(x, 0, 0); }

/**
 * Sweep a closed outline around the X axis from angle a0 to a1 (radians, 0 = straight up, positive toward +Z):
 * fenders and arch liners. outline is [x, radius] points in order; smooth shades across the outline.
 */
export function sweepX(outline, a0, a1, seg = 16, smooth = true) {
  const n = outline.length, pos = [], nor = [];
  const edgeN = outline.map((p, j) => { const q = outline[(j + 1) % n], dx = q[0] - p[0], dr = q[1] - p[1], l = Math.hypot(dx, dr) || 1; return [-dr / l, dx / l]; });   // outward for a clockwise outline in (x right, radius up)
  const vertN = outline.map((_, j) => { const a = edgeN[(j + n - 1) % n], b = edgeN[j], x = a[0] + b[0], r = a[1] + b[1], l = Math.hypot(x, r) || 1; return [x / l, r / l]; });
  const at = (p, ang) => [p[0], p[1] * Math.cos(ang), p[1] * Math.sin(ang)], nat = (nn, ang) => [nn[0], nn[1] * Math.cos(ang), nn[1] * Math.sin(ang)];
  for (let i = 0; i < seg; i++) {
    const t0 = a0 + (a1 - a0) * i / seg, t1 = a0 + (a1 - a0) * (i + 1) / seg;
    for (let j = 0; j < n; j++) {
      const p = outline[j], q = outline[(j + 1) % n], np = smooth ? vertN[j] : edgeN[j], nq = smooth ? vertN[(j + 1) % n] : edgeN[j];
      const A = at(p, t0), B = at(q, t0), C = at(p, t1), D = at(q, t1), nA = nat(np, t0), nB = nat(nq, t0), nC = nat(np, t1), nD = nat(nq, t1);
      pos.push(...A, ...B, ...C, ...B, ...D, ...C); nor.push(...nA, ...nB, ...nC, ...nB, ...nD, ...nC);
    }
  }
  // end caps (fans around the outline centroid)
  const cx = outline.reduce((s, p) => s + p[0], 0) / n, cr = outline.reduce((s, p) => s + p[1], 0) / n;
  for (const [ang, sgn] of [[a0, -1], [a1, 1]]) for (let j = 0; j < n; j++) {
    const p = outline[j], q = outline[(j + 1) % n], O = at([cx, cr], ang), A = at(p, ang), B = at(q, ang), nn = [0, -Math.sin(ang) * sgn, Math.cos(ang) * sgn];
    if (sgn > 0) pos.push(...O, ...A, ...B); else pos.push(...O, ...B, ...A);
    nor.push(...nn, ...nn, ...nn);
  }
  const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3)); g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  fixWinding(g);
  return g;
}
/** Make every triangle's winding agree with its vertex normals (used by the hand-built sweeps). */
export function fixWinding(g) {
  const p = g.attributes.position.array, n = g.attributes.normal.array, a = new Vector3(), b = new Vector3(), c = new Vector3(), fn = new Vector3();
  for (let i = 0; i < p.length; i += 9) {
    a.fromArray(p, i); b.fromArray(p, i + 3); c.fromArray(p, i + 6); fn.copy(b).sub(a).cross(c.sub(a));
    if (fn.x * (n[i] + n[i + 3] + n[i + 6]) + fn.y * (n[i + 1] + n[i + 4] + n[i + 7]) + fn.z * (n[i + 2] + n[i + 5] + n[i + 8]) < 0) for (const arr of [p, n]) for (let k = 0; k < 3; k++) { const t = arr[i + 3 + k]; arr[i + 3 + k] = arr[i + 6 + k]; arr[i + 6 + k] = t; }
  }
  return g;
}
export const triangles = (g) => g.attributes.position.count / 3;
/** Largest |x|, the y range and the z range of a geometry: for the envelope test. */
export function extent(g) { g.computeBoundingBox(); const b = g.boundingBox; return { x: Math.max(Math.abs(b.min.x), Math.abs(b.max.x)), y0: b.min.y, y1: b.max.y, z0: b.min.z, z1: b.max.z }; }
