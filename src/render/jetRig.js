// src/render/jetRig.js — the jet (Stage 4 prompt 8.1): a painted metal airframe with a variable-sweep wing, gimbaled nozzles,
// a dorsal air-brake and two navigation lights. No strips, no outlines, no underglow: the flames, the nozzle rims, a thin
// band on each fin and the two navigation lights are its only emitters.
//
// JET                                   every number of the model
// createJetKit({ quality })             geometries and recycled materials, built once per detail level and session
// buildJetModel(kit, request)           -> ShipModel { root, update(cue, dt), tips, eye, flames, info, dispose(), … }
// jetStandIns(quality)                  the same jet as the four parts of the jet part standard (contract set 11):
//                                       what garage/jetAssembler.js draws; buildJetModel stays the rig's own fallback
//
// Local axes are the car's: +X right, +Y up, -Z forward; the origin is the centre of the jet's body box, the point the
// engine calls (x, y). Nothing in update allocates.
import { Group, Mesh, ShaderMaterial, AdditiveBlending, Color, Vector3, BufferAttribute, BufferGeometry, CircleGeometry, SphereGeometry, CylinderGeometry, DataTexture, RGBAFormat, NoColorSpace, RepeatWrapping, ClampToEdgeWrapping, LinearMipmapLinearFilter, LinearFilter } from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createCarMaterial, createGhostMaterial, setLivery, tag, CAR_GLOW } from '../garage/carMaterial.js';
import { FLAME_VERT, FLAME_FRAG } from '../garage/carAssembler.js';
import { NAV_LAMP } from '../garage/jetStandard.js';
import { plain, merge, mirrorX, pchip, loft, rbox, plateXZ, plateYZ, lathe, fixWinding } from '../garage/carGeo.js';
import { makeLayers, paint, normalFromHeight } from './proceduralTextures.js';
import { GLOW, RENDER_ORDER, glowColor } from './glow.js';

const DEG = Math.PI / 180;

export const JET = Object.freeze({
  // fuselage stations: z, half width a, half height b, centre height c (superellipse exponent EXP)
  STATIONS: Object.freeze({ z: [-2.90, -2.30, -1.50, -0.70, 0.20, 1.30, 2.20, 2.50], a: [0.02, 0.22, 0.42, 0.55, 0.78, 0.92, 0.86, 0.80], b: [0.02, 0.17, 0.30, 0.38, 0.36, 0.34, 0.30, 0.26], c: [-0.02, 0.00, 0.04, 0.06, 0.02, 0.00, 0.00, 0.00] }),
  EXP: 2.6, NOSE: -2.90, TAIL: 2.50, BODY_END: 2.42,          // the body ends at 2.42; the nozzles stand 8 cm out of it
  NACELLE: Object.freeze({ r: 0.34, x: 0.46, tunnel: 0.20, z0: 0.20, z1: 1.30 }),
  INTAKE: Object.freeze({ z: -0.10, x: 0.62, w: 0.34, h: 0.30, depth: 0.60, rake: 20 * DEG }),
  CANOPY: Object.freeze({ z0: -1.75, z1: -0.35, half: 0.36, top: 0.62, zTop: -0.95, bow: -1.20 }),
  EYE: Object.freeze([0, 0.40, -0.95]),
  GLOVE: Object.freeze({ x0: 0.45, xRoot: 0.70, x1: 1.15, le: -0.60, te: 2.10, t: 0.10, y: -0.05 }),
  // the outer panel: planform at rest (right side), thickness 0.10 at the glove falling to 0.03 at the tip, 3 cm under the glove
  PANEL: Object.freeze({ x0: 0.85, tip: 2.40, tipLE: 1.20, tipTE: 1.85, t0: 0.10, t1: 0.03, y: -0.08 }),
  PIVOT: Object.freeze([0.90, 0.90]),                         // (x, z): see the note on buildJetModel
  SWEEP_MAX: 28 * DEG, SWEEP_RATE: 70 * DEG,
  FIN: Object.freeze({ x: 0.62, y: 0.30, z0: 1.45, z1: 2.35, tipChord: 0.40, height: 0.66, cant: 12 * DEG, t: 0.06, band: 0.12, bandAt: 0.42 }),
  NOZZLE: Object.freeze({ x: 0.46, y: 0, exit: 2.50, r0: 0.24, r1: 0.19, len: 0.38, rim: 0.02 }),
  NOZ_PITCH: 12 * DEG, NOZ_ROLL: 8 * DEG, NOZ_MAX: 16 * DEG, NOZ_LAMBDA: 14,
  ROLL_SPIN: 6,                                                // rad/s of roll rate above which the model is in a barrel roll
  FLAME: Object.freeze({ base: 0.9, throttle: 1.6, boost: 1.2, lambda: 12, r: 0.18 }),
  AIRBRAKE: Object.freeze({ z0: 0.40, z1: 1.30, w: 0.50, t: 0.03, open: 50 * DEG, lambda: 10 }),
  NAV: Object.freeze({ r: 0.04 }),
  LAMP: Object.freeze({ nav: GLOW.shipLight / 3, band: 0.16 }),  // the rims and fin bands share one lamp: a colour that reads in shade, not a light
  FLAME_WHITE: 0.55,                                           // the plume is the racer's colour mixed this far toward a hot white
  LIMP_HZ: 5,
  LIVERY: Object.freeze({ secondary: 0x2a2d33, metalness: 0.55, roughness: 0.38 }),
  MAP: 512,
  QUALITY: Object.freeze({ high: { ds: 0.085, sides: 32, nozzle: 20, sphere: 8, map: true }, low: { ds: 0.17, sides: 16, nozzle: 12, sphere: 4, map: false } }),
  BUDGET: Object.freeze({ high: { triangles: 9000, meshes: 10 }, low: { triangles: 3500, meshes: 8 } }),
});

