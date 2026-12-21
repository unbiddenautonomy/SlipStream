// The twelve parts as geometry (three chassis, three wheel sets, three reactors, three aero kits).
// Pure three.js geometry, no DOM. Every builder returns surface-tagged geometries (carMaterial.tag) in metres.
//
// Car space (the ShipModel convention): origin 0.35 m above the road for a car at rest, +X right, +Y up, -Z nose.
// The body's underside is at y = FLOOR (0.15 m above the road at rest); nothing of a build may leave the envelope ENV.
import { loft, loftSection, loftPoint, sectionPoint, rbox, box, rod, tube, plateYZ, plateXZ, wingElement, lathe, ringX, torusX, sweepX, merge, mirrorX, both, xform } from './carGeo.js';
import { tag } from './carMaterial.js';
import { Vector3 } from 'three';
import { haloGt } from './chassisHalo.js';

export const ENV = Object.freeze({ halfWidth: 0.9, nose: -2.1, tail: 2.1, top: 0.75, road: -0.35, floor: -0.20, axleFront: -1.30, axleRear: 1.25 });
/** Detail levels. `ds`: loft step along the car, `sides`: points around a loft section, `seg`: segments around a wheel or nozzle, `fine`: small parts modelled (tread grooves and lugs, rounded spokes, nozzle vanes, collar rings). */
export const QUALITY = Object.freeze({ high: { ds: 0.07, sides: 32, seg: 36, fine: true }, low: { ds: 0.14, sides: 18, seg: 20, fine: false } });
const D = Math.PI / 180;

const bag = () => { const list = []; const add = (surf, g) => { if (g) list.push(tag(g, surf)); return add; }; add.list = list; return add; };
const pair = (g) => [g, mirrorX(g)];
const lo = (stations, q, o = {}) => loft(stations, { ds: q.ds, sides: q.sides, ...o });
/** A dark face just inside the open front of a loft, so that the opening reads as an intake. */
function intake(stations, q, inset = 0.035, shrink = 0.9) {
  const s0 = loftSection(stations)(stations[0].z + inset), mid = (s0.y0 + s0.y1) / 2, hh = (s0.y1 - s0.y0) / 2 * shrink, z = stations[0].z + inset;
  return loft([{ ...s0, z, w: s0.w * shrink, y0: mid - hh, y1: mid + hh }, { ...s0, z: z + 0.004, w: s0.w * shrink, y0: mid - hh, y1: mid + hh }], { ds: 1, sides: q.sides, capStart: true, capEnd: false });
}
/** A thin light strip lying on a loft along z0..z1 at angle theta. */
function stripOn(stations, z0, z1, theta, n = 8, r = 0.006, lift = 0.003) {
  const pts = []; for (let i = 0; i <= n; i++) { const { p, n: nn } = loftPoint(stations, z0 + (z1 - z0) * i / n, theta); pts.push([p.x + nn.x * lift, p.y + nn.y * lift, p.z + nn.z * lift]); }
  return tube(pts, r, 5);
}
function floorPlate(right, y = ENV.floor - 0.03, t = 0.03) { return plateXZ(right.concat(right.slice().reverse().map(([x, z]) => [-x, z])), t, y, 0.006); }
/** Two diffuser tunnels left and right of a flat centre (the reactor sits over the centre), with strakes. */
function diffuser(halfW, z0, z1, rise, strakes, gap = 0.30) {
  const len = Math.hypot(z1 - z0, rise), ang = Math.atan2(rise, z1 - z0), wd = halfW - gap, parts = [];
  for (const s of [-1, 1]) parts.push(xform(rbox(wd, 0.016, len, 0.006, 1), { rot: [-ang, 0, 0], pos: [s * (gap + wd / 2), ENV.floor - 0.02 + rise / 2, (z0 + z1) / 2] }));
  for (const x of strakes) parts.push(plateYZ([[z0, ENV.floor - 0.03], [z1, ENV.floor - 0.03], [z1, ENV.floor - 0.03 + rise]], 0.012, x, 0.003));
  return merge(parts);
}
/** Rear lamp fences: a carbon fence behind each rear tyre with a slim upright tail lamp on its trailing edge. Returns [fence, lamp]. */
function tailFences(x, z1, h = 0.20) {
  const y0 = ENV.floor - 0.03;
  return [both(plateYZ([[z1 - 0.30, y0], [z1, y0], [z1, y0 + h], [z1 - 0.09, y0 + h]], 0.018, x, 0.004)), both(xform(rbox(0.022, h - 0.06, 0.012, 0.005, 1), { pos: [x, y0 + h / 2 + 0.008, z1 + 0.003] }))];
}

