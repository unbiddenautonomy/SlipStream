// src/garage/jetStandard.js — reads a jet's saved model files (contract set 11: JET_MOUNTS, JET_PART_NODES,
// JET_KIT_SLOTS, JET_MATERIALS) into the records the jet assembler builds a jet from. Pure three.js: no file access,
// no DOM. It is the jet's side of partStandard.js and uses its mesh reader.
//
//   readAirframe(object)             -> { airframe, issues: { errors, warnings } }   the loaded glTF scene; null on an error
//   adoptAirframe(id, object)        -> the same, and `id` is then drawn from the file (createJetPartKit().airframe(id))
//   adoptAirframeFar(id, object)     -> { ok, issues }   a reduced copy of an adopted airframe, for jets far from the camera
//   adoptedAirframe(id), dropAirframe(id)
//   readJetPart(slot, object)        -> { part, issues }   a wing, nozzle or fin file; part is null on an error
//   adoptJetPart(slot, id, object), adoptJetPartFar(slot, id, object), adoptedJetPart(slot, id), dropJetPart(slot, id)
//   jetPartKind(object)              -> 'airframe' | 'wings' | 'nozzle' | 'fins' | null
//   mirrorJet(geometry)              -> the right-hand copy of a left-hand part
//
// The airframe record: { pieces, panes, brake, mounts, shape, ownOnly, box, far, panelMap }
//   pieces   { body: geometry, <kit slot>: geometry }      jet space, tagged for the shared car material; never 'airbrake'
//   panes    [{ piece, geo, opacity }]                     see-through glass, drawn apart at its saved opacity
//   brake    { geo, pos, rest, open } | null               the air brake about its hinge: where the hinge is, its angle when
//                                                          closed (0 for a file: it is saved closed) and how far it opens
//   mounts   { wing: { pos, quat, chord } | null,          the LEFT wing's face; the right is its mirror image
//              fins: [{ pos, quat, chord, pair }],         pair: true for the left fin of a pair, false for one on the centre line
//              engines: [{ pos, quat, radius }] }          one per engine, by x
//   shape    'round' | 'rect' | 'tri'                      the outline of its engine faces
//   ownOnly  ['wings' | 'nozzle' | 'fins', ...]            the slots where this airframe takes only the part made for it
//   far      { pieces, panes, brake } | null               the reduced copy (adoptAirframeFar)
// The part records, each in its own space (the origin of its node); `far` is the same record read from the reduced
// copy, or null; `ownOnly` is true for a part that goes only on the airframe it was made for:
//   wings    { geo, chord, reach, sweep, pivot, tip }      the left wing; reach: how far it goes toward -X
//   nozzle   { geo, radius, length, shape, flame: { pos, r, sx, sy }, gimbal }
//   fins     { geo, chord, height }                        the left fin, upright
import { Quaternion } from 'three';
import {
  JET_MOUNTS, JET_BODY_NODE, JET_KIT_SLOTS, JET_PART_NODES, JET_WING_PIVOT_NODE, JET_WING_TIP_NODE, JET_FLAME_NODE, JET_ENGINE_SHAPES, JET_ENGINE_MAX,
  JET_GIMBAL_MAX, JET_BRAKE_MAX, JET_SWEEP_MAX, JET_FOOTPRINT, JET_FIT_SLACK, CAR_OWN_ONLY, kitNodeName, jetMaterialRole,
} from '../contracts.js';
import { SURF } from './carMaterial.js';
import { gather, join, sizes, ownFlag, worldPos, boxOf, mirrorIndexed } from './partStandard.js';

const DEG = Math.PI / 180;
/**
 * The lamp slot a navigation light is tagged with until its side is known. The jet's lamps are: 1 red (navigation
 * left, and every tail light), 2 green (navigation right), 3 the glow colour. The shader reads 1.25 as 1.
 */