// --------------------------------------------------------------------------------------------------------- surfaces
const S = Object.freeze({
  paint: { paint: 1 }, antiGlare: { color: 0x1b1d21, metal: 0.2, rough: 0.7 },
  steel: { color: 0x3a3d42, metal: 1.0, rough: 0.38 }, burnt: { color: 0x2a2622, metal: 1.0, rough: 0.5 },
  glass: { color: 0x05070a, metal: 0.0, rough: 0.04 }, black: { color: 0x020203, metal: 0.0, rough: 0.95 },
  navL: { color: 0x100404, rough: 0.3, lamp: 1 }, navR: { color: 0x041004, rough: 0.3, lamp: 2 }, band: { color: 0x0a0a0a, rough: 0.4, lamp: 3 },
});
// uv regions of the panel map: fuselage v in [0, 0.6), wings v in [0.62, 0.95], flat (no lines) at FLAT
const FLAT = [0.99, 0.99];
const V_BODY = 0.6, V_WING0 = 0.62, V_WING1 = 0.95;
const wingUV = (x, z) => [(z + 0.7) / 3.2, V_WING0 + (V_WING1 - V_WING0) * Math.min(1, Math.max(0, (Math.abs(x) - 0.4) / 2.1))];

/** Set a uv attribute on a non-indexed geometry from its positions. */
function uvBy(g, fn) {
  const p = g.attributes.position.array, n = p.length / 3, uv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { const r = fn(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]); uv[i * 2] = r[0]; uv[i * 2 + 1] = r[1]; }
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  return g;
}
const flatUV = (g) => uvBy(g, () => FLAT);
/** A surface-tagged part: plain (position, normal), a uv set and the two surface attributes. */
const part = (g, surf, uvFn = null) => tag(uvFn ? uvBy(plain(g), uvFn) : flatUV(plain(g)), surf);
/** Merge tagged parts into ONE indexed geometry and dispose the sources. */
function fuse(list) {
  const merged = mergeGeometries(list), out = mergeVertices(merged, 1e-4);
  merged.dispose(); for (const g of list) g.dispose();
  return out;
}

// --------------------------------------------------------------------------------------------------------- fuselage
const ST = JET.STATIONS, NA = JET.NACELLE;
const fa = pchip(ST.z, ST.a), fb = pchip(ST.z, ST.b), fc = pchip(ST.z, ST.c);
const smooth = (e0, e1, v) => { const u = Math.min(1, Math.max(0, (v - e0) / (e1 - e0))); return u * u * (3 - 2 * u); };

/** Distance along the ray (cos t, sin t) from the origin to the far boundary of two nacelle circles joined by a tunnel. */
function nacelleRay(c, s) {
  let t = Math.min(NA.x / Math.max(Math.abs(c), 1e-9), NA.tunnel / Math.max(Math.abs(s), 1e-9));     // the tunnel box
  for (const cx of [-NA.x, NA.x]) {
    const bq = c * cx, disc = bq * bq - (cx * cx - NA.r * NA.r);
    if (disc >= 0) t = Math.max(t, bq + Math.sqrt(disc));
  }
  return t;
}
/**
 * A point of the fuselage section at z, angle theta (0 = +X, PI/2 = top): a superellipse that blends into two engine
 * nacelles over NACELLE.z0..z1, scaled to the station's half width and height.
 */
export function fuselagePoint(z, theta, out = [0, 0]) {
  const a = fa(z), b = fb(z), cc = fc(z), c = Math.cos(theta), s = Math.sin(theta), e = JET.EXP;
  const m = Math.pow(Math.pow(Math.abs(c), e) + Math.pow(Math.abs(s), e), -1 / e);
  let x = a * c * m, y = b * s * m;
  const w = smooth(NA.z0, NA.z1, z);
  if (w > 0) { const t = nacelleRay(c, s), wx = a / (NA.x + NA.r), wy = b / NA.r; x += w * (t * c * wx - x); y += w * (t * s * wy - y); }
  out[0] = x; out[1] = cc + y; return out;
}

