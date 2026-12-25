// src/garage/partStandard.js — reads a chassis saved as a model file (contract set 8: CAR_MOUNTS, CAR_KIT_SLOTS,
// CAR_MATERIALS) into the record the assembler builds a car from. Pure three.js: no file access, no DOM.
//
//   readChassis(object)          -> { chassis, issues: { errors, warnings } }   the loaded glTF scene; chassis is null on an error
//   adoptChassis(id, object)     -> the same, and `id` can then be fitted (createCarKit().chassis(id))
//   adoptedChassis(id)           -> the record, or null
//   adoptChassisFar(id, object)  -> { ok, issues }   a reduced copy of an adopted chassis, for cars far from the camera
//   dropChassis(id)              -> forgets it and frees its geometry (tests, hot reload)
//   readPart(slot, object)       -> { part, issues }   a wheel, reactor or wing file (CAR_PART_NODES); part is null on an error
//   adoptPart(slot, id, object)  -> the same, and the assembler then builds part `id` of `slot` from it
//   adoptPartFar(slot, id, object) -> { ok, issues }   a reduced copy of an adopted part: its record is the part's `far`
//   adoptedPart(slot, id), dropPart(slot, id), partKind(object) -> 'chassis' | 'wheels' | 'reactor' | 'wing' | null
//
// The record: { pieces, panes, mounts, seats, ownOnly }
//   pieces   { body: geometry, <kit slot>: geometry }   car space, tagged for the shared car material
//   panes    [{ piece, geo, opacity }]                  see-through glass: drawn apart from the solid car, at its saved opacity
//   mounts   { <mount id>: [x, y, z] }                  from the markers
//   seats    { <mount id>: { radius, width, ... } }     the contract's seat, overridden by the marker's custom properties
//   ownOnly  ['wheels' | 'reactor' | 'wing', ...]        the slots where this chassis takes only the part made for it (contracts CAR_OWN_ONLY)
//   far      { pieces, panes } | null                   the reduced copy (adoptChassisFar): the same pieces with fewer triangles
// The part records, each in its own space (the origin of its node); `far` is the same record read from the reduced copy, or null;
// `ownOnly` is true for a part that goes only on the chassis it was made for:
//   wheels   { R, W, spin, fixed }                 right-hand wheel; fixed is null without a wheel_fixed node
//   reactor  { geo, width, height, depth, exit, flames: [{ pos, r, sx, sy }] }     exit: how far it reaches behind its origin
//   wing     { rear, width, length, flap: { geo, pos } | null, box: { min, max } } box: its extent, the flap included
import { Box3, BufferGeometry, Float32BufferAttribute, Matrix3, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CAR_MOUNTS, CAR_KIT_SLOTS, CAR_BODY_NODE, kitNodeName, carMaterialRole, CAR_PART_NODES, CAR_WHEEL_FIXED_NODE, CAR_WING_FLAP_NODE, CAR_NOZZLE_PREFIX, CAR_NOZZLE_MAX, CAR_OWN_ONLY, CAR_MOUNT_SLOT } from '../contracts.js';
import { MATERIAL_SURFACE, SURF, tag } from './carMaterial.js';

const PIECE = Object.freeze({ [CAR_BODY_NODE]: 'body', ...Object.fromEntries(CAR_KIT_SLOTS.map((s) => [kitNodeName(s), s])) });
/** Which piece a mesh belongs to: the nearest named ancestor (or itself). undefined: none. */
function pieceOf(o, root, names) { for (let n = o; n; n = n === root ? null : n.parent) if (Object.hasOwn(names, n.name)) return names[n.name]; return undefined; }