// ---------------------------------------------------------------------------------------------- chassis
function interceptor(q) {
  const add = bag();
  const tub = [
    { z: -2.07, w: 0.04, y0: -0.12, y1: -0.08, pt: 2, pb: 2 }, { z: -2.00, w: 0.17, y0: -0.16, y1: -0.02, pt: 2.2, pb: 2.5 }, { z: -1.80, w: 0.29, y0: -0.19, y1: 0.05, pb: 3.5 },
    { z: -1.30, w: 0.38, y0: -0.20, y1: 0.13 }, { z: -0.75, w: 0.50, y0: -0.20, y1: 0.21 }, { z: -0.10, w: 0.56, y0: -0.20, y1: 0.28 }, { z: 0.55, w: 0.55, y0: -0.20, y1: 0.33 },
    { z: 1.25, w: 0.47, y0: -0.20, y1: 0.31 }, { z: 1.70, w: 0.42, y0: -0.17, y1: 0.26 }, { z: 1.88, w: 0.38, y0: -0.13, y1: 0.22 },
  ].map((s) => ({ f: 0.45, ...s }));
  const canopy = [
    { z: -1.00, w: 0.08, y0: 0.12, y1: 0.18 }, { z: -0.70, w: 0.27, y0: 0.14, y1: 0.42 }, { z: -0.25, w: 0.37, y0: 0.18, y1: 0.66 }, { z: 0.15, w: 0.38, y0: 0.20, y1: 0.71 }, { z: 0.42, w: 0.36, y0: 0.22, y1: 0.69 },
  ].map((s) => ({ pt: 2.3, pb: 2, ...s }));
  const fairing = [
    { z: 0.36, w: 0.365, y0: 0.20, y1: 0.70 }, { z: 0.80, w: 0.31, y0: 0.20, y1: 0.63 }, { z: 1.30, w: 0.22, y0: 0.20, y1: 0.50 }, { z: 1.70, w: 0.14, y0: 0.18, y1: 0.38 }, { z: 1.86, w: 0.10, y0: 0.16, y1: 0.31 },
  ].map((s) => ({ pt: 2.3, pb: 2, ...s }));
  const pod = [
    { z: -0.58, x: 0.68, w: 0.17, y0: -0.17, y1: 0.10, pt: 3, pb: 3 }, { z: -0.25, x: 0.67, w: 0.21, y0: -0.20, y1: 0.18, pt: 3 }, { z: 0.35, x: 0.66, w: 0.215, y0: -0.20, y1: 0.20, pt: 3 },
    { z: 0.78, x: 0.62, w: 0.17, y0: -0.20, y1: 0.16, pt: 3 }, { z: 0.86, x: 0.60, w: 0.13, y0: -0.19, y1: 0.12, pt: 3, pb: 3 },
  ];
  add('paint', lo(tub, q))('glass', lo(canopy, q))('paint', lo(fairing, q));
  add('paint', both(lo(pod, q, { capStart: false })))('black', both(intake(pod, q)));
  add('carbon', floorPlate([[0.16, -2.06], [0.38, -2.02], [0.50, -1.92], [0.50, -0.94], [0.87, -0.78], [0.87, 0.84], [0.53, 0.90], [0.53, 1.64], [0.72, 1.72], [0.72, 2.02]]));
  add('carbon', diffuser(0.54, 1.56, 2.02, 0.12, [-0.54, -0.42, -0.30, 0.30, 0.42, 0.54]));
  add('paint2', both(xform(rbox(0.13, 0.06, 0.07, 0.022), { pos: [0.53, 0.40, -0.62] })))('carbon', both(rod([0.34, 0.27, -0.62], [0.50, 0.39, -0.62], 0.011, 6)));
  for (const th of [30 * D, 150 * D]) { const { p } = loftPoint(tub, -1.84, th); add('head', xform(rbox(0.085, 0.012, 0.05, 0.005, 1), { pos: [p.x, p.y + 0.002, p.z] })); }
  { const [fence, lamp] = tailFences(0.70, 2.02); add('carbon', fence)('tail', lamp); }
  add('accent', both(stripOn(pod, -0.45, 0.80, 50 * D)));
  return { list: add.list, hard: { frontNose: [0, -0.12, -1.98], wingMount: [0, 0.31, 1.78], rearCore: [0, 0.03, 1.88], noseHalf: 0.27, trail: [0.70, -0.12, 2.03], pivot: { f: [0.34, -0.10, 0.08], r: [0.42, -0.10, 0.10] } }, fender: { style: 'cycle', a0: -64 * D, a1: 80 * D, over: 0.01 } };
}

