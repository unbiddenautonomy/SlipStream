// Halo GT: an enveloping mid-engined hypercar body (closed wheels), drawn as ONE skin from character lines (carSkin.js).
// The lines are the data of the design. They were fitted to the side and top outlines of the reference body sheet:
// 3.88 m long, 1.91 m wide, axles at 22% and 82.5% of the length, heights scaled by 0.86 to stay under the envelope's top.
// The chassis carries its own axles and half width (hard.axle, hard.halfWidth); every bolt-on part fits to its hardpoints.
import { skinDef, skin, skinCap, skinPath } from './carSkin.js';
import { box, rbox, tube, plateYZ, plateXZ, plateXY, sweepX, merge, both, xform } from './carGeo.js';
import { tag } from './carMaterial.js';

const D = Math.PI / 180, Z0 = -1.94, Z1 = 1.90, FLOOR = -0.22, AXLE = { f: -1.09, r: 1.26 }, HALF = 0.955;
const ARCH = [{ z: AXLE.f, y: 0.0, r: 0.385 }, { z: AXLE.r, y: 0.02, r: 0.405 }];
const ENGINE = { color: 0x1f242b, metal: 0.15, rough: 0.28 };   // the engine cover: smoked glass
const CANOPY = { color: 0x10141a, metal: 0.7, rough: 0.10 };    // tinted glass that still shows the room
// Character lines, centre outward. Keys are [z, value]; x is the half width before the plan taper, y the height.
export const HALO_LINES = [
  { name: 'centre', x: 0,
    y: [[-1.94, 0.10], [-1.75, 0.22], [-1.55, 0.30], [-1.36, 0.36], [-1.09, 0.41], [-0.78, 0.44], [-0.62, 0.51], [-0.43, 0.63], [-0.33, 0.695], [-0.14, 0.725], [-0.04, 0.74], [0.30, 0.74], [0.62, 0.71], [0.80, 0.65], [0.97, 0.57], [1.26, 0.50], [1.55, 0.47], [1.90, 0.47]] },
  { name: 'roof edge', s: 0.8,       // edge of the windscreen top, of the white roof spine, then of the engine cover
    x: [[-1.94, 0.22], [-1.09, 0.24], [-0.78, 0.24], [-0.45, 0.20], [-0.12, 0.13], [0.60, 0.13], [0.80, 0.24], [1.30, 0.24], [1.60, 0.20], [1.90, 0.30]],
    y: [[-1.94, 0.10], [-1.75, 0.215], [-1.55, 0.295], [-1.36, 0.355], [-1.09, 0.405], [-0.78, 0.435], [-0.62, 0.50], [-0.43, 0.615], [-0.33, 0.68], [-0.14, 0.715], [-0.04, 0.73], [0.30, 0.73], [0.62, 0.70], [0.80, 0.64], [0.97, 0.565], [1.26, 0.50], [1.55, 0.47], [1.90, 0.47]] },
  { name: 'belt', s: 0.5,            // foot of the side glass, then the outer edge of the engine bay
    x: [[-1.94, 0.42], [-1.09, 0.44], [-0.78, 0.40], [-0.45, 0.56], [0.0, 0.62], [0.35, 0.58], [0.62, 0.44], [0.85, 0.36], [1.30, 0.34], [1.60, 0.30], [1.90, 0.45]],
    y: [[-1.94, 0.10], [-1.75, 0.21], [-1.55, 0.29], [-1.36, 0.35], [-1.09, 0.40], [-0.78, 0.43], [-0.40, 0.50], [0.0, 0.54], [0.40, 0.56], [0.62, 0.60], [0.97, 0.575], [1.26, 0.51], [1.55, 0.48], [1.90, 0.475]] },
  { name: 'valley',                  // between cabin and fender; the inner flank of the rear haunch
    x: [[-1.94, 0.55], [-1.09, 0.58], [-0.78, 0.64], [-0.20, 0.70], [0.40, 0.68], [0.80, 0.58], [1.26, 0.55], [1.90, 0.60]],
    y: [[-1.94, 0.10], [-1.75, 0.22], [-1.55, 0.31], [-1.36, 0.40], [-1.09, 0.46], [-0.78, 0.44], [-0.40, 0.40], [0.0, 0.40], [0.40, 0.44], [0.70, 0.52], [0.97, 0.57], [1.26, 0.57], [1.55, 0.53], [1.90, 0.49]] },
  { name: 'crest',                   // top of the fenders
    x: [[-1.94, 0.72], [-1.09, 0.79], [-0.50, 0.75], [0.20, 0.75], [0.90, 0.80], [1.26, 0.81], [1.90, 0.80]],
    y: [[-1.94, 0.10], [-1.75, 0.25], [-1.55, 0.34], [-1.36, 0.44], [-1.09, 0.53], [-0.89, 0.53], [-0.60, 0.47], [-0.20, 0.42], [0.30, 0.44], [0.70, 0.54], [0.97, 0.595], [1.26, 0.61], [1.55, 0.57], [1.75, 0.545], [1.90, 0.52]] },
  { name: 'shoulder', arch: true, s: 0.6,   // where the top turns into the side
    x: [[-1.94, 0.88], [-1.09, 0.925], [-0.50, 0.85], [0.20, 0.855], [0.90, 0.93], [1.26, 0.945], [1.90, 0.93]],
    y: [[-1.94, 0.08], [-1.75, 0.20], [-1.55, 0.28], [-1.36, 0.37], [-1.09, 0.45], [-0.89, 0.45], [-0.60, 0.38], [-0.20, 0.33], [0.30, 0.35], [0.70, 0.45], [0.97, 0.51], [1.26, 0.53], [1.55, 0.49], [1.75, 0.46], [1.90, 0.43]] },
  { name: 'side', arch: true,        // the widest line; scooped in between the wheels
    x: [[-1.94, 0.94], [-1.09, 0.94], [-0.60, 0.875], [-0.10, 0.86], [0.50, 0.92], [1.10, 0.955], [1.90, 0.955]],
    y: [[-1.94, 0.02], [-1.09, 0.18], [-0.70, 0.20], [-0.10, 0.16], [0.40, 0.18], [1.26, 0.24], [1.90, 0.20]] },
  { name: 'wedge', arch: true, s: 0.4,   // lower edge of the dark wedge behind the front wheel; it closes on the side line at mid door
    x: [[-1.94, 0.93], [-1.09, 0.94], [-0.75, 0.90], [-0.55, 0.72], [-0.10, 0.74], [0.40, 0.905], [1.00, 0.95], [1.26, 0.955], [1.90, 0.955]],
    y: [[-1.94, -0.02], [-1.09, 0.04], [-0.70, -0.02], [-0.20, 0.06], [0.40, 0.18], [1.26, 0.24], [1.90, 0.20]] },
  { name: 'rocker', arch: true, s: 0.7,
    x: [[-1.94, 0.92], [-1.09, 0.935], [-0.75, 0.90], [-0.55, 0.76], [-0.10, 0.79], [0.60, 0.88], [1.00, 0.935], [1.90, 0.945]],
    y: [[-1.94, -0.12], [-1.09, -0.10], [0.0, -0.11], [1.40, -0.10], [1.90, -0.04]] },
  { name: 'sill', arch: true,
    x: [[-1.94, 0.90], [-1.09, 0.92], [-0.75, 0.89], [-0.55, 0.80], [-0.10, 0.83], [0.60, 0.89], [1.00, 0.925], [1.90, 0.93]],
    y: [[-1.94, -0.20], [-1.70, FLOOR], [1.50, FLOOR], [1.90, -0.14]] },
];
// The plan taper, from the top view's outline: a rounded nose and rounded tail corners.
const TAPER = [[-1.94, 0.40], [-1.85, 0.55], [-1.75, 0.70], [-1.66, 0.81], [-1.55, 0.885], [-1.36, 0.965], [-1.10, 1], [1.40, 1], [1.55, 0.95], [1.75, 0.86], [1.90, 0.76]];
// The paint map: [strip (the band outside line k), z from, z to, surface]. The first match wins; the rest is paint.
const PAINT = [
  [0, -0.78, -0.10, CANOPY, 0.008],  // windscreen
  [1, -0.78, 0.62, CANOPY, 0.008],   // side glass and the glass roof beside the white spine
  [0, 0.74, 1.50, ENGINE, 0.05],     // engine cover, sunk into the deck
  [0, 1.50, 1.58, 'steel', 0.05], [1, 0.74, 1.58, 'steel', 0.05],       // its frame
  [2, -1.52, -1.28, 'black', 0.04],  // bonnet vents
  [6, -0.72, 0.40, 'black', 0.035],  // the wedge behind the front wheel
  [8, -0.75, 0.95, 'carbon', 0],     // rocker
  [5, 0.58, 0.76, 'black', 0.05],    // side intake under the haunch
  [2, 1.34, 1.62, 'black', 0.04],    // deck vents inboard of the haunches
];