function fuselage(q) {
  const sides = q.sides, z0 = JET.NOSE, z1 = JET.BODY_END, n = Math.max(8, Math.ceil((z1 - z0) / q.ds));
  const pos = [], idx = [], uv = [], pt = [0, 0];
  // rings from the belly (theta = -PI/2) round to the belly again: the uv seam is on the underside
  for (let i = 0; i <= n; i++) {
    const u = i / n, z = z0 + (z1 - z0) * (1 - Math.cos(Math.PI * u)) / 2 * 0.25 + (z1 - z0) * u * 0.75;   // denser at the nose
    for (let k = 0; k <= sides; k++) { const th = -Math.PI / 2 + (k / sides) * Math.PI * 2; fuselagePoint(z, th, pt); pos.push(pt[0], pt[1], z); uv.push((z - z0) / (JET.TAIL - z0), (k / sides) * V_BODY); }
  }
  const R = sides + 1;
  for (let i = 0; i < n; i++) for (let k = 0; k < sides; k++) { const a = i * R + k, b = a + 1, c = a + R, d = b + R; idx.push(a, c, b, b, c, d); }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3)); g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2)); g.setIndex(idx);
  g.computeVertexNormals();
  const nr = g.attributes.normal.array;                                   // weld the seam's normals
  for (let i = 0; i <= n; i++) { const a = i * R * 3, b = (i * R + sides) * 3, x = nr[a] + nr[b], y = nr[a + 1] + nr[b + 1], z = nr[a + 2] + nr[b + 2], l = Math.hypot(x, y, z) || 1; nr[a] = nr[b] = x / l; nr[a + 1] = nr[b + 1] = y / l; nr[a + 2] = nr[b + 2] = z / l; }
  fixOutward(g);
  const body = g.toNonIndexed(); g.dispose();
  const parts = [tag(body, S.paint), antiGlare(q)];
  // the engine face behind the nozzles: a flat dark cap
  const cap = [], cn = [], a = [0, 0], b = [0, 0];
  for (let k = 0; k < sides; k++) {
    fuselagePoint(z1, (k / sides) * Math.PI * 2, a); fuselagePoint(z1, ((k + 1) / sides) * Math.PI * 2, b);
    cap.push(0, fc(z1), z1, a[0], a[1], z1, b[0], b[1], z1); cn.push(0, 0, 1, 0, 0, 1, 0, 0, 1);
  }
  const cg = new BufferGeometry(); cg.setAttribute('position', new BufferAttribute(new Float32Array(cap), 3)); cg.setAttribute('normal', new BufferAttribute(new Float32Array(cn), 3));
  parts.push(tag(flatUV(fixWinding(cg)), S.burnt));
  return parts;
}
/** The anti-glare panel ahead of the canopy: a thin dark skin 4 mm over the top of the nose, with clean edges. */
function antiGlare(q) {
  const z0 = -2.30, z1 = JET.CANOPY.z0 + 0.04, half = 38 * DEG, nz = Math.max(4, Math.round((z1 - z0) / q.ds)), nt = Math.max(4, q.sides >> 2);
  const pos = [], idx = [], pt = [0, 0];
  for (let i = 0; i <= nz; i++) {
    const z = z0 + (z1 - z0) * i / nz, w = half * (0.55 + 0.45 * i / nz);              // narrow at the front, as wide as the canopy behind
    for (let k = 0; k <= nt; k++) {
      fuselagePoint(z, Math.PI / 2 - w + 2 * w * k / nt, pt);
      const dy = pt[1] - fc(z), r = Math.hypot(pt[0], dy) || 1, k2 = 1 + 0.004 / r;
      pos.push(pt[0] * k2, fc(z) + dy * k2, z);
    }
  }
  const R = nt + 1;
  for (let i = 0; i < nz; i++) for (let k = 0; k < nt; k++) { const a = i * R + k, b = a + 1, c = a + R, d = b + R; idx.push(a, b, c, b, d, c); }
  const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3)); g.setIndex(idx); g.computeVertexNormals();
  const out = g.toNonIndexed(); g.dispose();
  const n = out.attributes.normal.array; let up = 0; for (let i = 1; i < n.length; i += 3) up += n[i];
  if (up < 0) { mirrorWinding(out); }
  return tag(flatUV(out), S.antiGlare);
}
/** Reverse the winding and the normals of a non-indexed geometry. */
function mirrorWinding(g) {
  const p = g.attributes.position.array, n = g.attributes.normal.array;
  for (let i = 0; i < n.length; i++) n[i] = -n[i];
  for (let i = 0; i < p.length; i += 9) for (const a of [p, n]) for (let k = 0; k < 3; k++) { const t = a[i + 3 + k]; a[i + 3 + k] = a[i + 6 + k]; a[i + 6 + k] = t; }
  return g;
}
/** Flip the winding of an indexed geometry if its faces point inward (checked by the signed volume). */
function fixOutward(g) {
  const p = g.attributes.position.array, ix = g.index.array; let v = 0;
  for (let i = 0; i < ix.length; i += 3) { const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3; v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]); }
  if (v < 0) { for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; } const n = g.attributes.normal.array; for (let i = 0; i < n.length; i++) n[i] = -n[i]; }
  return g;
}