/** One mesh in car space (or, with `origin`, in the space of the part whose origin that is), tagged: position, normal, aTint, aSurf. A mirrored node keeps its faces outward. */
function toCarSpace(mesh, surf, origin = null) {
  const src = mesh.geometry, a = src.attributes, n = a.position.count, M = mesh.matrixWorld, nm = new Matrix3().getNormalMatrix(M), v = new Vector3();
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(a.position, i).applyMatrix4(M); if (origin) v.sub(origin); v.toArray(pos, i * 3);
    if (a.normal) v.fromBufferAttribute(a.normal, i).applyMatrix3(nm).normalize().toArray(nor, i * 3);
  }
  const g = new BufferGeometry(), ix = src.index ? Array.from(src.index.array) : Array.from({ length: n }, (_, i) => i);
  if (M.determinant() < 0) for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; }
  g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new Float32BufferAttribute(nor, 3)); g.setIndex(ix);
  if (!a.normal) g.computeVertexNormals();
  tag(g, surf);
  // COLOR_0 is soft shading: it multiplies whatever colour the build picks
  if (a.color) { const t = g.attributes.aTint; for (let i = 0; i < n; i++) t.setXYZ(i, t.getX(i) * a.color.getX(i), t.getY(i) * a.color.getY(i), t.getZ(i) * a.color.getZ(i)); }
  return g;
}
export const join = (list) => { if (list.length === 1) return list[0]; const g = mergeGeometries(list, false); for (const x of list) x.dispose(); return g; };

/**
 * Every mesh of a file, sorted by the piece it belongs to. `names`: { <node name>: <piece> }; `origins` (optional):
 * { <piece>: Vector3 } the point a piece's coordinates are counted from. With `panes`, see-through glass is kept apart.
 * `roleOf` and `surfaceOf` are the material names of the standard a file is read by and the surface each stands for:
 * the car's by default, a jet's from jetStandard.js.
 */
export function gather(object, names, where, errors, warnings, { panes = false, origins = null, roleOf = carMaterialRole, surfaceOf = (role) => SURF[MATERIAL_SURFACE[role]] } = {}) {
  const solid = {}, glass = new Map(), saved = new Set(), roles = new Set();
  object.traverse((o) => {
    if (!o.isMesh) return;
    const piece = pieceOf(o, object, names);
    if (!piece) { errors.push(`mesh ${o.name || '(no name)'} is in no piece: put it under ${where}`); return; }
    if (Array.isArray(o.material)) { errors.push(`mesh ${o.name} has several materials: split it by material`); return; }
    const mat = o.material, role = roleOf(mat.name);
    if (role) roles.add(role); else saved.add(mat.name || '(no name)');
    if (mat.map || mat.normalMap || mat.roughnessMap) warnings.push(`material ${mat.name} carries textures, which the car material does not draw`);
    const surf = role ? surfaceOf(role) : { color: mat.color.getHex(), metal: mat.metalness ?? 0, rough: mat.roughness ?? 0.5 };
    const g = toCarSpace(o, surf, origins ? origins[piece] : null);
    if (panes && role === 'glass' && mat.transparent && mat.opacity < 1) { const k = piece + '|' + mat.opacity; if (!glass.has(k)) glass.set(k, { piece, opacity: mat.opacity, list: [] }); glass.get(k).list.push(g); }
    else (solid[piece] ??= []).push(g);
  });
  if (saved.size) warnings.push('keep their saved look: ' + [...saved].join(', '));
  return { solid, glass, roles };
}

/** The value of an `own_only` property: true, false, or null for a value that is neither. */
export const ownFlag = (x) => (x === undefined || x === false || x === 0 ? false : x === true || x === 1 ? true : null);