export function haloGt(q) {
  const list = [], add = (surf, g) => { if (g) list.push(tag(g, surf)); return add; };
  const k = q.sides / 32, sk = skinDef({ lines: HALO_LINES, n: [6, 6, 5, 5, 5, 5, 3, 3, 3].map((n) => Math.max(1, Math.round(n * k))), taper: TAPER, arches: ARCH, z0: Z0, z1: Z1 });
  const surfs = ['paint', ...new Set(PAINT.map((p) => p[3]))], surf = (strip, z) => { for (const [s, a, b, what] of PAINT) if (s === strip && z > a && z < b) return surfs.indexOf(what); return 0; };
  const depth = surfs.map((sf) => (sf === 'paint' ? 0 : Math.max(...PAINT.filter((p) => p[3] === sf).map((p) => p[4] || 0))));
  const parts = skin(sk, surf, { ds: q.ds * 0.45, dsArch: q.fine ? 0.016 : 0.05, cuts: PAINT.flatMap((p) => [p[1], p[2]]), inset: (i) => depth[i], wall: 'wall' });
  for (const i of Object.keys(parts)) add(i === 'wall' ? 'black' : surfs[i], parts[i]);
  add('paint', skinCap(sk, Z0, -1, FLOOR))('paint', skinCap(sk, Z1, 1, FLOOR));

  // louvres across the engine cover
  { const bars = []; for (const z of [0.92, 1.04, 1.16, 1.28, 1.40]) { const S = sk.section(z); bars.push(xform(box(2 * S[1][0] - 0.03, 0.008, 0.04), { rot: [0.18, 0, 0], pos: [0, S[0][1] - 0.03, z] })); } add('carbon', merge(bars)); }
  // light strips: along the wedge and along the sill
  for (const side of [1, -1]) {
    const a = [], b = []; for (let i = 0; i <= 10; i++) { a.push([-0.66 + 0.9 * i / 10, 7, 0.0]); b.push([-0.60 + 1.4 * i / 10, 8, 0.05]); }
    add('accent', merge([tube(skinPath(sk, a, 0.004, side), 0.006, 5), tube(skinPath(sk, b, 0.004, side), 0.005, 5)]));
  }
  // under the skin: floor, wheel wells, a dark core so that no opening shows daylight
  const edge = [[0.36, -1.92], [0.72, -1.72], [0.86, -1.45], [0.88, -0.80], [0.78, -0.55], [0.82, -0.10], [0.88, 0.60], [0.90, 1.50], [0.72, 1.88]];
  add('carbon', plateXZ(edge.concat(edge.slice().reverse().map(([x, z]) => [-x, z])), 0.03, FLOOR - 0.03, 0.006));
  for (const a of ARCH) {
    add('black', both(sweepX([[0.60, a.r + 0.004], [0.89, a.r + 0.004], [0.89, a.r - 0.004], [0.60, a.r - 0.004]], -92 * D, 92 * D, q.fine ? 20 : 10, false).translate(0, a.y, a.z)));
    add('black', both(xform(box(0.02, 0.30, 0.80), { pos: [0.59, a.y - 0.08, a.z] })));
  }
  add('black', xform(box(1.30, 0.24, 3.30), { pos: [0, -0.06, 0] }));

  // ---- tail panel (z = Z1, facing rearward): a dark back wall, and a body-colour frame standing 6 cm proud of it, so the two
  // corner vents and the bay of the drive module are real openings
  const zt = Z1, T = 0.035;
  add('black', plateXY([[-0.70, 0.43], [0.70, 0.43], [0.71, 0.0], [0.64, FLOOR], [-0.64, FLOOR], [-0.71, 0.0]], 0.006, zt, 0.002));
  const post = (x0, x1, y0, y1, slant = 0) => plateXY([[x0 + slant, y0], [x1 + slant, y0], [x1, y1], [x0, y1]], T, zt, 0.008);
  add('paint', plateXY([[-0.70, 0.385], [0.70, 0.385], [0.66, 0.455], [-0.66, 0.455]], T, zt, 0.01));                 // top bar under the deck edge
  add('paint', both(merge([post(0.665, 0.715, 0.03, 0.39), post(0.27, 0.33, 0.03, 0.39, -0.03), plateXY([[0.24, -0.02], [0.715, -0.02], [0.715, 0.05], [0.25, 0.05]], T, zt, 0.008)])));
  add('tail', both(xform(rbox(0.26, 0.012, 0.012, 0.005, 1), { pos: [0.50, 0.42, zt + T + 0.002] })));
  add('accent', both(tube([[0.345, 0.375, zt + T], [0.655, 0.375, zt + T], [0.655, 0.06, zt + T], [0.315, 0.06, zt + T], [0.345, 0.375, zt + T]], 0.008, 6)));
  const louvres = []; for (let i = 0; i < 4; i++) louvres.push(xform(box(0.32, 0.01, 0.05), { rot: [0.5, 0, 0], pos: [0.50, 0.32 - i * 0.07, zt + 0.03] }));
  add('carbon', both(merge(louvres)));
  add('carbon', plateXY([[-0.66, -0.02], [0.66, -0.02], [0.62, FLOOR - 0.01], [-0.62, FLOOR - 0.01]], 0.02, zt, 0.003));
  const fins = []; for (const x of [-0.50, -0.34, -0.18, 0.18, 0.34, 0.50]) fins.push(plateYZ([[zt - 0.30, FLOOR - 0.03], [zt + 0.09, FLOOR + 0.0], [zt + 0.09, FLOOR + 0.13], [zt - 0.02, FLOOR + 0.17]], 0.012, x, 0.003));
  add('carbon', merge(fins));

  // ---- nose: a low intake and slim head lamps on the fender fronts
  add('black', plateXY([[-0.30, -0.16], [-0.25, -0.04], [0.25, -0.04], [0.30, -0.16]], 0.01, Z0 - 0.008, 0.003));
  for (const side of [1, -1]) add('head', tube(skinPath(sk, [[-1.80, 3, 0.6], [-1.72, 4, 0.2], [-1.62, 4, 0.8]], 0.004, side), 0.011, 6));

  return { list, hard: { axle: AXLE, halfWidth: HALF, frontNose: [0, -0.10, Z0 + 0.04], wingMount: [0, 0.485, 1.62], rearCore: [0, 0.17, Z1 + 0.03], noseHalf: 0.40, trail: [0.70, -0.10, Z1 + 0.01], pivot: { f: [0.34, -0.10, 0.08], r: [0.42, -0.10, 0.10] } }, fender: { style: 'body', over: 0.04 } };
}