// --------------------------------------------------------------------------------------------------------- the rest of the airframe
const CA = JET.CANOPY;
function canopy(q, glassSurf = S.glass) {
  // a glass bubble standing on the spine; its floor is buried in the body
  const top = pchip([CA.z0, -1.40, CA.zTop, -0.60, CA.z1], [0.31, 0.53, CA.top, 0.56, 0.42]);
  const half = pchip([CA.z0, -1.40, CA.zTop, -0.60, CA.z1], [0.06, 0.30, CA.half, 0.30, 0.08]);
  const zs = [CA.z0, -1.55, -1.40, -1.20, CA.zTop, -0.75, -0.60, -0.45, CA.z1];
  const st = zs.map((z) => ({ z, w: half(z), y0: 0.14, y1: top(z), f: 0.15, pt: 2.2, pb: 2.0 }));   // the lower part is buried in the spine
  const glass = part(loft(st, { ds: q.ds, sides: Math.max(12, q.sides - 8) }), glassSurf);
  // the frame bow: a thin band of the canopy's section, 3 % larger
  const bow = [-0.03, 0.03].map((d) => ({ z: CA.bow + d, w: half(CA.bow) * 1.04 + 0.012, y0: 0.12, y1: top(CA.bow) + 0.015, f: 0.15, pt: 2.2, pb: 2.0 }));
  return [glass, part(loft(bow, { ds: 0.06, sides: Math.max(12, q.sides - 8) }), S.steel)];
}
function intakes() {
  const I = JET.INTAKE, out = [];
  const lip = rbox(I.w, I.h, I.depth, 0.05, 2).translate(I.x, -0.04, I.z + I.depth / 2).rotateX(0);
  const face = rbox(I.w - 0.07, I.h - 0.07, 0.02, 0.01, 1).translate(I.x, -0.04, I.z - 0.002);
  for (const g of [lip, face]) { g.translate(0, 0, -I.z); g.rotateX(-I.rake * 0.5); g.translate(0, 0, I.z); }   // raked: the lower lip leads
  out.push(part(lip, S.paint, (x, y, z) => wingUV(x, z)), part(face, S.black));
  out.push(part(mirrorX(out[0]), S.paint, (x, y, z) => wingUV(x, z)), part(mirrorX(out[1]), S.black));
  return out;
}
const G = JET.GLOVE, PN = JET.PANEL, F = JET.FIN;
const leAt = (x) => G.le + (x - G.xRoot) * (PN.tipLE - G.le) / (PN.tip - G.xRoot);       // one straight leading edge, glove to tip
function gloves() {
  const pts = [[G.x0, G.le], [G.xRoot, G.le], [G.x1, leAt(G.x1)], [G.x1, G.te], [G.x0, G.te]];
  const r = part(plateXZ(pts, G.t, G.y - G.t / 2, 0.006), S.paint, (x, y, z) => wingUV(x, z));
  return [r, part(mirrorX(r), S.paint, (x, y, z) => wingUV(x, z))];
}
/** The right outer panel in model space at rest (no navigation light), tapered from t0 at the glove to t1 at the tip. */
function panelRight() {
  const pts = [[PN.x0, leAt(PN.x0)], [PN.tip, PN.tipLE], [PN.tip, PN.tipTE], [G.x1, G.te], [PN.x0, G.te]];
  const g = plain(plateXZ(pts, PN.t0, PN.y - PN.t0 / 2, 0));
  const p = g.attributes.position.array;
  for (let i = 0; i < p.length; i += 3) { const k = Math.min(1, Math.max(0, (p[i] - G.x1) / (PN.tip - G.x1))), t = PN.t0 + (PN.t1 - PN.t0) * k; p[i + 1] = PN.y + (p[i + 1] - PN.y) * (t / PN.t0); }
  g.deleteAttribute('normal'); g.computeVertexNormals();
  return uvBy(g, (x, y, z) => wingUV(x, z));
}
function fins() {
  const h = F.height / Math.cos(F.cant), tipZ0 = F.z1 - F.tipChord, bury = 0.16;
  const outline = [[F.z0 - 0.10, -bury], [F.z1, -bury], [F.z1, h], [tipZ0, h]];
  const leZ = (y) => F.z0 + (tipZ0 - F.z0) * (y / h);
  const yb = F.bandAt * h, bandOutline = [[leZ(yb - F.band / 2) + 0.01, yb - F.band / 2], [F.z1 - 0.01, yb - F.band / 2], [F.z1 - 0.01, yb + F.band / 2], [leZ(yb + F.band / 2) + 0.01, yb + F.band / 2]];
  const place = (g) => g.rotateZ(-F.cant).translate(F.x, F.y, 0);
  const fin = part(place(plateYZ(outline, F.t, 0, 0.008)), S.paint, (x, y, z) => wingUV(1.6 + y, z));
  const band = part(place(plateYZ(bandOutline, F.t + 0.006, 0, 0)), S.band);
  return [fin, band, part(mirrorX(fin), S.paint, (x, y, z) => wingUV(1.6 + y, z)), part(mirrorX(band), S.band)];
}
/** One nozzle about its own centre: the shell, a rim at the exit (the racer's colour) and a dark interior. Exit toward +Z. */
function nozzle(q) {
  const N = JET.NOZZLE, h = N.len / 2;
  const shell = part(lathe([[0, -h], [N.r0, -h], [N.r0 - 0.01, -h + 0.08], [N.r1, h]], 'z', q.nozzle), S.burnt);
  const rimPts = [[N.r1 - N.rim, h - 0.004], [N.r1 + 0.004, h - 0.004], [N.r1 + 0.004, h + 0.006], [N.r1 - N.rim, h + 0.006], [N.r1 - N.rim, h - 0.004]];
  const rim = part(lathe(rimPts, 'z', q.nozzle), S.band);
  const inner = part(new CircleGeometry(N.r1 - N.rim, q.nozzle).translate(0, 0, h - 0.10), S.black);
  return fuse([shell, rim, inner]);
}
function airbrake() {
  const A = JET.AIRBRAKE;
  return fuse([part(rbox(A.w, A.t, A.z1 - A.z0, 0.008, 1).translate(0, A.t / 2, (A.z1 - A.z0) / 2), S.paint, (x, y, z) => wingUV(1.2 + x, z + A.z0))]);
}
const NAV_X = PN.tip - JET.NAV.r, NAV_Z = (PN.tipLE + PN.tipTE) / 2;                     // inside the 4.80 m span
const navLight = (q, x, surf) => part(new SphereGeometry(JET.NAV.r, q.sphere * 2, q.sphere).translate(x, PN.y, NAV_Z), surf);