function dart(q) {
  const add = bag();
  const tub = [
    { z: -2.08, w: 0.03, y0: -0.07, y1: -0.03, pt: 2, pb: 2 }, { z: -1.98, w: 0.09, y0: -0.10, y1: 0.01, pt: 2.2, pb: 2.4 }, { z: -1.60, w: 0.15, y0: -0.13, y1: 0.06, pb: 3 },
    { z: -1.30, w: 0.20, y0: -0.16, y1: 0.10 }, { z: -0.80, w: 0.32, y0: -0.20, y1: 0.19 }, { z: -0.20, w: 0.41, y0: -0.20, y1: 0.27 }, { z: 0.45, w: 0.42, y0: -0.20, y1: 0.31 },
    { z: 1.25, w: 0.30, y0: -0.20, y1: 0.24 }, { z: 1.75, w: 0.22, y0: -0.16, y1: 0.18 }, { z: 1.90, w: 0.19, y0: -0.13, y1: 0.15 },
  ].map((s) => ({ f: 0.45, ...s }));
  const top = loftSection(tub);
  const pit = [-0.46, -0.30, -0.05, 0.14, 0.26].map((z, i) => ({ z, w: [0.05, 0.19, 0.23, 0.21, 0.08][i], y0: top(z).y1 - 0.05, y1: top(z).y1 + 0.006, pt: 2.2, pb: 2 }));
  const airbox = [{ z: 0.20, w: 0.15, y0: 0.20, y1: 0.66 }, { z: 0.50, w: 0.15, y0: 0.22, y1: 0.64 }, { z: 1.10, w: 0.10, y0: 0.22, y1: 0.46 }, { z: 1.70, w: 0.05, y0: 0.16, y1: 0.28 }].map((s) => ({ pt: 2.2, pb: 2, ...s }));
  const screen = [{ z: -0.64, w: 0.09, y0: 0.19, y1: 0.215 }, { z: -0.52, w: 0.22, y0: 0.20, y1: 0.34 }, { z: -0.43, w: 0.25, y0: 0.21, y1: 0.39 }].map((s) => ({ pt: 2.2, pb: 2, ...s }));
  const pod = [
    { z: -0.40, x: 0.60, w: 0.16, y0: -0.18, y1: 0.06, pt: 3, pb: 3 }, { z: -0.10, x: 0.60, w: 0.20, y0: -0.20, y1: 0.12, pt: 3 }, { z: 0.45, x: 0.58, w: 0.19, y0: -0.20, y1: 0.13, pt: 3 }, { z: 0.84, x: 0.52, w: 0.12, y0: -0.19, y1: 0.08, pt: 3, pb: 3 },
  ];
  add('paint', lo(tub, q))('black', lo(pit, q))('glass', lo(screen, q))('paint', lo(airbox, q, { capStart: false }))('black', intake(airbox, q, 0.03, 0.82));
  add('paint', both(lo(pod, q, { capStart: false })))('black', both(intake(pod, q)));
  const halo = []; for (let i = 0; i <= 10; i++) { const a = Math.PI * i / 10; halo.push([-0.25 * Math.cos(a), 0.33 + 0.17 * Math.sin(a), 0.12 - 0.56 * Math.sin(a)]); }
  add('carbon', merge([tube(halo, 0.02, 8), rod([0, 0.50, -0.42], [0, 0.21, -0.56], 0.016, 8)]));
  add('carbon', floorPlate([[0.30, -1.98], [0.36, -1.70], [0.40, -0.92], [0.80, -0.70], [0.80, 0.80], [0.50, 0.88], [0.50, 1.64], [0.62, 1.70], [0.62, 2.00]]));
  add('carbon', diffuser(0.48, 1.56, 2.00, 0.11, [-0.48, -0.30, 0.30, 0.48], 0.30));
  add('paint2', both(xform(rbox(0.11, 0.05, 0.06, 0.02), { pos: [0.50, 0.30, -0.50] })))('carbon', both(rod([0.34, 0.20, -0.50], [0.47, 0.29, -0.50], 0.009, 6)));
  for (const th of [40 * D, 140 * D]) { const { p } = loftPoint(tub, -1.70, th); add('head', xform(rbox(0.04, 0.012, 0.08, 0.005, 1), { pos: [p.x, p.y + 0.002, p.z] })); }
  { const [fence, lamp] = tailFences(0.60, 2.00, 0.18); add('carbon', fence)('tail', lamp); }
  add('accent', both(stripOn(pod, -0.30, 0.78, 55 * D)));
  return { list: add.list, hard: { frontNose: [0, -0.07, -2.00], wingMount: [0, 0.20, 1.76], rearCore: [0, 0.0, 1.90], noseHalf: 0.11, trail: [0.60, -0.13, 2.01], pivot: { f: [0.19, -0.10, 0.06], r: [0.29, -0.10, 0.10] } }, fender: null };
}