export const NAV_LAMP = 1.25;
const LENS = Object.freeze({ color: 0x101010, metal: 0, rough: 0.3 });
// An airframe is in jet space, so its paint takes the decal; a part is in a space of its own and does not.
const SURFACES = (paint) => Object.freeze({
  paint, trim: SURF.paint2, accent: SURF.detail, glass: SURF.glass, glow: SURF.accent,
  lamp_nav: { color: 0x100606, metal: 0, rough: 0.3, lamp: NAV_LAMP }, lamp_tail: { color: 0x100404, metal: 0, rough: 0.3, lamp: 1 }, lamp_head: LENS,
});
const BODY_SURF = SURFACES(SURF.paint), PART_SURF = SURFACES(SURF.panel);
const BODY_OPTS = { roleOf: jetMaterialRole, surfaceOf: (role) => BODY_SURF[role] }, PART_OPTS = { roleOf: jetMaterialRole, surfaceOf: (role) => PART_SURF[role] };
const NO_HEAD = 'a jet has no head lamps: ss_lamp_head is drawn as a dark lens';

/** Gives every navigation light whose x passes `right` the right-hand lamp (green); the others keep the left (red). */
function navSide(g, right) {
  const su = g.attributes.aSurf.array, p = g.attributes.position.array;
  for (let i = 3, v = 0; i < su.length; i += 4, v += 3) if (su[i] === NAV_LAMP && right(p[v])) su[i] = 2;
  return g;
}
/** The right-hand copy of a left-hand wing or fin: mirrored left to right, its faces still outward, its navigation light green. */
export const mirrorJet = (g) => navSide(mirrorIndexed(g), () => true);

/** The smallest and largest coordinate (axis 0, 1 or 2) of the vertices that pass `keep(x, y, z)`, or null when none does. */
function span(g, axis, keep) {
  const p = g.attributes.position.array; let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < p.length; i += 3) { if (!keep(p[i], p[i + 1], p[i + 2])) continue; const v = p[i + axis]; if (v < lo) lo = v; if (v > hi) hi = v; }
  return hi >= lo ? [lo, hi] : null;
}
/** An angle saved in degrees as a custom property, in radians and at most `max`; `def` (radians) when it is missing. */
function angle(node, key, def, max, errors) {
  const x = node.userData[key];
  if (x === undefined) return def;
  if (!(typeof x === 'number' && x >= 0 && Number.isFinite(x))) { errors.push(`${node.name}: ${key} must be a number of degrees, 0 or more, not ${JSON.stringify(x)}`); return def; }
  return Math.min(x * DEG, max);
}
const empty = (root, name) => { const n = root.getObjectByName(name); return n && !n.isMesh ? n : null; };
const freeAll = (lists) => { for (const l of lists) for (const g of l || []) g.dispose(); };