// --------------------------------------------------------------------------------------------------------- panel map
/** The height layer of the panel lines and rivets (pure, 0..1 around 0.5) at `size`. */
export function panelHeights(size) {
  const L = makeLayers(size);
  const frames = [-2.30, -1.75, -0.35, 0.20, 0.90, 1.60, 2.20].map((z) => (z - JET.NOSE) / (JET.TAIL - JET.NOSE));
  const longs = [0.5 - 0.11, 0.5 + 0.11, 0.25, 0.75].map((f) => f * V_BODY);           // top panels and the side seams
  const groove = (d, w) => (d < w ? 1 - d / w : 0);
  paint(L, (u, v, px) => {
    let h = 0.5;
    if (v < V_BODY) {
      for (const f of frames) h -= 0.45 * groove(Math.abs(u - f) * size, 1.3);
      for (const l of longs) h -= 0.40 * groove(Math.abs(v - l) * size, 1.2);
      // two rows of rivets beside the top seams, every 9 texels along the body
      for (const l of [longs[0] - 6 / size, longs[1] + 6 / size]) { const du = (u * size) % 9 - 4.5, dv = (v - l) * size; if (du * du + dv * dv < 1.6) h += 0.35; }
    } else if (v >= V_WING0 && v <= V_WING1) {
      const z = u * 3.2 - 0.7, span = (v - V_WING0) / (V_WING1 - V_WING0);
      h -= 0.45 * groove(Math.abs(z - 1.55) * size / 3.2, 1.2);                          // flap hinge line
      h -= 0.35 * groove(Math.abs(span - 0.36) * size * (V_WING1 - V_WING0), 1.2);        // the glove joint
      for (const zz of [0.10, 0.85]) h -= 0.30 * groove(Math.abs(z - zz) * size / 3.2, 1.0);
    }
    px.h = h;
  });
  return L;
}
export function createPanelMap() {
  const size = JET.MAP, data = normalFromHeight(panelHeights(size), 1.6, false);
  const tex = new DataTexture(new Uint8Array(data.buffer), size, size, RGBAFormat);
  tex.colorSpace = NoColorSpace; tex.wrapS = ClampToEdgeWrapping; tex.wrapT = RepeatWrapping;
  tex.generateMipmaps = true; tex.minFilter = LinearMipmapLinearFilter; tex.magFilter = LinearFilter; tex.anisotropy = 8; tex.needsUpdate = true;
  return tex;
}

// --------------------------------------------------------------------------------------------------------- kit
/**
 * The jet's geometry at one detail level ('high' or 'low'), built once. The kit also recycles the materials, as the car
 * kit does, so a shader program outlives the race that first needed it. Dispose it only when the page goes away.
 */
