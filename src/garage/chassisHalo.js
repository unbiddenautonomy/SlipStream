// Halo GT: an enveloping mid-engined hypercar body (closed wheels), drawn as ONE skin from character lines (carSkin.js).
// The lines are the data of the design; everything else (glass, vents, the tail panel) is placed on them.
import { skinDef, skin, skinCap, skinPath } from './carSkin.js';
import { loft, rbox, box, tube, plateYZ, plateXZ, plateXY, sweepX, merge, mirrorX, both, xform } from './carGeo.js';
import { tag } from './carMaterial.js';

// The lines below were drawn on the standard 4.2 x 1.8 m plan. The reference car is shorter and wider than that, so the plan
// is scaled: KZ along the car, KX across it. The axles and the half width follow (hard.axle, hard.halfWidth).
const KZ = 0.92, KX = 1.055, zz = (z) => z * KZ, xx = (x) => x * KX;
const D = Math.PI / 180, Z0 = zz(-2.08), Z1 = zz(1.95), FLOOR = -0.20, AXLE = { f: zz(-1.30), r: zz(1.25) }, HALF = xx(0.9);
const ARCH = [{ z: AXLE.f, y: 0.0, r: 0.385 }, { z: AXLE.r, y: 0.03, r: 0.415 }];
const ENGINE = { color: 0x1f242b, metal: 0.15, rough: 0.28 };   // the engine cover: lighter smoked glass
const CANOPY = { color: 0x10141a, metal: 0.7, rough: 0.10 };   // tinted glass that still shows the room
// Character lines, centre outward. Keys are [z, value]; x is the half width before the plan taper, y the height.
export const HALO_LINES = [
  { name: 'centre', x: 0,
    y: [[-2.08, -0.04], [-1.95, 0.04], [-1.6, 0.12], [-1.3, 0.16], [-0.95, 0.24], [-0.55, 0.53], [-0.2, 0.715], [0.15, 0.72], [0.5, 0.66], [0.85, 0.53], [1.25, 0.43], [1.65, 0.38], [1.95, 0.375]] },
  { name: 'roof edge', s: 0.8,       // edge of the roof band, then of the engine glass
    x: [[-2.08, 0.22], [-1.3, 0.26], [-0.95, 0.30], [-0.55, 0.36], [-0.2, 0.37], [0.3, 0.31], [0.55, 0.24], [0.70, 0.19], [1.26, 0.27], [1.6, 0.34], [2.03, 0.42]],
    y: [[-2.08, -0.045], [-1.95, 0.035], [-1.6, 0.11], [-1.3, 0.15], [-0.95, 0.23], [-0.55, 0.50], [-0.2, 0.68], [0.15, 0.685], [0.5, 0.635], [0.85, 0.52], [1.25, 0.425], [1.65, 0.38], [1.95, 0.375]] },
  { name: 'belt', s: 0.5,            // foot of the side glass, then the outer edge of the engine bay
    x: [[-2.08, 0.42], [-1.3, 0.46], [-0.95, 0.50], [-0.55, 0.56], [-0.1, 0.57], [0.35, 0.52], [0.62, 0.40], [0.78, 0.29], [1.30, 0.37], [1.6, 0.44], [2.03, 0.50]],
    y: [[-2.08, -0.05], [-1.95, 0.025], [-1.6, 0.10], [-1.3, 0.135], [-0.95, 0.21], [-0.55, 0.36], [-0.1, 0.44], [0.35, 0.47], [0.62, 0.50], [0.85, 0.505], [1.25, 0.42], [1.65, 0.38], [1.95, 0.375]] },
  { name: 'valley',                  // between cabin and fender; the inner flank of the rear haunch
    x: [[-2.08, 0.55], [-1.3, 0.56], [-0.95, 0.62], [-0.3, 0.68], [0.4, 0.66], [0.8, 0.54], [1.25, 0.52], [2.03, 0.58]],
    y: [[-2.08, -0.055], [-1.95, 0.03], [-1.6, 0.33], [-1.3, 0.41], [-0.95, 0.29], [-0.55, 0.29], [-0.1, 0.32], [0.35, 0.38], [0.7, 0.47], [1.0, 0.52], [1.3, 0.52], [1.7, 0.43], [1.95, 0.38]] },
  { name: 'crest',                   // top of the fenders
    x: [[-2.08, 0.70], [-1.3, 0.76], [-0.6, 0.72], [0.2, 0.72], [0.9, 0.77], [1.25, 0.78], [2.03, 0.77]],
    y: [[-2.08, -0.06], [-1.95, 0.06], [-1.65, 0.38], [-1.3, 0.475], [-0.95, 0.40], [-0.5, 0.30], [-0.1, 0.29], [0.35, 0.37], [0.75, 0.53], [1.25, 0.60], [1.7, 0.50], [1.95, 0.40]] },
  { name: 'shoulder', arch: true, s: 0.6,   // where the top turns into the side
    x: [[-2.08, 0.84], [-1.3, 0.885], [-0.6, 0.82], [0.2, 0.82], [0.9, 0.885], [1.25, 0.895], [2.03, 0.88]],
    y: [[-2.08, -0.07], [-1.95, 0.02], [-1.65, 0.33], [-1.3, 0.415], [-0.95, 0.34], [-0.5, 0.22], [-0.1, 0.21], [0.35, 0.28], [0.75, 0.43], [1.25, 0.50], [1.7, 0.43], [1.95, 0.33]] },
  { name: 'side', arch: true,        // the widest line; scooped in between the wheels
    x: [[-2.08, 0.87], [-1.3, 0.90], [-0.95, 0.88], [-0.7, 0.68], [-0.2, 0.70], [0.5, 0.82], [0.9, 0.89], [1.25, 0.90], [2.03, 0.895]],
    y: [[-2.08, -0.10], [-1.3, 0.10], [-0.9, 0.12], [-0.3, 0.10], [0.3, 0.10], [1.25, 0.16], [2.03, 0.12]] },
  { name: 'wedge', arch: true, s: 0.4,   // lower edge of the dark wedge behind the front wheel; it closes on the side line at mid door
    x: [[-2.08, 0.865], [-1.3, 0.90], [-0.95, 0.875], [-0.7, 0.66], [-0.2, 0.69], [0.3, 0.775], [0.5, 0.82], [0.9, 0.89], [1.25, 0.90], [2.03, 0.895]],
    y: [[-2.08, -0.12], [-1.3, 0.0], [-0.9, -0.05], [-0.3, 0.02], [0.3, 0.10], [1.25, 0.16], [2.03, 0.12]] },
  { name: 'rocker', arch: true, s: 0.7,
    x: [[-2.08, 0.86], [-1.3, 0.895], [-0.95, 0.87], [-0.7, 0.72], [-0.2, 0.75], [0.5, 0.84], [0.9, 0.885], [1.25, 0.895], [2.03, 0.89]],
    y: [[-2.08, -0.15], [-1.3, -0.10], [0.0, -0.11], [1.5, -0.10], [2.03, -0.06]] },
  { name: 'sill', arch: true,
    x: [[-2.08, 0.84], [-1.3, 0.88], [-0.95, 0.86], [-0.7, 0.74], [-0.2, 0.78], [0.5, 0.85], [0.9, 0.875], [1.25, 0.88], [2.03, 0.87]],
    y: [[-2.08, -0.19], [-1.8, FLOOR], [1.6, FLOOR], [1.95, -0.14]] },
];
const TAPER = [[-2.08, 0.62], [-1.98, 0.82], [-1.8, 0.94], [-1.55, 1], [1.6, 1], [1.85, 0.975], [1.95, 0.94]];
// The paint map: [strip (the band outside line k), z from, z to, surface]. The first match wins; the rest is paint.
const PAINT = [
  [0, -0.92, -0.25, CANOPY],        // windscreen
  [1, -0.92, 0.62, CANOPY],         // side glass
  [0, 0.62, 1.26, ENGINE],          // engine cover
  [0, 1.26, 1.34, 'steel'], [1, 0.62, 1.34, 'steel'],     // its frame
  [2, 1.50, 1.80, 'black'],          // deck vents inboard of the haunches
  [6, -0.93, 0.30, 'black'],         // the wedge behind the front wheel
  [8, -0.93, 0.90, 'carbon'],        // rocker
  [5, 0.56, 0.82, 'black'],          // side intake under the haunch
];