// ---------------------------------------------------------------------------------------------------------- airframe
export function readAirframe(object) {
  const errors = [], warnings = [], fail = () => ({ airframe: null, issues: { errors, warnings } });
  object.updateWorldMatrix(true, true);
  const W = JET_MOUNTS.wing, F = JET_MOUNTS.fin, E = JET_MOUNTS.engine, known = new Set([W.node, W.mirror, F.node, F.mirror, F.centre]), own = {};
  const node = (name) => empty(object, name);
  const pose = (n) => ({ pos: worldPos(n).toArray(), quat: n.getWorldQuaternion(new Quaternion()).toArray() });
  const seat = (n, def) => {
    const out = { ...def };
    for (const k of Object.keys(def)) {
      const x = n.userData[k];
      if (x === undefined) warnings.push(`${n.name} has no ${k}: its part is fitted to the standard's ${def[k]} m`);
      else if (typeof x === 'number' && x > 0 && Number.isFinite(x)) out[k] = x; else errors.push(`${n.name}: ${k} must be a positive number, not ${JSON.stringify(x)}`);
    }
    return out;
  };
  const flag = (n, slot) => { const f = ownFlag(n.userData[CAR_OWN_ONLY]); if (f === null) errors.push(`${n.name}: ${CAR_OWN_ONLY} must be 1 or true, not ${JSON.stringify(n.userData[CAR_OWN_ONLY])}`); else (own[slot] ??= []).push(f); };
  /** The left marker of a mirrored pair. The right one is not needed; one that is there must be the mirror image. */
  const left = (M) => {
    const n = node(M.node), r = node(M.mirror);
    if (!n) { if (r) errors.push(`${M.mirror} without ${M.node}: mark the left one, the right is its mirror image`); return null; }
    const m = { ...pose(n), ...seat(n, M.seat) }; flag(n, M.slot);
    if (!(m.pos[0] < 0)) errors.push(`${M.node} must be on the left (-X)`);
    if (r) { const p = worldPos(r); if (Math.abs(p.x + m.pos[0]) > 0.005 || Math.abs(p.y - m.pos[1]) > 0.005 || Math.abs(p.z - m.pos[2]) > 0.005) warnings.push(`${M.mirror} is not the mirror image of ${M.node}: it is ignored, the right side mirrors the left`); }
    return m;
  };
  const wing = left(W), fins = [], pair = left(F), single = node(F.centre);
  if (pair) fins.push({ ...pair, pair: true });
  if (single) { const m = { ...pose(single), ...seat(single, F.seat), pair: false }; flag(single, F.slot); if (Math.abs(m.pos[0]) > 0.005) warnings.push(`${F.centre} is not on the centre line (x = ${m.pos[0].toFixed(3)})`); fins.push(m); }
  const engines = []; let shape;
  for (let i = 1; i <= JET_ENGINE_MAX; i++) {
    const n = node(E.prefix + i); known.add(E.prefix + i); if (!n) continue;
    engines.push({ ...pose(n), ...seat(n, E.seat) }); flag(n, E.slot);
    if (shape === undefined && n.userData.shape !== undefined) shape = n.userData.shape;
  }
  if (!engines.length) errors.push(`no engine: an airframe needs ${E.prefix}1 (up to ${E.prefix}${JET_ENGINE_MAX}) at the centre of each engine's rear face`);
  if (shape === undefined) shape = JET_ENGINE_SHAPES[0]; else if (!JET_ENGINE_SHAPES.includes(shape)) { errors.push(`shape must be one of ${JET_ENGINE_SHAPES.join(', ')}, not ${JSON.stringify(shape)}`); shape = JET_ENGINE_SHAPES[0]; }
  engines.sort((a, b) => a.pos[0] - b.pos[0]);
  for (const slot of Object.keys(own)) if (new Set(own[slot]).size > 1) errors.push(`${CAR_OWN_ONLY} is on some ${slot} mounts and not on others: set it on all of them or on none`);
  const ownOnly = Object.keys(JET_PART_NODES).filter((slot) => own[slot] && own[slot].every(Boolean));
  const names = { [JET_BODY_NODE]: 'body', ...Object.fromEntries(JET_KIT_SLOTS.map((s) => [kitNodeName(s), s])) };
  object.traverse((o) => {
    if (/^mount_/.test(o.name) && !known.has(o.name)) warnings.push(`marker ${o.name} is not in the jet standard and is ignored`);
    if (/^kit_/.test(o.name) && !Object.hasOwn(names, o.name)) errors.push(`piece ${o.name} is not in the jet standard`);
  });
  // the air brake is read about its hinge, the origin of its node
  const hingeNode = object.getObjectByName(kitNodeName('airbrake')), hinge = hingeNode ? worldPos(hingeNode) : null;
  const { solid, glass, roles } = gather(object, names, `${JET_BODY_NODE} or a kit_ node`, errors, warnings, { panes: true, origins: hinge ? { airbrake: hinge } : null, ...BODY_OPTS });
  if (!solid.body) errors.push(`node ${JET_BODY_NODE} is missing or has no mesh`);
  if (!roles.has('paint')) errors.push('no material starts with ss_paint: the livery would colour nothing');
  if (roles.has('lamp_head')) warnings.push(NO_HEAD);
  if ([...glass.values()].some((p) => p.piece === 'airbrake')) errors.push('see-through glass on the air brake is not drawn: give it a solid material');
  if (hingeNode && !solid.airbrake) errors.push(`${kitNodeName('airbrake')} has no mesh`);
  const open = hingeNode ? angle(hingeNode, 'open', 50 * DEG, JET_BRAKE_MAX, errors) : 0;
  const box = boxOf(...Object.entries(solid).filter(([k]) => k !== 'airbrake').flatMap(([, l]) => l));
  if (solid.body && engines.some((e) => e.pos[2] <= (box.min.z + box.max.z) / 2)) errors.push('an engine is ahead of the middle of the body: the nose must point toward -Z');
  if (errors.length) { freeAll([...Object.values(solid), ...[...glass.values()].map((p) => p.list)]); return fail(); }
  const P = JET_FOOTPRINT, s = JET_FIT_SLACK, at = (v) => v.toFixed(2);
  if (box.min.z < P.nose - s || box.max.z > P.tail + s || box.max.z - box.min.z < 0.8 * (P.tail - P.nose)) warnings.push(`the body reaches from z = ${at(box.min.z)} to ${at(box.max.z)}: a jet is modelled ${at(P.tail - P.nose)} m long, from ${P.nose} to ${P.tail}`);
  if (Math.max(-box.min.x, box.max.x) > P.halfSpan + s) warnings.push(`the body is ${at(2 * Math.max(-box.min.x, box.max.x))} m wide: a jet with its wings is ${2 * P.halfSpan} m`);
  if (box.max.y > P.top + s || box.min.y < P.belly - 4 * s) warnings.push(`the body reaches from y = ${at(box.min.y)} to ${at(box.max.y)}: a jet is hit between ${P.belly} and ${P.top}`);
  const pieces = {}; let brake = null;
  for (const [k, l] of Object.entries(solid)) { const g = join(l); if (k === 'airbrake') brake = { geo: g, pos: hinge.toArray(), rest: 0, open }; else pieces[k] = navSide(g, (x) => x > 0); }
  const panes = [...glass.values()].map((p) => ({ piece: p.piece, opacity: p.opacity, geo: join(p.list) }));
  return { airframe: { pieces, panes, brake, mounts: { wing, fins, engines }, shape, ownOnly, box: { min: box.min.toArray(), max: box.max.toArray() }, far: null, panelMap: false }, issues: { errors, warnings } };
}