export function readChassis(object) {
  const errors = [], warnings = [], mounts = {}, seats = {}, own = {};
  object.updateWorldMatrix(true, true);
  const known = new Set(Object.values(CAR_MOUNTS).map((m) => m.node));
  for (const [id, m] of Object.entries(CAR_MOUNTS)) {
    const node = object.getObjectByName(m.node);
    if (!node) { if (m.required) errors.push(`marker ${m.node} is missing`); continue; }
    mounts[id] = new Vector3().setFromMatrixPosition(node.matrixWorld).toArray();
    if (CAR_MOUNT_SLOT[id]) { const f = ownFlag(node.userData[CAR_OWN_ONLY]); if (f === null) errors.push(`${m.node}: ${CAR_OWN_ONLY} must be 1 or true, not ${JSON.stringify(node.userData[CAR_OWN_ONLY])}`); else (own[CAR_MOUNT_SLOT[id]] ??= []).push(f); }
    if (!m.seat) continue;
    const seat = seats[id] = { ...m.seat };
    for (const k of Object.keys(seat)) {
      const x = node.userData[k]; if (x === undefined) continue;
      if (typeof x === 'number' && x > 0 && Number.isFinite(x)) seat[k] = x; else errors.push(`${m.node}: ${k} must be a positive number, not ${JSON.stringify(x)}`);
    }
  }
  for (const [l, r] of [['wheel_fl', 'wheel_fr'], ['wheel_rl', 'wheel_rr']]) if (mounts[l] && mounts[r]) {
    if (!(mounts[l][0] < 0 && mounts[r][0] > 0)) errors.push(`${CAR_MOUNTS[l].node} must be on the left (-X) and ${CAR_MOUNTS[r].node} on the right (+X)`);
    else if (Math.abs(mounts[l][0] + mounts[r][0]) > 0.005 || Math.abs(mounts[l][2] - mounts[r][2]) > 0.005) errors.push(`${CAR_MOUNTS[l].node} and ${CAR_MOUNTS[r].node} are not mirror images`);
  }
  if (mounts.wheel_fr && mounts.wheel_rr && mounts.wheel_fr[2] >= mounts.wheel_rr[2]) errors.push('the front axle is behind the rear axle: the nose must point toward -Z');
  if (own.wheels && new Set(own.wheels).size > 1) errors.push(`${CAR_OWN_ONLY} is on some wheel mounts and not on others: set it on all four or on none`);
  const ownOnly = Object.keys(CAR_PART_NODES).filter((slot) => own[slot] && own[slot].every(Boolean));      // the slots where this chassis takes only its own part
  object.traverse((o) => {
    if (/^mount_/.test(o.name) && !known.has(o.name)) warnings.push(`marker ${o.name} is not in the standard and is ignored`);
    if (/^kit_/.test(o.name) && !Object.hasOwn(PIECE, o.name)) errors.push(`piece ${o.name} is not in the standard`);
  });
  const { solid, glass, roles } = gather(object, PIECE, `${CAR_BODY_NODE} or a kit_ node`, errors, warnings, { panes: true });
  if (!solid.body) errors.push(`node ${CAR_BODY_NODE} is missing or has no mesh`);
  if (!roles.has('paint')) errors.push('no material starts with ss_paint: the livery would colour nothing');
  if (errors.length) { for (const l of [...Object.values(solid), ...[...glass.values()].map((p) => p.list)]) for (const g of l) g.dispose(); return { chassis: null, issues: { errors, warnings } }; }
  const pieces = Object.fromEntries(Object.entries(solid).map(([k, l]) => [k, join(l)]));
  const panes = [...glass.values()].map((p) => ({ piece: p.piece, opacity: p.opacity, geo: join(p.list) }));
  // optional markers a car can do without: the light trails then start at the rear hubs, behind the wheels
  for (const s of ['l', 'r']) mounts['trail_' + s] ??= [mounts['wheel_r' + s][0], mounts['wheel_r' + s][1], mounts.reactor[2]];
  return { chassis: { pieces, panes, mounts, seats, ownOnly, far: null }, issues: { errors, warnings } };
}

