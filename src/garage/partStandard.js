// src/garage/partStandard.js — reads a chassis saved as a model file (contract set 8: CAR_MOUNTS, CAR_KIT_SLOTS,
// CAR_MATERIALS) into the record the assembler builds a car from. Pure three.js: no file access, no DOM.
//
//   readChassis(object)          -> { chassis, issues: { errors, warnings } }   the loaded glTF scene; chassis is null on an error
//   adoptChassis(id, object)     -> the same, and `id` can then be fitted (createCarKit().chassis(id))
//   adoptedChassis(id)           -> the record, or null
//   dropChassis(id)              -> forgets it and frees its geometry (tests, hot reload)
//
// The record: { pieces, panes, mounts, seats, front }
//   pieces   { body: geometry, <kit slot>: geometry }   car space, tagged for the shared car material
//   panes    [{ piece, geo, opacity }]                  see-through glass: drawn apart from the solid car, at its saved opacity
//   mounts   { <mount id>: [x, y, z] }                  from the markers
//   seats    { <mount id>: { radius, width, ... } }     the contract's seat, overridden by the marker's custom properties
//   front    true when the car has a splitter piece of its own, so an aero kit adds no second one
import { BufferGeometry, Float32BufferAttribute, Matrix3, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CAR_MOUNTS, CAR_KIT_SLOTS, CAR_BODY_NODE, kitNodeName, carMaterialRole } from '../contracts.js';
import { MATERIAL_SURFACE, SURF, tag } from './carMaterial.js';

const PIECE = Object.freeze({ [CAR_BODY_NODE]: 'body', ...Object.fromEntries(CAR_KIT_SLOTS.map((s) => [kitNodeName(s), s])) });
/** Which piece a mesh belongs to: the nearest named ancestor (or itself). undefined: none. */
function pieceOf(o, root) { for (let n = o; n; n = n === root ? null : n.parent) if (Object.hasOwn(PIECE, n.name)) return PIECE[n.name]; return undefined; }

/** One mesh in car space, tagged: position, normal, aTint, aSurf. A mirrored node keeps its faces outward. */
function toCarSpace(mesh, surf) {
  const src = mesh.geometry, a = src.attributes, n = a.position.count, M = mesh.matrixWorld, nm = new Matrix3().getNormalMatrix(M), v = new Vector3();
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(a.position, i).applyMatrix4(M).toArray(pos, i * 3);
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
const join = (list) => { if (list.length === 1) return list[0]; const g = mergeGeometries(list, false); for (const x of list) x.dispose(); return g; };

export function readChassis(object) {
  const errors = [], warnings = [], mounts = {}, seats = {}, solid = {}, glass = new Map(), saved = new Set(), roles = new Set();
  object.updateWorldMatrix(true, true);
  const known = new Set(Object.values(CAR_MOUNTS).map((m) => m.node));
  for (const [id, m] of Object.entries(CAR_MOUNTS)) {
    const node = object.getObjectByName(m.node);
    if (!node) { if (m.required) errors.push(`marker ${m.node} is missing`); continue; }
    mounts[id] = new Vector3().setFromMatrixPosition(node.matrixWorld).toArray();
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
  object.traverse((o) => {
    if (/^mount_/.test(o.name) && !known.has(o.name)) warnings.push(`marker ${o.name} is not in the standard and is ignored`);
    if (/^kit_/.test(o.name) && !Object.hasOwn(PIECE, o.name)) errors.push(`piece ${o.name} is not in the standard`);
    if (!o.isMesh) return;
    const piece = pieceOf(o, object);
    if (!piece) { errors.push(`mesh ${o.name || '(no name)'} is in no piece: put it under ${CAR_BODY_NODE} or a kit_ node`); return; }
    if (Array.isArray(o.material)) { errors.push(`mesh ${o.name} has several materials: split it by material`); return; }
    const mat = o.material, role = carMaterialRole(mat.name);
    if (role) roles.add(role); else saved.add(mat.name || '(no name)');
    if (mat.map || mat.normalMap || mat.roughnessMap) warnings.push(`material ${mat.name} carries textures, which the car material does not draw`);
    const surf = role ? SURF[MATERIAL_SURFACE[role]] : { color: mat.color.getHex(), metal: mat.metalness ?? 0, rough: mat.roughness ?? 0.5 };
    const g = toCarSpace(o, surf);
    if (role === 'glass' && mat.transparent && mat.opacity < 1) { const k = piece + '|' + mat.opacity; if (!glass.has(k)) glass.set(k, { piece, opacity: mat.opacity, list: [] }); glass.get(k).list.push(g); }
    else (solid[piece] ??= []).push(g);
  });
  if (!solid.body) errors.push(`node ${CAR_BODY_NODE} is missing or has no mesh`);
  if (!roles.has('paint')) errors.push('no material starts with ss_paint: the livery would colour nothing');
  if (saved.size) warnings.push('keep their saved look: ' + [...saved].join(', '));
  if (errors.length) { for (const l of [...Object.values(solid), ...[...glass.values()].map((p) => p.list)]) for (const g of l) g.dispose(); return { chassis: null, issues: { errors, warnings } }; }
  const pieces = Object.fromEntries(Object.entries(solid).map(([k, l]) => [k, join(l)]));
  const panes = [...glass.values()].map((p) => ({ piece: p.piece, opacity: p.opacity, geo: join(p.list) }));
  // optional markers a car can do without: the light trails then start at the rear hubs, behind the wheels
  for (const s of ['l', 'r']) mounts['trail_' + s] ??= [mounts['wheel_r' + s][0], mounts['wheel_r' + s][1], mounts.reactor[2]];
  return { chassis: { pieces, panes, mounts, seats, front: !!pieces.splitter }, issues: { errors, warnings } };
}

const adopted = new Map();
export function adoptChassis(id, object) { const r = readChassis(object); if (r.chassis) { dropChassis(id); adopted.set(id, r.chassis); } return r; }
export const adoptedChassis = (id) => adopted.get(id) || null;
export function dropChassis(id) { const c = adopted.get(id); if (!c) return; for (const g of Object.values(c.pieces)) g.dispose(); for (const p of c.panes) p.geo.dispose(); adopted.delete(id); }