const airframes = new Map();
const freeSkin = (a) => { for (const g of Object.values(a.pieces)) g.dispose(); for (const p of a.panes) p.geo.dispose(); if (a.brake) a.brake.geo.dispose(); };
export function adoptAirframe(id, object) { const r = readAirframe(object); if (r.airframe) { dropAirframe(id); airframes.set(id, r.airframe); } return r; }
export const adoptedAirframe = (id) => airframes.get(id) || null;
export function dropAirframe(id) { const a = airframes.get(id); if (!a) return; freeSkin(a); if (a.far) freeSkin(a.far); airframes.delete(id); }
/**
 * Gives the airframe adopted under `id` its reduced copy: the same file saved with fewer triangles, drawn in its place
 * where a jet is far from the camera. It must have the same pieces, the same air brake and the same mounts.
 */
export function adoptAirframeFar(id, object) {
  const a = airframes.get(id), r = readAirframe(object), f = r.airframe, errors = [...r.issues.errors];
  if (!a) errors.push(`no airframe is adopted as ${id}`);
  if (a && f) {
    if (Object.keys(f.pieces).sort().join() !== Object.keys(a.pieces).sort().join() || !f.brake !== !a.brake) errors.push('the reduced copy does not have the same pieces as the airframe');
    const same = (p, q) => !!p === !!q && (!p || p.pos.every((v, i) => Math.abs(v - q.pos[i]) <= 0.001));
    const list = (m) => [m.wing, ...m.fins, ...m.engines], mine = list(a.mounts), theirs = list(f.mounts);
    if (mine.length !== theirs.length || mine.some((m, i) => !same(m, theirs[i]))) errors.push('the reduced copy\'s mounts are not where the airframe has them');
  }
  if (errors.length) { if (f) freeSkin(f); return { ok: false, issues: { errors, warnings: r.issues.warnings } }; }
  if (a.far) freeSkin(a.far);
  a.far = { pieces: f.pieces, panes: f.panes, brake: f.brake };
  return { ok: true, issues: { errors, warnings: r.issues.warnings } };
}

// ---------------------------------------------------------------------------------------------- wings, nozzles, fins
/** The meshes of a part file as one geometry about the origin of its node, or null with the reasons in `errors`. */
function partGeo(object, slot, errors, warnings) {
  object.updateWorldMatrix(true, true);
  const name = JET_PART_NODES[slot], root = object.getObjectByName(name);
  if (!root) { errors.push(`node ${name} is missing`); return null; }
  const o = worldPos(root), { solid, roles } = gather(object, { [name]: 'geo' }, name, errors, warnings, { origins: { geo: o }, ...PART_OPTS });
  if (!solid.geo) errors.push(`node ${name} has no mesh`);
  if (roles.has('lamp_head')) warnings.push(NO_HEAD);
  if (errors.length) { freeAll([solid.geo]); return null; }
  return { root, o, geo: join(solid.geo) };
}
const rel = (n, o) => worldPos(n).sub(o).toArray();
const done = (r, make, errors, warnings) => { if (!r) return { part: null, issues: { errors, warnings } }; const part = make(); if (errors.length) { r.geo.dispose(); return { part: null, issues: { errors, warnings } }; } return { part, issues: { errors, warnings } }; };