const adopted = new Map();
export function adoptChassis(id, object) { const r = readChassis(object); if (r.chassis) { dropChassis(id); adopted.set(id, r.chassis); } return r; }
export const adoptedChassis = (id) => adopted.get(id) || null;
const freeChassis = (c) => { for (const g of Object.values(c.pieces)) g.dispose(); for (const p of c.panes) p.geo.dispose(); };
export function dropChassis(id) { const c = adopted.get(id); if (!c) return; freeChassis(c); if (c.far) freeChassis(c.far); adopted.delete(id); }
/**
 * Gives the chassis adopted under `id` its reduced copy: the same file saved with fewer triangles. It must have the
 * same pieces and the same markers; it is drawn in place of the full model where a car is far from the camera.
 */
export function adoptChassisFar(id, object) {
  const c = adopted.get(id), r = readChassis(object), errors = [...r.issues.errors];
  if (!c) errors.push(`no chassis is adopted as ${id}`);
  if (c && r.chassis) {
    if (Object.keys(r.chassis.pieces).sort().join() !== Object.keys(c.pieces).sort().join()) errors.push('the reduced copy does not have the same pieces as the chassis');
    for (const k of Object.keys(c.mounts)) if (!r.chassis.mounts[k] || r.chassis.mounts[k].some((v, i) => Math.abs(v - c.mounts[k][i]) > 0.001)) errors.push(`the reduced copy's marker ${k} is not where the chassis has it`);
  }
  if (errors.length) { if (r.chassis) freeChassis(r.chassis); return { ok: false, issues: { errors, warnings: r.issues.warnings } }; }
  if (c.far) freeChassis(c.far);
  c.far = { pieces: r.chassis.pieces, panes: r.chassis.panes };
  return { ok: true, issues: { errors, warnings: r.issues.warnings } };
}

// ---------------------------------------------------------------------------------------------- wheels, reactors, wings
export const worldPos = (node) => new Vector3().setFromMatrixPosition(node.matrixWorld);
export const boxOf = (...geos) => { const b = new Box3(); for (const g of geos) if (g) { g.computeBoundingBox(); b.union(g.boundingBox); } return b; };
/** The sizes a part saves as custom properties of its node; a missing one is measured from the mesh. */
export function sizes(node, measured, errors, warnings, slack = 0.01) {
  const out = {};
  for (const k of Object.keys(measured)) {
    const x = node.userData[k];
    if (x === undefined) { out[k] = measured[k]; continue; }
    if (!(typeof x === 'number' && x > 0 && Number.isFinite(x))) { errors.push(`${node.name}: ${k} must be a positive number, not ${JSON.stringify(x)}`); continue; }
    out[k] = x;
    if (measured[k] > x + slack) warnings.push(`${node.name}: ${k} is saved as ${x} but the mesh measures ${measured[k].toFixed(3)}`);
  }
  return out;
}
/** Ends a reader: `make()` builds the record once the meshes are sound; an error before or in it frees everything. */
function done(make, errors, warnings, lists) {
  const fail = () => ({ part: null, issues: { errors, warnings } });
  if (errors.length) { for (const l of lists) for (const g of l || []) g.dispose(); return fail(); }
  const part = make();
  if (errors.length) { for (const g of geosOf(part)) g.dispose(); return fail(); }
  return { part, issues: { errors, warnings } };
}
function rootOf(object, slot, errors) { object.updateWorldMatrix(true, true); const n = object.getObjectByName(CAR_PART_NODES[slot]); if (!n) errors.push(`node ${CAR_PART_NODES[slot]} is missing`); return n; }