export function createJetKit({ quality = 'high' } = {}) {
  const level = quality === 'low' ? 'low' : 'high', q = JET.QUALITY[level];
  const panel = panelRight(), panelL = mirrorX(panel);
  const pv = JET.PIVOT, toPivot = (g) => g.translate(-pv[0], 0, -pv[1]);
  const nav = navLight(q, NAV_X, S.navR), navL = navLight(q, -NAV_X, S.navL);
  const geo = {
    body: fuse([...fuselage(q), ...canopy(q), ...intakes(), ...gloves(), ...fins()]),
    panelR: toPivot(fuse([tag(panel, S.paint), nav])),
    panelL: fuse([tag(panelL, S.paint), navL]).translate(pv[0], 0, -pv[1]),
    nozzle: nozzle(q),
    airbrake: airbrake(),
  };
  const cone = (r0, r1, len) => new CylinderGeometry(r1, r0, len, q.nozzle, 4, true).rotateX(Math.PI / 2).translate(0, 0, len / 2);
  const plume = [cone(1, 0.22, 1), cone(0.56, 0.08, 0.5)], flameGeo = mergeGeometries(plume); for (const g of plume) g.dispose();
  const normalMap = q.map && typeof document !== 'undefined' ? createPanelMap() : null;      // the map needs a GPU; Node builds without it
  const pool = { lit: [], ghost: [], flame: [] }; let gone = false;
  return {
    quality: level, geo, flameGeo, normalMap,
    take(kind, make) { return pool[kind].pop() || make(); },
    give(kind, material) { if (gone) material.dispose(); else pool[kind].push(material); },
    stats() { let t = 0; for (const g of Object.values(geo)) t += g.index.count / 3; return { geometries: Object.keys(geo).length + 1, triangles: t, materials: pool.lit.length + pool.ghost.length + pool.flame.length }; },
    dispose() {
      gone = true;
      for (const k of Object.keys(pool)) { for (const m of pool[k]) m.dispose(); pool[k].length = 0; }
      for (const g of Object.values(geo)) g.dispose(); flameGeo.dispose(); if (normalMap) normalMap.dispose();
    },
  };
}

// --------------------------------------------------------------------------------------------------------- model
const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
/** The racer's colour mixed toward a hot white (sRGB hex in, hex out). */
export function hotWhite(hex, k = JET.FLAME_WHITE) {
  const w = [0xff, 0xf2, 0xe4], ch = (sh, i) => Math.round(((hex >> sh) & 255) * (1 - k) + w[i] * k);
  return (ch(16, 0) << 16) | (ch(8, 1) << 8) | ch(0, 2);
}
const wrapPi = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/**
 * request: the ShipModelRequest of shipRig.build ({ vehicleType, role, body, glow, quality, racerId, envMap, envMapIntensity }).
 * Returns a ShipModel with update(cue, dt), the wing tips and the pilot's eye in model space, and setGlow / setLivery.
 *
 * The sweep pivot: the prompt puts it at (0.80, 1.60), behind most of the panel; turning about it moves the leading tip
 * corner OUT (it stays at x = 2.40), so the span would not shrink. At (0.90, 0.90) the tip ends at x = 2.08 (span 4.17 m)
 * and the trailing corner at z = 2.44, the numbers the prompt asks for.
 */