function readWing(object) {
  const errors = [], warnings = [], r = partGeo(object, 'wings', errors, warnings);
  return done(r, () => {
    const { root, o, geo } = r, b = boxOf(geo), face = span(geo, 2, (x) => x > -0.03) || [b.min.z, b.max.z];
    const size = sizes(root, { chord: face[1] - face[0] }, errors, warnings, Infinity), reach = -b.min.x;
    if (!(reach > 0.05)) errors.push('the wing does not reach toward -X: save the LEFT wing, with its root face in the plane x = 0 and its leading edge toward -Z');
    if (b.max.x > 0.05) warnings.push(`the wing reaches ${b.max.x.toFixed(3)} m past its root face, into the body`);
    if (Math.abs(face[0] + face[1]) / 2 > 0.05 * (face[1] - face[0]) + 0.01) warnings.push(`the origin is not at the middle of the root face, which runs from z = ${face[0].toFixed(3)} to ${face[1].toFixed(3)}`);
    const pn = empty(root, JET_WING_PIVOT_NODE), tn = empty(root, JET_WING_TIP_NODE); let sweep = angle(root, 'sweep', 0, JET_SWEEP_MAX, errors);
    if (sweep > 0 && !pn) { warnings.push(`sweep without a ${JET_WING_PIVOT_NODE} marker: the wing stays fixed`); sweep = 0; }
    let tip = tn ? rel(tn, o) : null;
    if (!tip) { const y = span(geo, 1, (x) => x < b.min.x + 0.01), z = span(geo, 2, (x) => x < b.min.x + 0.01); tip = [b.min.x, (y[0] + y[1]) / 2, (z[0] + z[1]) / 2]; }
    return { geo, chord: size.chord, reach, sweep, pivot: sweep > 0 ? rel(pn, o) : null, tip, far: null };
  }, errors, warnings);
}

function readNozzle(object) {
  const errors = [], warnings = [], r = partGeo(object, 'nozzle', errors, warnings);
  return done(r, () => {
    const { root, o, geo } = r, b = boxOf(geo), front = span(geo, 1, (x, y, z) => z < 0.03) || [b.min.y, b.max.y], length = b.max.z;
    const size = sizes(root, { radius: Math.max(-front[0], front[1]) }, errors, warnings, Infinity);
    let shape = root.userData.shape ?? JET_ENGINE_SHAPES[0];
    if (!JET_ENGINE_SHAPES.includes(shape)) { errors.push(`${root.name}: shape must be one of ${JET_ENGINE_SHAPES.join(', ')}, not ${JSON.stringify(shape)}`); shape = JET_ENGINE_SHAPES[0]; }
    if (!(length > 0.02)) errors.push('the nozzle does not reach toward +Z: save it with its front face in the plane z = 0 and its exit toward +Z');
    if (b.min.z < -0.03) warnings.push(`the nozzle reaches ${(-b.min.z).toFixed(3)} m ahead of its front face, into the engine`);
    // the flame: a marker at the centre of the exit, or the exit as measured
    const fn = empty(root, JET_FLAME_NODE), near = (x, y, z) => z > length - 0.03, ex = span(geo, 0, near) || [b.min.x, b.max.x], ey = span(geo, 1, near) || [b.min.y, b.max.y];
    const num = (x) => typeof x === 'number' && x > 0 && Number.isFinite(x);
    let flame = { pos: [(ex[0] + ex[1]) / 2, (ey[0] + ey[1]) / 2, length * 0.95], r: 0.375 * (ey[1] - ey[0]), sx: shape === 'round' ? 1 : (ex[1] - ex[0]) / Math.max(ey[1] - ey[0], 1e-6), sy: 1 };
    if (fn) {
      const u = fn.userData, pos = rel(fn, o);
      if (u.width !== undefined || u.height !== undefined) { if (num(u.width) && num(u.height)) flame = { pos, r: u.height / 2, sx: u.width / u.height, sy: 1 }; else errors.push(`${fn.name}: width and height must both be positive numbers`); }
      else if (u.radius !== undefined) { if (num(u.radius)) flame = { pos, r: u.radius, sx: 1, sy: 1 }; else errors.push(`${fn.name}: radius must be a positive number, not ${JSON.stringify(u.radius)}`); }
      else flame = { ...flame, pos };
    } else warnings.push(`no ${JET_FLAME_NODE} marker: the flame leaves the middle of the exit as measured, ${flame.r.toFixed(3)} m in radius`);
    return { geo, radius: size.radius, length, shape, flame, gimbal: angle(root, 'gimbal', shape === 'round' ? JET_GIMBAL_MAX : 0, JET_GIMBAL_MAX, errors), far: null };
  }, errors, warnings);
}