function readWheel(object) {
  const errors = [], warnings = [], root = rootOf(object, 'wheels', errors);
  if (!root) return { part: null, issues: { errors, warnings } };
  const o = worldPos(root), { solid } = gather(object, { [CAR_PART_NODES.wheels]: 'spin', [CAR_WHEEL_FIXED_NODE]: 'fixed' }, `${CAR_PART_NODES.wheels} or ${CAR_WHEEL_FIXED_NODE}`, errors, warnings, { origins: { spin: o, fixed: o } });
  if (!solid.spin) errors.push(`node ${CAR_PART_NODES.wheels} has no mesh`);
  return done(() => {
    const spin = join(solid.spin), fixed = solid.fixed ? join(solid.fixed) : null, b = boxOf(spin);
    const size = sizes(root, { radius: Math.max(-b.min.y, b.max.y, -b.min.z, b.max.z), width: b.max.x - b.min.x }, errors, warnings);
    if (Math.abs(b.max.x + b.min.x) > 0.02) warnings.push(`the wheel is not centred on its origin: it reaches from x = ${b.min.x.toFixed(3)} to ${b.max.x.toFixed(3)}`);
    return { R: size.radius, W: size.width, spin, fixed, far: null };
  }, errors, warnings, [solid.spin, solid.fixed]);
}

function readReactor(object) {
  const errors = [], warnings = [], root = rootOf(object, 'reactor', errors);
  if (!root) return { part: null, issues: { errors, warnings } };
  const o = worldPos(root), { solid } = gather(object, { [CAR_PART_NODES.reactor]: 'geo' }, CAR_PART_NODES.reactor, errors, warnings, { origins: { geo: o } });
  if (!solid.geo) errors.push(`node ${CAR_PART_NODES.reactor} has no mesh`);
  const flames = [];
  object.traverse((n) => {
    if (n.isMesh || !n.name.startsWith(CAR_NOZZLE_PREFIX)) return;
    let r = n.userData.radius;
    if (r === undefined) { r = 0.08; warnings.push(`${n.name} has no radius: its flame is ${r} m`); }
    else if (!(typeof r === 'number' && r > 0 && Number.isFinite(r))) { errors.push(`${n.name}: radius must be a positive number, not ${JSON.stringify(r)}`); return; }
    flames.push({ pos: worldPos(n).sub(o).toArray(), r, sx: 1, sy: 1 });
  });
  if (!flames.length) warnings.push(`no ${CAR_NOZZLE_PREFIX} marker: the reactor has no flame`);
  if (flames.length > CAR_NOZZLE_MAX) errors.push(`${flames.length} ${CAR_NOZZLE_PREFIX} markers: at most ${CAR_NOZZLE_MAX}`);
  return done(() => {
    const geo = join(solid.geo), b = boxOf(geo);
    const size = sizes(root, { width: 2 * Math.max(-b.min.x, b.max.x), height: 2 * Math.max(-b.min.y, b.max.y), depth: Math.max(-b.min.z, 0.01) }, errors, warnings);
    flames.sort((p, q) => p.pos[0] - q.pos[0]);
    return { geo, ...size, exit: Math.max(b.max.z, 0), flames, far: null };
  }, errors, warnings, [solid.geo]);
}

function readWing(object) {
  const errors = [], warnings = [], root = rootOf(object, 'wing', errors);
  if (!root) return { part: null, issues: { errors, warnings } };
  const o = worldPos(root), flapNode = root.getObjectByName(CAR_WING_FLAP_NODE), hinge = flapNode ? worldPos(flapNode) : o;
  const { solid } = gather(object, { [CAR_PART_NODES.wing]: 'rear', [CAR_WING_FLAP_NODE]: 'flap' }, CAR_PART_NODES.wing, errors, warnings, { origins: { rear: o, flap: hinge } });
  if (!solid.rear) errors.push(`node ${CAR_PART_NODES.wing} has no mesh of its own`);
  return done(() => {
    const rear = join(solid.rear), pos = hinge.clone().sub(o).toArray(), flap = solid.flap ? { geo: join(solid.flap), pos } : null, b = boxOf(rear);
    if (flap) { const f = boxOf(flap.geo); b.union(f.translate(new Vector3(...pos))); }
    const seat = CAR_MOUNTS.wing.seat, size = sizes(root, { width: seat.width, length: seat.length }, errors, warnings, Infinity);
    for (const k of ['width', 'length']) if (root.userData[k] === undefined) warnings.push(`${root.name}: no ${k} of the base is saved, so the wing is never shrunk to a smaller pad`);
    return { rear, ...size, flap, box: { min: b.min.toArray(), max: b.max.toArray() }, far: null };
  }, errors, warnings, [solid.rear, solid.flap]);
}