export function buildJetModel(kit, request) {
  const { role = 'player', body = 0xc9ced6, glow = 0x22e0ff, envMap = null, envMapIntensity = 1 } = request, ghost = role === 'ghost';
  const material = ghost ? kit.take('ghost', () => createGhostMaterial(glow)) : kit.take('lit', () => createCarMaterial());
  if (ghost) glowColor(glow, CAR_GLOW.ghost, material.color);
  else {
    material.envMap = envMap; material.envMapIntensity = envMapIntensity;
    if (material.normalMap !== kit.normalMap) { material.normalMap = kit.normalMap; material.needsUpdate = true; }
  }
  const root = new Group(), frame = new Group(); root.add(frame);
  const mesh = (geo, parent = frame) => { const m = new Mesh(geo, material); parent.add(m); return m; };
  mesh(kit.geo.body);
  const pv = JET.PIVOT, N = JET.NOZZLE, A = JET.AIRBRAKE;
  const panels = [mesh(kit.geo.panelL), mesh(kit.geo.panelR)];
  panels[0].position.set(-pv[0], 0, pv[1]); panels[1].position.set(pv[0], 0, pv[1]);
  const nozzles = [-1, 1].map((side) => { const m = mesh(kit.geo.nozzle); m.position.set(side * N.x, N.y, N.exit - N.len / 2); return m; });
  // the air-brake lies on the spine between the nacelles, hinged at its front edge
  const yFront = fuselagePoint(A.z0, Math.PI / 2)[1], yRear = Math.max(fuselagePoint(A.z1, Math.PI / 2)[1], fuselagePoint(A.z1, Math.atan2(0.3, A.w / 2))[1]);
  const closed = Math.atan2(yFront - yRear, A.z1 - A.z0);
  const brake = mesh(kit.geo.airbrake); brake.position.set(0, yFront - 0.012, A.z0);
  const flames = [];
  if (!ghost) for (const nz of nozzles) {
    const mat = kit.take('flame', () => { const fm = new ShaderMaterial({ vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG, uniforms: { uColor: { value: new Color() }, uBoost: { value: 0 }, uTime: { value: 0 } }, transparent: true, blending: AdditiveBlending, depthWrite: false }); fm.userData.glow = true; return fm; });
    const f = new Mesh(kit.flameGeo, mat); f.position.set(0, 0, N.len / 2 - 0.02); f.renderOrder = RENDER_ORDER.effect; f.visible = false; f.userData.effect = true;
    nz.add(f); flames.push(f);
  }
  const tips = [new Vector3(), new Vector3()], eye = new Vector3(...JET.EYE);
  const st = { sweep: 0, noz: [0, 0], brake: 0, flame: 0, roll: 0, rollDir: 0, glow, body, flameHex: hotWhite(glow) };
  const lamps = () => {
    if (ghost) return;
    const u = material.userData.car;
    glowColor(0xff2a1a, JET.LAMP.nav, u.uLampA.value); glowColor(0x2aff5a, JET.LAMP.nav, u.uLampB.value); glowColor(st.glow, JET.LAMP.band, u.uLampC.value);
  };
  const paintJet = (hex) => { if (!ghost) setLivery(material, { primary: hex, secondary: JET.LIVERY.secondary, metalness: JET.LIVERY.metalness, roughness: JET.LIVERY.roughness }); };
  paintJet(body); lamps();

  function update(cue, dt) {
    // wing sweep follows Overdrive at a fixed rate
    const target = cue.overdrive ? JET.SWEEP_MAX : 0, step = JET.SWEEP_RATE * dt;
    st.sweep += clamp(target - st.sweep, -step, step);
    panels[1].rotation.y = -st.sweep; panels[0].rotation.y = st.sweep;
    // a barrel roll is read from the roll rate (the cue carries the total roll, bank and spin)
    const roll = cue.roll || 0, rate = dt > 0 ? wrapPi(roll - st.roll) / dt : 0; st.roll = roll;
    st.rollDir = Math.abs(rate) > JET.ROLL_SPIN ? Math.sign(rate) : 0;
    // nozzles: pitch gimbal (exits up for a nose-up stick: a negative rotation about X) and a differential roll gimbal
    const dp = -JET.NOZ_PITCH * (cue.pitchIn || 0), dr = JET.NOZ_ROLL * (st.rollDir || cue.steer || 0);
    for (let i = 0; i < 2; i++) {
      const t = clamp(dp + (i === 0 ? dr : -dr), -JET.NOZ_MAX, JET.NOZ_MAX);
      st.noz[i] = clamp(damp(st.noz[i], t, JET.NOZ_LAMBDA, dt), -JET.NOZ_MAX, JET.NOZ_MAX); nozzles[i].rotation.x = st.noz[i];
    }
    // the air-brake opens as the automatic thrust comes back
    st.brake = clamp(damp(st.brake, JET.AIRBRAKE.open * clamp(cue.airBrake ?? 1 - cue.throttle, 0, 1), JET.AIRBRAKE.lambda, dt), 0, JET.AIRBRAKE.open);
    brake.rotation.x = closed - st.brake;
    // flames: longer with thrust and in a boost; they flicker in Limp Mode
    const boost = cue.boost || 0, limp = !!cue.isLimpMode, Fl = JET.FLAME;
    st.flame = damp(st.flame, Fl.base + Fl.throttle * clamp(cue.throttle, 0, 1) + Fl.boost * boost, Fl.lambda, dt);
    const on = !limp || ((cue.time || 0) * JET.LIMP_HZ) % 1 < 0.5;
    for (const f of flames) {
      f.visible = on; f.scale.set(Fl.r * (1 + 0.06 * boost), Fl.r * (1 + 0.06 * boost), st.flame);
      glowColor(st.flameHex, GLOW.flameIdle + (GLOW.flameBoost - GLOW.flameIdle) * boost, f.material.uniforms.uColor.value);
      f.material.uniforms.uBoost.value = boost; f.material.uniforms.uTime.value = cue.time || 0;
    }
    // the wing tips (the navigation lights) in model space
    const c = Math.cos(st.sweep), s = Math.sin(st.sweep), dx = NAV_X - pv[0], dz = NAV_Z - pv[1];
    tips[1].set(pv[0] + dx * c - dz * s, PN.y, pv[1] + dx * s + dz * c); tips[0].set(-tips[1].x, PN.y, tips[1].z);
  }
  update({ speed: 0, steer: 0, throttle: 1, boost: 0, overdrive: false, pitchIn: 0, roll: 0, isLimpMode: false, time: 0 }, 1);
  let tris = 0, meshes = 0; root.traverse((o) => { if (o.isMesh) { meshes++; tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; } });
  let freed = false;
  return {
    root, frame, flames, wheels: [], glowMaterials: [], bodyMaterials: ghost ? [] : [material], material, update, tips, eye,
    panels, nozzles, airbrake: brake, state: st, info: { triangles: Math.round(tris), meshes },
    anchors: { nozzle: nozzles.map((m) => [m.position.x, m.position.y, N.exit]) },
    setLivery(l) { st.body = l.primary; paintJet(l.primary); },
    setGlow(hex) { st.glow = hex; st.flameHex = hotWhite(hex); if (ghost) glowColor(hex, CAR_GLOW.ghost, material.color); else lamps(); },
    /** Hands the materials back to the kit, once. The geometries belong to the kit. */
    dispose() { if (freed) return; freed = true; kit.give(ghost ? 'ghost' : 'lit', material); for (const f of flames) kit.give('flame', f.material); },
  };
}