function readFin(object) {
  const errors = [], warnings = [], r = partGeo(object, 'fins', errors, warnings);
  return done(r, () => {
    const { root, geo } = r, b = boxOf(geo), base = span(geo, 2, (x, y) => y < 0.03) || [b.min.z, b.max.z];
    const size = sizes(root, { chord: base[1] - base[0] }, errors, warnings, Infinity), height = b.max.y;
    if (!(height > 0.05)) errors.push('the fin does not reach toward +Y: save the LEFT fin upright, with its base in the plane y = 0 and its leading edge toward -Z');
    if (Math.abs(base[0] + base[1]) / 2 > 0.05 * (base[1] - base[0]) + 0.01) warnings.push(`the origin is not at the middle of the base, which runs from z = ${base[0].toFixed(3)} to ${base[1].toFixed(3)}`);
    return { geo, chord: size.chord, height, far: null };
  }, errors, warnings);
}

const READERS = Object.freeze({ wings: readWing, nozzle: readNozzle, fins: readFin });
const geosOf = (p) => [p.geo, ...(p.far ? [p.far.geo] : [])];
export function readJetPart(slot, object) {
  if (!READERS[slot]) throw new Error(`no jet part files for slot ${slot}`);
  const r = READERS[slot](object), n = object.getObjectByName(JET_PART_NODES[slot]), f = n ? ownFlag(n.userData[CAR_OWN_ONLY]) : false;
  if (f === null) { r.issues.errors.push(`${n.name}: ${CAR_OWN_ONLY} must be 1 or true, not ${JSON.stringify(n.userData[CAR_OWN_ONLY])}`); if (r.part) r.part.geo.dispose(); r.part = null; }
  if (r.part) r.part.ownOnly = f;
  return r;
}
/** What a file is, by the node it carries. */
export function jetPartKind(object) { if (object.getObjectByName(JET_BODY_NODE)) return 'airframe'; for (const slot of Object.keys(JET_PART_NODES)) if (object.getObjectByName(JET_PART_NODES[slot])) return slot; return null; }
const parts = new Map(), pk = (slot, id) => slot + ':' + id;
export function adoptJetPart(slot, id, object) { const r = readJetPart(slot, object); if (r.part) { dropJetPart(slot, id); parts.set(pk(slot, id), r.part); } return r; }
export const adoptedJetPart = (slot, id) => parts.get(pk(slot, id)) || null;
export function dropJetPart(slot, id) { const p = parts.get(pk(slot, id)); if (!p) return; for (const g of geosOf(p)) g.dispose(); parts.delete(pk(slot, id)); }
/** Gives the part adopted under `id` its reduced copy. It must be the same part: the same sizes, and a wing with the same pivot. */
export function adoptJetPartFar(slot, id, object) {
  const p = adoptedJetPart(slot, id), r = readJetPart(slot, object), f = r.part, errors = [...r.issues.errors], near = (a, b) => Math.abs(a - b) <= 0.005;
  if (!p) errors.push(`no ${slot} part is adopted as ${id}`);
  if (p && f) {
    const same = { wings: () => near(f.chord, p.chord) && near(f.reach, p.reach) && !f.pivot === !p.pivot, nozzle: () => near(f.radius, p.radius) && near(f.length, p.length) && f.shape === p.shape, fins: () => near(f.chord, p.chord) && near(f.height, p.height) }[slot]();
    if (!same) errors.push('the reduced copy is not the same part: its sizes differ');
  }
  if (errors.length) { if (f) f.geo.dispose(); return { ok: false, issues: { errors, warnings: r.issues.warnings } }; }
  if (p.far) p.far.geo.dispose();
  p.far = f;
  return { ok: true, issues: { errors, warnings: r.issues.warnings } };
}