const READERS = Object.freeze({ wheels: readWheel, reactor: readReactor, wing: readWing });
const geosOf = (p) => [p.spin, p.fixed, p.geo, p.rear, p.flap && p.flap.geo, ...(p.far ? geosOf(p.far) : [])].filter(Boolean);
export function readPart(slot, object) {
  if (!READERS[slot]) throw new Error(`no part files for slot ${slot}`);
  const r = READERS[slot](object), node = object.getObjectByName(CAR_PART_NODES[slot]), f = node ? ownFlag(node.userData[CAR_OWN_ONLY]) : false;
  if (f === null) { r.issues.errors.push(`${node.name}: ${CAR_OWN_ONLY} must be 1 or true, not ${JSON.stringify(node.userData[CAR_OWN_ONLY])}`); if (r.part) for (const g of geosOf(r.part)) g.dispose(); r.part = null; }
  if (r.part) r.part.ownOnly = f;      // true: this part goes only on the chassis it was made for
  return r;
}
/** What a file is, by the node it carries. */
export function partKind(object) { if (object.getObjectByName(CAR_BODY_NODE)) return 'chassis'; for (const slot of Object.keys(CAR_PART_NODES)) if (object.getObjectByName(CAR_PART_NODES[slot])) return slot; return null; }
const parts = new Map(), pk = (slot, id) => slot + ':' + id;
export function adoptPart(slot, id, object) { const r = readPart(slot, object); if (r.part) { dropPart(slot, id); parts.set(pk(slot, id), r.part); } return r; }
export const adoptedPart = (slot, id) => parts.get(pk(slot, id)) || null;
/**
 * Gives the part adopted under `id` its reduced copy: the same file saved with fewer triangles, drawn in its place on
 * cars that are shown in less detail. It must be the same part: the same nodes, sizes and nozzles.
 */
export function adoptPartFar(slot, id, object) {
  const p = adoptedPart(slot, id), r = readPart(slot, object), f = r.part, errors = [...r.issues.errors], near = (a, b) => Math.abs(a - b) <= 0.005;
  if (!p) errors.push(`no ${slot} part is adopted as ${id}`);
  if (p && f) {
    const same = { wheels: () => near(f.R, p.R) && near(f.W, p.W) && !f.fixed === !p.fixed, reactor: () => near(f.width, p.width) && near(f.height, p.height) && near(f.exit, p.exit) && f.flames.length === p.flames.length, wing: () => near(f.width, p.width) && near(f.length, p.length) && !f.flap === !p.flap }[slot]();
    if (!same) errors.push('the reduced copy is not the same part: its nodes, sizes or nozzles differ');
  }
  if (errors.length) { if (f) for (const g of geosOf(f)) g.dispose(); return { ok: false, issues: { errors, warnings: r.issues.warnings } }; }
  if (p.far) for (const g of geosOf(p.far)) g.dispose();
  p.far = f;
  return { ok: true, issues: { errors, warnings: r.issues.warnings } };
}
export function dropPart(slot, id) { const p = parts.get(pk(slot, id)); if (!p) return; for (const g of geosOf(p)) g.dispose(); parts.delete(pk(slot, id)); }
/** A copy of an indexed, tagged geometry mirrored left to right, its faces still outward. */
export function mirrorIndexed(g) {
  const out = g.clone(), p = out.attributes.position.array, n = out.attributes.normal.array, ix = out.index.array;
  for (let i = 0; i < p.length; i += 3) { p[i] = -p[i]; n[i] = -n[i]; }
  for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; }
  return out;
}