export function haloGt(q) {
  const list = [], add = (surf, g) => { if (g) list.push(tag(g, surf)); return add; };
  const k = q.sides / 32, sk = skinDef({ lines: HALO_LINES.map((l) => ({ ...l, x: l.x === 0 ? 0 : l.x.map(([z, v]) => [zz(z), xx(v)]), y: l.y.map(([z, v]) => [zz(z), v]) })), n: [4, 4, 3, 3, 3, 3, 2, 2, 2].map((n) => Math.max(1, Math.round(n * k))), taper: TAPER.map(([z, v]) => [zz(z), v]), arches: ARCH, z0: Z0, z1: Z1 });
  const surfs = ['paint', ...new Set(PAINT.map((p) => p[3]))], surf = (strip, z) => { for (const [s, a, b, what] of PAINT) if (s === strip && z > zz(a) && z < zz(b)) return surfs.indexOf(what); return 0; };
  const parts = skin(sk, surf, { ds: q.ds * 0.7, dsArch: q.fine ? 0.022 : 0.05, cuts: PAINT.flatMap((p) => [zz(p[1]), zz(p[2])]) });
  for (const i of Object.keys(parts)) add(surfs[i], parts[i]);
  add('paint', skinCap(sk, Z0, -1, FLOOR))('paint', skinCap(sk, Z1, 1, FLOOR));

  // the roof band runs on as a tongue over the engine glass
  const top = (z) => sk.section(z)[0][1];
  add('paint', loft([[0.35, 0.28], [0.60, 0.235], [0.82, 0.17], [0.93, 0.08]].map(([z, w]) => ({ z: zz(z), w: xx(w), y0: top(zz(z)) - 0.045, y1: top(zz(z)) + 0.012, pt: 2.4, pb: 2, f: 0.3 })), { ds: q.ds, sides: Math.round(q.sides * 0.6) }));

  // louvres across the engine cover
  { const bars = []; for (const z of [1.00, 1.08, 1.16, 1.24]) { const S = sk.section(zz(z)); bars.push(xform(box(2 * S[1][0] - 0.03, 0.008, 0.035), { rot: [0.18, 0, 0], pos: [0, S[0][1] + 0.008, zz(z)] })); } add('carbon', merge(bars)); }
  // under the skin: floor, wheel wells, a dark core so that no opening shows daylight
  const edge = [[0.50, -2.06], [0.76, -1.90], [0.84, -1.60], [0.84, -0.95], [0.72, -0.70], [0.78, 0.0], [0.84, 0.70], [0.84, 1.90], [0.78, 2.02]];
  { const e = edge.map(([x, z]) => [xx(x), zz(z)]); add('carbon', plateXZ(e.concat(e.slice().reverse().map(([x, z]) => [-x, z])), 0.03, FLOOR - 0.03, 0.006)); }
  for (const a of ARCH) {
    add('black', both(sweepX([[xx(0.57), a.r + 0.004], [xx(0.845), a.r + 0.004], [xx(0.845), a.r - 0.004], [xx(0.57), a.r - 0.004]], -92 * D, 92 * D, q.fine ? 20 : 10, false).translate(0, a.y, a.z)));
    add('black', both(xform(box(0.02, 0.30, 0.80), { pos: [xx(0.56), a.y - 0.08, a.z] })));
  }
  add('black', xform(box(1.30, 0.24, 3.30), { pos: [0, -0.06, 0] }));

  // ---- the tail lip: a wedge over the tail panel, from haunch to haunch
  add('paint', plateYZ([[Z1 - 0.26, 0.36], [Z1 + 0.10, 0.445], [Z1 + 0.105, 0.42], [Z1, 0.365]], xx(1.44), 0, 0.006));
  // ---- tail panel (z = Z1, facing rearward)
  const zt = Z1, vent = [[0.75, 0.29], [0.46, 0.29], [0.37, 0.07], [0.52, -0.03], [0.75, -0.03]];
  const X = (pts) => pts.map(([x, ...r]) => [xx(x), ...r]);
  add('black', both(plateXY(X(vent), 0.012, zt - 0.004, 0.003)));
  add('accent', both(tube(X([[0.58, 0.30, zt + 0.012], [0.762, 0.30, zt + 0.012], [0.762, -0.042, zt + 0.012], [0.515, -0.042, zt + 0.012], [0.36, 0.065, zt + 0.012]]), 0.011, 6)));
  const louvres = []; for (let i = 0; i < 3; i++) louvres.push(xform(box(0.26, 0.008, 0.01), { pos: [xx(0.61), 0.22 - i * 0.075, zt + 0.011] }));
  add('carbon', both(merge(louvres)));
  add('carbon', plateXY(X([[-0.47, -0.10], [-0.30, 0.01], [0.30, 0.01], [0.47, -0.10], [0.47, FLOOR - 0.01], [-0.47, FLOOR - 0.01]]), 0.014, zt - 0.004, 0.003));
  add('accent', tube([[-0.20, -0.01, zt + 0.014], [-0.12, -0.11, zt + 0.014], [0.12, -0.11, zt + 0.014], [0.20, -0.01, zt + 0.014]], 0.009, 6));
  const fins = []; for (const x of [-0.42, -0.28, -0.14, 0.14, 0.28, 0.42]) fins.push(plateYZ([[zt - 0.30, FLOOR - 0.03], [zt + 0.05, FLOOR + 0.0], [zt + 0.05, FLOOR + 0.11], [zt - 0.02, FLOOR + 0.13]], 0.012, x, 0.003));
  add('carbon', merge(fins));
  add('black', xform(box(xx(1.50), 0.03, 0.012), { pos: [0, 0.345, zt + 0.002] }))('tail', both(xform(rbox(0.28, 0.007, 0.012, 0.003, 1), { pos: [xx(0.58), 0.345, zt + 0.006] })));
  // rear splitter under the panel
  add('carbon', plateXZ([[-0.80, zt - 0.20], [-0.80, zt + 0.04], [0.80, zt + 0.04], [0.80, zt - 0.20]], 0.022, FLOOR - 0.03, 0.005));

  // ---- nose: a low intake and slim head lamps on the fender fronts
  add('black', plateXY([[-0.36, -0.165], [-0.30, -0.075], [0.30, -0.075], [0.36, -0.165]], 0.01, Z0 - 0.008, 0.003));
  for (const side of [1, -1]) add('head', tube(skinPath(sk, [[zz(-1.93), 3, 0.75], [zz(-1.86), 4, 0.25], [zz(-1.80), 4, 0.75]], 0.004, side), 0.011, 6));
  add('carbon', plateXZ([[-0.50, Z0 + 0.30], [-0.44, Z0 - 0.02], [0.44, Z0 - 0.02], [0.50, Z0 + 0.30]], 0.018, FLOOR - 0.03, 0.004));

  return { list, hard: { axle: AXLE, halfWidth: HALF, frontNose: [0, -0.10, Z0 + 0.03], wingMount: [0, 0.40, Z1 - 0.10], rearCore: [0, 0.0, Z1 - 0.30], noseHalf: 0.45, trail: [xx(0.78), -0.12, Z1 + 0.01], pivot: { f: [0.34, -0.10, 0.08], r: [0.42, -0.10, 0.10] } }, fender: { style: 'body', over: 0.04 } };
}