function titan(q) {
  const add = bag();
  const tub = [
    { z: -2.00, w: 0.40, y0: -0.10, y1: 0.08, pt: 4, pb: 4 }, { z: -1.90, w: 0.45, y0: -0.16, y1: 0.16 }, { z: -1.30, w: 0.44, y0: -0.20, y1: 0.28 }, { z: -0.96, w: 0.455, y0: -0.20, y1: 0.31 }, { z: -0.70, w: 0.58, y0: -0.20, y1: 0.34 },
    { z: 0.60, w: 0.60, y0: -0.20, y1: 0.38 }, { z: 0.86, w: 0.515, y0: -0.20, y1: 0.39 }, { z: 1.25, w: 0.50, y0: -0.20, y1: 0.40 }, { z: 1.85, w: 0.50, y0: -0.18, y1: 0.36 }, { z: 2.00, w: 0.47, y0: -0.14, y1: 0.32, pt: 4, pb: 4 },
  ].map((s) => ({ f: 0.45, pt: 4.5, pb: 5, ...s }));
  const cab = [{ z: -0.95, w: 0.30, y0: 0.24, y1: 0.40, pt: 3 }, { z: -0.60, w: 0.44, y0: 0.28, y1: 0.66 }, { z: 0.30, w: 0.46, y0: 0.32, y1: 0.70 }, { z: 0.56, w: 0.44, y0: 0.32, y1: 0.66 }].map((s) => ({ pt: 4, pb: 2, ...s }));
  const roof = [{ z: -0.58, w: 0.41, y0: 0.60, y1: 0.715 }, { z: 0.32, w: 0.44, y0: 0.62, y1: 0.74 }, { z: 0.64, w: 0.41, y0: 0.58, y1: 0.70 }].map((s) => ({ pt: 5, pb: 2, f: 0.3, ...s }));
  add('paint', lo(tub, q))('glass', lo(cab, q))('paint', lo(roof, q));
  add('paint', xform(rbox(0.84, 0.14, 1.20, 0.04), { pos: [0, 0.42, 1.24] }));
  const slats = []; for (let i = 0; i < 6; i++) slats.push(xform(box(0.56, 0.012, 0.07), { rot: [-0.35, 0, 0], pos: [0, 0.495, 0.86 + i * 0.13] }));
  add('carbon', merge(slats));
  add('carbon', both(xform(rbox(0.22, 0.32, 1.50, 0.04), { pos: [0.745, -0.03, 0.05] })))('paint2', both(xform(rbox(0.014, 0.09, 1.20, 0.005, 1), { pos: [0.858, 0.03, 0.05] })));
  add('steel', merge([tube([[-0.43, 0.38, 0.74], [-0.38, 0.70, 0.74], [0.38, 0.70, 0.74], [0.43, 0.38, 0.74]], 0.026, 8), rod([-0.38, 0.70, 0.74], [-0.36, 0.49, 1.62], 0.02, 8), rod([0.38, 0.70, 0.74], [0.36, 0.49, 1.62], 0.02, 8)]));
  add('steel', merge([tube([[-0.42, -0.14, -2.03], [-0.42, 0.12, -2.07], [0.42, 0.12, -2.07], [0.42, -0.14, -2.03]], 0.022, 8), rod([-0.42, -0.02, -2.06], [0.42, -0.02, -2.06], 0.018, 8)]));
  add('carbon', floorPlate([[0.44, -1.98], [0.50, -1.70], [0.50, -0.92], [0.86, -0.78], [0.86, 0.86], [0.50, 0.90], [0.50, 1.64], [0.74, 1.72], [0.74, 2.02]]));
  add('carbon', diffuser(0.54, 1.62, 2.02, 0.10, [-0.54, -0.32, 0.32, 0.54], 0.32));
  add('head', both(merge([xform(rbox(0.085, 0.022, 0.02, 0.006, 1), { pos: [0.31, 0.05, -2.012] }), xform(rbox(0.085, 0.022, 0.02, 0.006, 1), { pos: [0.31, 0.01, -2.012] })])));
  { const [fence, lamp] = tailFences(0.72, 2.03, 0.24); add('carbon', fence)('tail', lamp); }
  add('accent', both(xform(box(0.006, 0.012, 1.20), { pos: [0.868, 0.03, 0.05] })));
  return { list: add.list, hard: { frontNose: [0, -0.10, -2.02], wingMount: [0, 0.49, 1.74], rearCore: [0, 0.07, 2.00], noseHalf: 0.45, trail: [0.72, -0.10, 2.04], pivot: { f: [0.42, -0.10, 0.10], r: [0.46, -0.10, 0.12] } }, fender: { style: 'box', a0: -80 * D, a1: 85 * D, over: 0.02 } };
}
export const CHASSIS = Object.freeze({ dart_mk1: dart, interceptor_v8: interceptor, titan_rig: titan, halo_gt: haloGt });