// --------------------------------------------------------------------------------------------------------- the standard's parts
/**
 * The built-in jet taken apart into the parts of the jet part standard (contract set 11), each a record of the shape
 * garage/jetStandard.js reads from a model file. garage/jetAssembler.js draws the built-in jet from them, and draws
 * one of them in place of any part whose model file has not loaded. Put together on their own mounts they are the jet
 * of buildJetModel, with three differences that a build needs: the canopy takes the window tint, the body paint takes
 * the decal, and a nozzle tilts about its collar, not its middle.
 *   airframe  { pieces: { body }, panes, brake: { geo, pos, rest, open }, mounts: { wing, fins, engines }, shape, ownOnly, far, panelMap }
 *   wings     the LEFT wing about the middle of its root face: { geo, chord, reach, sweep, pivot, tip, far }
 *   nozzle    one nozzle about the middle of its front face: { geo, radius, length, shape, flame, gimbal, far }
 *   fins      the LEFT fin about the middle of its base, upright (its mount leans it): { geo, chord, height, far }
 * The caller owns the geometries.
 */
export function jetStandIns(quality = 'high') {
  const q = JET.QUALITY[quality === 'low' ? 'low' : 'high'], N = JET.NOZZLE, A = JET.AIRBRAKE, pv = JET.PIVOT;
  // the body: everything fixed to it but the fins. Its paint takes the decal (it is in jet space), its canopy the tint.
  const body = fuse([...fuselage(q), ...canopy(q, { paint: 4 }), ...intakes(), ...gloves()]), su = body.attributes.aSurf.array;
  for (let i = 0; i < su.length; i += 4) if (su[i] === 1) su[i + 1] = 1;
  const yFront = fuselagePoint(A.z0, Math.PI / 2)[1], yRear = Math.max(fuselagePoint(A.z1, Math.PI / 2)[1], fuselagePoint(A.z1, Math.atan2(0.3, A.w / 2))[1]);
  // the wing: the outer panel, cut where it goes under the glove; its root face runs from the leading edge to the glove's end
  const le = leAt(PN.x0), mid = (le + G.te) / 2, panel = panelRight(), left = uvBy(mirrorX(panel), (x, y, z) => wingUV(x, z)); panel.dispose();
  // its navigation light carries the standard's tag: red here, green on the mirrored right wing (jetStandard.mirrorJet)
  const wing = fuse([tag(left, S.paint), navLight(q, -NAV_X, { ...S.navL, lamp: NAV_LAMP })]).translate(PN.x0, -PN.y, -mid);
  // the fin: upright, as buildJetModel's before it is leaned
  const h = F.height / Math.cos(F.cant), tipZ0 = F.z1 - F.tipChord, bury = 0.16, base0 = F.z0 - 0.10, finMid = (base0 + F.z1) / 2;
  const leZ = (y) => F.z0 + (tipZ0 - F.z0) * (y / h), yb = F.bandAt * h;
  const outline = [[base0, -bury], [F.z1, -bury], [F.z1, h], [tipZ0, h]];
  const bandOutline = [[leZ(yb - F.band / 2) + 0.01, yb - F.band / 2], [F.z1 - 0.01, yb - F.band / 2], [F.z1 - 0.01, yb + F.band / 2], [leZ(yb + F.band / 2) + 0.01, yb + F.band / 2]];
  const fin = fuse([part(plateYZ(outline, F.t, 0, 0.008), S.paint, (x, y, z) => wingUV(1.6 + F.y + y, z)), part(plateYZ(bandOutline, F.t + 0.006, 0, 0), S.band)]).translate(0, 0, -finMid);
  const I = [0, 0, 0, 1];
  return {
    airframe: {
      pieces: { body }, panes: [], brake: { geo: airbrake(), pos: [0, yFront - 0.012, A.z0], rest: Math.atan2(yFront - yRear, A.z1 - A.z0), open: A.open },
      mounts: {
        wing: { pos: [-PN.x0, PN.y, mid], quat: I, chord: G.te - le },
        fins: [{ pos: [-F.x, F.y, finMid], quat: [0, 0, Math.sin(F.cant / 2), Math.cos(F.cant / 2)], pair: true, chord: F.z1 - base0 }],
        engines: [-1, 1].map((side) => ({ pos: [side * N.x, N.y, N.exit - N.len], quat: I, radius: N.r0 })),
      },
      shape: 'round', ownOnly: [], far: null, panelMap: true,
    },
    wings: { geo: wing, chord: G.te - le, reach: PN.tip - PN.x0, sweep: JET.SWEEP_MAX, pivot: [PN.x0 - pv[0], 0, pv[1] - mid], tip: [PN.x0 - NAV_X, 0, NAV_Z - mid], far: null },
    nozzle: { geo: nozzle(q).translate(0, 0, N.len / 2), radius: N.r0, length: N.len, shape: 'round', flame: { pos: [0, 0, N.len - 0.02], r: JET.FLAME.r, sx: 1, sy: 1 }, gimbal: JET.NOZ_MAX, far: null },
    fins: { geo: fin, chord: F.z1 - base0, height: h, far: null },
  };
}