// ---------------------------------------------------------------------------------------------- wheels
/** Tyre section as [radius, across] points, counter-clockwise, with optional grooves cut into the tread. */
function tyreProfile(R, W, RIM, grooves = []) {
  const h = W / 2, p = [[RIM, -h + 0.02], [RIM + 0.03, -h], [R - 0.04, -h], [R - 0.012, -h + 0.022], [R, -h + 0.06]];
  for (const g of grooves) p.push([R, g - 0.012], [R - 0.011, g - 0.007], [R - 0.011, g + 0.007], [R, g + 0.012]);
  p.push([R, h - 0.06], [R - 0.012, h - 0.022], [R - 0.04, h], [RIM + 0.03, h], [RIM, h - 0.02], [RIM - 0.006, h - 0.03], [RIM - 0.006, -h + 0.03], [RIM, -h + 0.02]);
  return p;
}
const WHEEL_DIMS = Object.freeze({
  drift_slicks: { f: { R: 0.33, W: 0.28 }, r: { R: 0.36, W: 0.34 }, side: 0.105 },
  hybrid_tread: { f: { R: 0.33, W: 0.26 }, r: { R: 0.36, W: 0.30 }, side: 0.110 },
  mag_claws: { f: { R: 0.34, W: 0.27 }, r: { R: 0.36, W: 0.31 }, side: 0.120 },
  halo_blades: { f: { R: 0.35, W: 0.27 }, r: { R: 0.37, W: 0.31 }, side: 0.078 },
});
/** A right-hand wheel (outer face toward +X). Returns { R, W, spin: [...], fixed: [...] }; the assembler mirrors it for the left side. */
function wheel(id, rear, q) {
  const { R, W } = WHEEL_DIMS[id][rear ? 'r' : 'f'], RIM = R - WHEEL_DIMS[id].side, fx = W / 2 - 0.05, spin = bag(), fixed = bag(), seg = q.seg;
  const grooves = !q.fine ? [] : id === 'hybrid_tread' ? [-W / 5, 0, W / 5] : id === 'halo_blades' ? [-W * 0.27, -W * 0.09, W * 0.09, W * 0.27] : [];
  spin('rubber', lathe(tyreProfile(R, W, RIM, grooves), 'x', seg));
  // barrel (seen from outside through the spokes) and the outer lip
  spin('alloy', lathe([[RIM - 0.004, fx + 0.035], [RIM - 0.004, fx + 0.02], [RIM - 0.03, fx - 0.01], [RIM - 0.035, -W / 2 + 0.03], [RIM - 0.045, -W / 2 + 0.03], [RIM - 0.04, fx - 0.015], [RIM - 0.012, fx + 0.035]], 'x', seg));
  spin('steel', ringX(0.06, RIM - 0.05, fx - 0.075, seg, 0.022));
  spin('alloy', lathe([[0.0, fx + 0.03], [0.028, fx + 0.03], [0.045, fx + 0.012], [0.062, fx - 0.015], [0.062, fx - 0.07], [0.0, fx - 0.07]], 'x', q.fine ? 16 : 10));
  const spokes = [], r0 = 0.05, r1 = RIM - 0.008, len = r1 - r0, mid = (r0 + r1) / 2;
  const spoke = (w, t, ang, twist = 0, dz = 0) => (q.fine ? rbox(t, len, w, Math.min(0.006, w / 3), 1) : box(t, len, w)).rotateY(twist).translate(fx + 0.004, mid, dz).rotateX(ang);
  if (id === 'drift_slicks') for (let k = 0; k < 5; k++) for (const o of [-0.035, 0.035]) spokes.push(spoke(0.026, 0.026, k * 72 * D, 0, o));
  if (id === 'hybrid_tread') for (let k = 0; k < 10; k++) spokes.push(spoke(0.024, 0.022, k * 36 * D));
  if (id === 'mag_claws') { for (let k = 0; k < 12; k++) spokes.push(spoke(0.075, 0.008, k * 30 * D, 38 * D)); spokes.push(ringX(RIM - 0.065, RIM - 0.008, fx + 0.006, seg, 0.01)); }
  if (id === 'halo_blades') {   // five slim twin blades over a dark dish, and a light ring on the rim's outer lip
    for (let k = 0; k < 5; k++) for (const o of [-1, 1]) spokes.push(spoke(0.018, 0.024, (k * 72 + o * 13) * D, 0, o * 0.012));   // five forked pairs
    spin('carbon', ringX(0.05, RIM - 0.01, fx - 0.035, seg, 0.008))('steel', merge(spokes))('steel', ringX(RIM - 0.03, RIM - 0.008, fx + 0.012, seg, 0.02))('accent', torusX(RIM - 0.006, 0.0075, W / 2 - 0.022, seg * 2, q.fine ? 6 : 4));
  } else {
    spin('alloy', merge(spokes));
    spin('accent', torusX(RIM - 0.045, 0.0055, fx - 0.03, seg, q.fine ? 5 : 4));
  }
  if (id === 'drift_slicks' && q.fine) spin('red', ringX(R - 0.062, R - 0.05, W / 2 + 0.0015, seg, 0.003));
  if (id === 'hybrid_tread' && q.fine) spin('yellow', ringX(R - 0.062, R - 0.05, W / 2 + 0.0015, seg, 0.003));
  if (id === 'mag_claws' && q.fine) {
    // a fine chevron tread on both shoulders and a row of small steel pole shoes down the middle
    const lugs = [], n = 30;
    for (let k = 0; k < n; k++) for (const s of [-1, 1]) lugs.push(box(W * 0.30, 0.012, 0.03).rotateY(s * 0.42).translate(s * W * 0.27, R - 0.004, 0).rotateX((k + (s > 0 ? 0.5 : 0)) * (360 / n) * D));
    spin('rubber', merge(lugs));
    const shoes = []; for (let k = 0; k < 30; k++) shoes.push(box(W * 0.13, 0.008, 0.03).translate(0, R - 0.002, 0).rotateX(k * 12 * D));
    spin('steel', merge(shoes));
  }
  fixed('paint2', xform(rbox(0.06, 0.085, 0.17, 0.02, 1), { pos: [fx - 0.075, RIM - 0.105, 0] }).rotateX(-125 * D));
  fixed('steel', xform(rbox(0.07, 0.22, 0.09, 0.02, 1), { pos: [fx - 0.14, 0, 0] }));
  return { R, W, RIM, spin: spin.list, fixed: fixed.list };
}
/** A fender in wheel space (right side). 'cycle' is a slim crowned arc, 'box' a wide flat-shouldered guard. It overhangs the tyre by `spec.over` on each side; the assembler moves the hub inward by the same amount, so the car stays 1.8 m wide. */
export function fender(spec, R, W) {
  const boxy = spec.style === 'box', hw = W / 2 + spec.over, r0 = R + (boxy ? 0.065 : 0.04), t = boxy ? 0.026 : 0.011, c = boxy ? 0.006 : 0.018;
  const outline = [[-hw, r0], [-hw * 0.55, r0 + c * 0.8], [0, r0 + c], [hw * 0.55, r0 + c * 0.8], [hw, r0], [hw, r0 - t], [0, r0 + c - t], [-hw, r0 - t]];
  return tag(sweepX(outline, spec.a0, spec.a1, 16, true), 'paint');
}
export const WHEELS = Object.freeze({ halo_blades: (rear, q) => wheel('halo_blades', rear, q), drift_slicks: (rear, q) => wheel('drift_slicks', rear, q), hybrid_tread: (rear, q) => wheel('hybrid_tread', rear, q), mag_claws: (rear, q) => wheel('mag_claws', rear, q) });

// ---------------------------------------------------------------------------------------------- reactors
// Reactor space: origin at the tail hardpoint `rearCore`, +Z rearward. A reactor is a compact tail module that must stay inside
// REACTOR_ZONE around that origin, so that it fits every chassis: |x| <= 0.45, |y| <= 0.22, nothing ahead of z = -0.64 and nothing behind its `exit`.
// `exit` is how far the nozzle reaches behind the origin: the assembler slides the reactor forward until it stays inside the envelope.
export const REACTOR_ZONE = Object.freeze({ halfWidth: 0.45, halfHeight: 0.22, front: -0.64 });
function nozzle(r, len, q) {   // a round nozzle whose exit is at z = len; returns { shroud, cone, vanes, iris }
  const shroud = lathe([[r * 1.02, -0.02], [r * 1.04, len * 0.3], [r * 0.95, len * 0.75], [r * 0.87, len], [r * 0.83, len], [r * 0.89, len * 0.65], [r * 0.93, 0.0], [0.0, -0.01]], 'z', q.seg);
  const cone = lathe([[0.0, len * 0.6], [r * 0.2, len * 0.45], [r * 0.33, len * 0.12], [r * 0.35, -0.01]], 'z', 20);
  const vanes = []; for (let k = 0; k < (q.fine ? 10 : 5); k++) vanes.push(box(r * 0.6, 0.004, len * 0.22).translate(r * 0.62, 0, len * 0.14).rotateZ(k * (q.fine ? 36 : 72) * D));
  const iris = lathe([[r * 0.90, len * 0.55], [r * 0.80, len * 1.06], [r * 0.775, len * 1.06], [r * 0.875, len * 0.55]], 'z', q.seg);
  return { shroud, cone, vanes: merge(vanes), iris };
}
function ringZ(R, r, z, seg) { return torusX(R, r, 0, seg, 5).rotateY(-Math.PI / 2).translate(0, 0, z); }
function turbine(q) {            // one large variable nozzle
  const add = bag(), nz = nozzle(0.20, 0.24, q);
  add('paint2', lo([{ z: -0.62, w: 0.10, y0: -0.10, y1: 0.10 }, { z: -0.30, w: 0.18, y0: -0.18, y1: 0.18 }, { z: -0.015, w: 0.208, y0: -0.208, y1: 0.208 }].map((s) => ({ pt: 2, pb: 2, ...s })), q, { capStart: false, capEnd: false }));
  add('steel', nz.shroud)('alloy', nz.cone)('steel', nz.vanes)('alloy', ringZ(0.212, 0.008, -0.012, q.seg));
  return { list: add.list, exit: 0.26, nodes: [{ kind: 'iris', pos: [0, 0, 0], list: [tag(nz.iris, 'steel')] }], flames: [{ pos: [0, 0, 0.21], r: 0.15, sx: 1, sy: 1 }] };
}
function bank(q) {               // two nozzles with finned collars
  const add = bag(), nodes = [], flames = [], r = 0.125, x0 = 0.20;
  add('paint2', lo([{ z: -0.62, w: 0.18, y0: -0.10, y1: 0.10 }, { z: -0.30, w: 0.33, y0: -0.155, y1: 0.155 }, { z: -0.01, w: 0.36, y0: -0.16, y1: 0.16 }].map((s) => ({ pt: 3, pb: 3, ...s })), q, { capStart: false }));
  for (const sx of [-1, 1]) {
    const nz = nozzle(r, 0.19, q);
    for (const [surf, g] of [['steel', nz.shroud], ['alloy', nz.cone], ['steel', nz.vanes]]) add(surf, g.translate(sx * x0, 0, 0));
    add('alloy', merge((q.fine ? [0.018, 0.048, 0.078] : [0.048]).map((z) => ringZ(r * 1.05 + 0.004, 0.007, z, q.fine ? 28 : 16))).translate(sx * x0, 0, 0));
    nodes.push({ kind: 'iris', pos: [sx * x0, 0, 0], list: [tag(nz.iris, 'steel')] }); flames.push({ pos: [sx * x0, 0, 0.17], r: 0.095, sx: 1, sy: 1 });
  }
  return { list: add.list, exit: 0.205, nodes, flames };
}
function siphon(q) {             // one wide slot nozzle with guide vanes and intake louvres on its shoulders
  const add = bag();
  add('paint2', lo([{ z: -0.62, w: 0.20, y0: -0.09, y1: 0.09 }, { z: -0.30, w: 0.37, y0: -0.115, y1: 0.115 }, { z: -0.01, w: 0.40, y0: -0.115, y1: 0.115 }].map((s) => ({ pt: 4, pb: 4, ...s })), q, { capStart: false }));
  add('steel', xform(rbox(0.82, 0.20, 0.20, 0.045), { pos: [0, 0, 0.065] }))('black', xform(rbox(0.70, 0.105, 0.02, 0.025, 1), { pos: [0, 0, 0.158] }));
  const vanes = []; for (let k = 0; k < 5; k++) vanes.push(box(0.012, 0.105, 0.05).translate(-0.28 + k * 0.14, 0, 0.145));
  add('alloy', merge(vanes))('accent', xform(box(0.62, 0.005, 0.005), { pos: [0, 0.058, 0.166] }));
  const louvres = []; for (const sx of [-1, 1]) for (let k = 0; k < 3; k++) louvres.push(box(0.13, 0.007, 0.03).translate(sx * 0.19, 0.117, -0.10 - k * 0.07));
  add('black', merge(louvres));
  return { list: add.list, exit: 0.17, nodes: [], flames: [{ pos: [0, 0, 0.155], r: 0.075, sx: 4.2, sy: 0.6 }] };
}
/** A sealed thruster block: a rounded carbon box with a flat mounting face at the front and two round nozzles at the back. */
function thruster(q) {
  const add = bag(), nodes = [], flames = [], r = 0.105, x0 = 0.135;
  add('carbon', xform(rbox(0.56, 0.30, 0.42, 0.07, 3), { pos: [0, 0, -0.215] }))('steel', xform(rbox(0.40, 0.20, 0.012, 0.004, 1), { pos: [0, 0, -0.43] }));
  add('steel', xform(rbox(0.46, 0.012, 0.26, 0.004, 1), { pos: [0, 0.150, -0.215] }))('steel', both(xform(rbox(0.012, 0.18, 0.26, 0.004, 1), { pos: [0.28, 0, -0.215] })));
  add('alloy', merge([-1, 1].flatMap((sx) => [-1, 1].map((sy) => xform(box(0.02, 0.02, 0.008), { pos: [sx * 0.17, sy * 0.08, -0.437] })))));
  for (const sx of [-1, 1]) {
    const nz = nozzle(r, 0.15, q);
    for (const [surf, g] of [['steel', nz.shroud], ['alloy', nz.cone], ['steel', nz.vanes]]) add(surf, g.translate(sx * x0, 0, 0));
    add('accent', ringZ(r * 1.05 + 0.004, 0.006, 0.05, q.fine ? 28 : 16).translate(sx * x0, 0, 0));
    nodes.push({ kind: 'iris', pos: [sx * x0, 0, 0], list: [tag(nz.iris, 'steel')] }); flames.push({ pos: [sx * x0, 0, 0.13], r: 0.08, sx: 1, sy: 1 });
  }
  return { list: add.list, exit: 0.165, nodes, flames };
}
/** No visible reactor: the drive is sealed inside an enveloping body. */
const sealed = () => ({ list: [], exit: 0, nodes: [], flames: [] });
export const REACTORS = Object.freeze({ sealed, halo_thruster: thruster, overdrive_turbine: turbine, capacitor_bank: bank, slipstream_siphon: siphon });

// ---------------------------------------------------------------------------------------------- aero kits
// A kit has a rear element (wing space: origin at the hardpoint `wingMount`) and a front element (car space, built from ctx).
// ctx: { top: room above the wing mount up to the envelope, tailRoom: room behind the mount, nose: frontNose, noseHalf }.
function swanNeck(x, h, zTop, thick = 0.022) { return plateYZ([[-0.34, -0.10], [-0.12, -0.10], [zTop + 0.07, h - 0.012], [zTop + 0.02, h + 0.02], [zTop - 0.10, h + 0.02], [-0.20, 0.05]], thick, x, 0.005); }
function fin(q, ctx) {           // a swept vertical stabiliser and a tail lip; a slim splitter at the front
  const rear = bag(), front = bag(), h = Math.min(0.30, ctx.top - 0.01), tz = Math.min(0.26, ctx.tailRoom - 0.02);
  rear('paint2', plateYZ([[-0.95, -0.10], [-0.20, h], [0.03, h], [tz, 0.0], [tz - 0.02, -0.12]], 0.022, 0, 0.007));
  rear('paint2', wingElement(0.92, 0.19, { thick: 0.10, camber: -0.05, aoa: 14 * D, y: 0.015, z: tz - 0.21 }))('carbon', both(plateYZ([[tz - 0.19, -0.10], [tz - 0.02, -0.10], [tz - 0.03, 0.045], [tz - 0.17, 0.02]], 0.014, 0.28, 0.003)));
  const [, , nz] = ctx.nose, fy = ENV.floor - 0.03;
  front('carbon', plateXZ([[-0.60, nz + 0.32], [-0.50, nz - 0.03], [-0.20, nz - 0.07], [0.20, nz - 0.07], [0.50, nz - 0.03], [0.60, nz + 0.32]], 0.018, fy, 0.004));
  return { rear: rear.list, front: front.list, nodes: [] };
}
function tri(q, ctx) {
  const rear = bag(), front = bag(), top = Math.min(0.42, ctx.top), tz = ctx.tailRoom, span = 1.56;
  const z0 = Math.min(-0.02, tz - 0.47);                                    // leading edge of the main plane
  rear('paint2', wingElement(span, 0.28, { thick: 0.13, camber: -0.07, aoa: 5 * D, y: top - 0.15, z: z0 }));
  rear('paint2', wingElement(span, 0.15, { thick: 0.12, camber: -0.08, aoa: 20 * D, y: top - 0.108, z: z0 + 0.25 }));
  rear('paint2', wingElement(span, 0.10, { thick: 0.12, camber: -0.08, aoa: 34 * D, y: top - 0.064, z: z0 + 0.36 }));
  rear('carbon', both(plateYZ([[z0 - 0.06, top - 0.30], [z0 + 0.44, top - 0.30], [z0 + 0.46, top], [z0 + 0.10, top], [z0 - 0.06, top - 0.10]], 0.016, span / 2 + 0.008, 0.004)));
  rear('carbon', both(swanNeck(0.26, top - 0.15, z0 + 0.10)));
  const [, , nz] = ctx.nose, fy = ENV.floor - 0.035, fz = Math.max(ENV.nose + 0.02, nz - 0.10), fs = 1.66;
  front('paint2', wingElement(fs, 0.25, { thick: 0.11, camber: -0.06, aoa: 3 * D, y: fy + 0.03, z: fz }));
  front('paint2', both(wingElement(0.50, 0.13, { thick: 0.12, camber: -0.08, aoa: 18 * D, y: fy + 0.075, z: fz + 0.20, x: 0.56 })));
  front('carbon', both(plateYZ([[fz - 0.01, fy - 0.005], [fz + 0.36, fy - 0.005], [fz + 0.36, fy + 0.15], [fz + 0.10, fy + 0.15], [fz - 0.01, fy + 0.06]], 0.014, fs / 2 + 0.007, 0.003)));
  front('carbon', both(rod([0.09, fy + 0.04, fz + 0.12], [0.07, ctx.nose[1] - 0.01, nz + 0.10], 0.012, 6)));
  return { rear: rear.list, front: front.list, nodes: [] };
}
function canards(q, ctx) {
  const rear = bag(), front = bag(), top = Math.min(0.36, ctx.top), tz = ctx.tailRoom, span = 1.34, nodes = [];
  const zq = Math.min(0.02, tz - 0.26);                                     // pivot line of the active plane
  rear('carbon', swanNeck(0, top - 0.127, zq - 0.02, 0.03));
  const plane = bag();
  plane('paint2', wingElement(span, 0.30, { thick: 0.12, camber: -0.06, aoa: 0, y: 0.0, z: -0.09 }));
  plane('carbon', both(plateYZ([[-0.13, -0.07], [0.24, -0.07], [0.25, 0.07], [-0.05, 0.07]], 0.014, span / 2 + 0.007, 0.003)));
  nodes.push({ kind: 'flap', pos: [0, top - 0.112, zq], list: plane.list });
  const [, ny, nz] = ctx.nose, fy = ENV.floor - 0.03;
  front('carbon', plateXZ([[-0.50, nz + 0.28], [-0.46, nz - 0.05], [0.46, nz - 0.05], [0.50, nz + 0.28]], 0.016, fy, 0.004));
  for (const side of [-1, 1]) {
    const c = bag(), root = ctx.noseHalf - 0.03;
    c('paint2', wingElement(0.24, 0.20, { thick: 0.09, camber: -0.07, aoa: 8 * D, y: 0, z: -0.06, x: side * 0.12 }));
    c('carbon', plateYZ([[-0.07, -0.035], [0.15, -0.035], [0.16, 0.04], [-0.03, 0.04]], 0.010, side * 0.243, 0.002));
    nodes.push({ kind: 'canard', side, pos: [side * root, ny + 0.03, Math.max(ENV.nose + 0.10, nz + 0.16)], list: c.list });
  }
  return { rear: rear.list, front: front.list, nodes };
}
/** A bolt-on kit: a rear blade on two pylons that end in flat base plates, and a flat front splitter with a canard fence at each end. */
function blade(q, ctx) {
  const rear = bag(), front = bag(), h = Math.min(0.24, ctx.top - 0.02), span = 1.50, tz = Math.min(0.0, ctx.tailRoom - 0.36);
  const sw = 0, dr = 0;   // white on top, carbon underneath
  rear('paint', wingElement(span, 0.30, { thick: 0.09, camber: -0.06, aoa: 6 * D, y: h, z: tz }));
  rear('carbon', wingElement(span - 0.01, 0.285, { thick: 0.06, camber: -0.07, aoa: 6 * D, y: h - 0.012, z: tz + 0.008 }));
  rear('paint', both(plateYZ([[tz + sw - 0.03, h - dr - 0.07], [tz + sw + 0.33, h - dr - 0.09], [tz + sw + 0.34, h - dr + 0.06], [tz + sw + 0.02, h - dr + 0.035]], 0.016, span / 2 + 0.008, 0.004)));
  rear('carbon', both(plateYZ([[tz + 0.02, 0.012], [tz + 0.16, 0.012], [tz + 0.22, h - 0.035], [tz + 0.10, h - 0.02]], 0.022, 0.34, 0.005)));
  rear('carbon', both(xform(rbox(0.12, 0.014, 0.22, 0.005, 1), { pos: [0.34, 0.007, tz + 0.09] })));
  const [, , nz] = ctx.nose, fy = ENV.floor - 0.05, hw = ctx.noseHalf + 0.36, z0 = nz - 0.10;
  front('carbon', plateXZ([[-hw, z0 + 0.42], [-hw, z0 + 0.14], [-hw * 0.55, z0], [hw * 0.55, z0], [hw, z0 + 0.14], [hw, z0 + 0.42]], 0.018, fy, 0.004));
  front('carbon', both(plateYZ([[z0 + 0.14, fy + 0.016], [z0 + 0.42, fy + 0.016], [z0 + 0.42, fy + 0.13], [z0 + 0.30, fy + 0.11]], 0.012, hw - 0.006, 0.003)));
  front('carbon', both(plateYZ([[z0 + 0.10, fy + 0.016], [z0 + 0.40, fy + 0.016], [z0 + 0.40, fy + 0.07]], 0.010, 0.26, 0.003)));
  front('accent', both(xform(box(0.006, 0.006, 0.26), { pos: [hw + 0.002, fy + 0.02, z0 + 0.28] })));
  return { rear: rear.list, front: front.list, nodes: [] };
}
/** No separate aero kit: the body carries its own tail lip. */
const integral = () => ({ rear: [], front: [], nodes: [] });
export const WINGS = Object.freeze({ integral, halo_blade: blade, low_drag_fin: fin, tri_wing_downforce: tri, active_canards: canards });

/** Wishbones of one corner in arm space: origin on the inner hinge line at mid height, +X outward. len is hinge to upright. */
export function wishbones(len, dyLo, dyHi) {
  const parts = [];
  for (const y of [dyLo, dyHi]) for (const z of [-0.20, 0.17]) parts.push(rod([0, y, z], [len, y * 0.9, 0], 0.011, 6));
  parts.push(rod([len * 0.82, dyLo * 0.9, 0.02], [0.03, dyHi + 0.05, 0.04], 0.009, 6));
  return tag(merge(parts), 'carbon');
}
