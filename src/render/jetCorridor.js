// src/render/jetCorridor.js — the scenery-in-corridor rule of a jet race (Stage 4 prompt 8.5).
//
// The jet corridor is up to 48 m tall and wider than the road, so a Stage 2 hoop, sign board or prop may stand inside
// it: something drawn in the corridor that cannot hit a jet. In a jet race such an instance is not drawn: it is hidden
// (its matrix set to zero scale), never moved, and given back when the race ends.
//
// instanceIntrudes(track, jt, mesh, i)   does instance i of an InstancedMesh (or a plain Mesh, i = -1) reach inside?
// hideInCorridor(meshes, track, jt)      -> { hidden, count }: hides every instance that does
// restoreHidden(record)                  gives their matrices back
// countIntrusions(meshes, track, jt)     instances that are drawn and reach inside (0 after hideInCorridor)
// meshesOf(...groups)                    the InstancedMeshes and Meshes under some groups
//
// An instance reaches inside when, at some frame whose cross-section cuts its bounding box, the box's corners in the
// plain frame of that frame overlap |x| <= xs + PAD, 0 <= y <= yh + PAD. The bounding sphere only picks the frames to
// look at: a beacon mast 53 m tall and 3 m wide has a sphere of 27 m that would hide it from far outside the corridor.
// Pure three.js maths: it runs in Node for the art measure.
import { Matrix4, Sphere, Vector3 } from 'three';

export const CORRIDOR_PAD = 2;

const M = new Matrix4(), W = new Matrix4(), Z = new Matrix4().makeScale(0, 0, 0), S = new Sphere(), D = new Vector3();
const corners = Array.from({ length: 8 }, () => new Vector3());

function worldMatrix(mesh, i, out) {
  mesh.updateWorldMatrix(true, false);
  if (i < 0) return out.copy(mesh.matrixWorld);
  mesh.getMatrixAt(i, M);
  return out.multiplyMatrices(mesh.matrixWorld, M);
}
const zeroScale = (m) => { const e = m.elements; return e[0] === 0 && e[1] === 0 && e[2] === 0 && e[4] === 0 && e[5] === 0 && e[6] === 0 && e[8] === 0 && e[9] === 0 && e[10] === 0; };

/** Does instance i of `mesh` (i = -1: the mesh itself) reach inside the corridor `jt` (tk.jet) of `track`? */
export function instanceIntrudes(track, jt, mesh, i) {
  const g = mesh.geometry;
  if (!g.boundingBox) g.computeBoundingBox();
  if (!g.boundingSphere) g.computeBoundingSphere();
  worldMatrix(mesh, i, W);
  if (zeroScale(W)) return false;
  S.copy(g.boundingSphere).applyMatrix4(W);
  const b = g.boundingBox;
  for (let k = 0; k < 8; k++) corners[k].set(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).applyMatrix4(W);
  const F = track.frames, N = F.length, half = track.length / N / 2, reach = S.radius + 2 * half;
  for (let f = 0; f < N; f++) {
    const fr = F[f];
    if (fr.position.distanceToSquared(S.center) > reach * reach) continue;
    let a0 = Infinity, a1 = -Infinity, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let k = 0; k < 8; k++) {
      D.subVectors(corners[k], fr.position);
      const a = D.dot(fr.tangent), x = D.dot(fr.binormal), y = D.dot(fr.normal);
      if (a < a0) a0 = a; if (a > a1) a1 = a; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (a1 < -half || a0 > half) continue;                     // this frame's cross-section does not cut the box
    const xs = jt.xs[f] + CORRIDOR_PAD, yh = jt.yh[f] + CORRIDOR_PAD;
    if (x1 >= -xs && x0 <= xs && y1 >= 0 && y0 <= yh) return true;
  }
  return false;
}

/** Every InstancedMesh and Mesh under the given groups (null entries are skipped). */
export function meshesOf(...groups) {
  const out = [];
  for (const g of groups) if (g) g.traverse((o) => { if (o.isMesh) out.push(o); });
  return out;
}

/** Hide every instance that reaches inside the corridor. Returns the record restoreHidden needs. */
export function hideInCorridor(meshes, track, jt) {
  const hidden = [];
  for (const mesh of meshes) {
    if (mesh.isInstancedMesh) {
      // every instance the mesh holds, not only the drawn ones: a later setDensity may draw more
      let any = false;
      for (let i = 0, n = mesh.instanceMatrix.count; i < n; i++) {
        if (!instanceIntrudes(track, jt, mesh, i)) continue;
        mesh.getMatrixAt(i, M);
        hidden.push({ mesh, index: i, matrix: M.clone() });
        mesh.setMatrixAt(i, Z); any = true;
      }
      if (any) mesh.instanceMatrix.needsUpdate = true;
    } else if (mesh.visible && instanceIntrudes(track, jt, mesh, -1)) { hidden.push({ mesh, index: -1, matrix: null }); mesh.visible = false; }
  }
  return { hidden, count: hidden.length };
}

/** Give the hidden instances their matrices back. */
export function restoreHidden(record) {
  if (!record) return;
  for (const h of record.hidden) {
    if (h.index < 0) { h.mesh.visible = true; continue; }
    h.mesh.setMatrixAt(h.index, h.matrix); h.mesh.instanceMatrix.needsUpdate = true;
  }
  record.hidden.length = 0; record.count = 0;
}

/** Instances that are drawn and reach inside the corridor. */
export function countIntrusions(meshes, track, jt) {
  let n = 0;
  for (const mesh of meshes) {
    if (mesh.isInstancedMesh) { for (let i = 0; i < mesh.count; i++) if (instanceIntrudes(track, jt, mesh, i)) n++; }
    else if (mesh.visible && instanceIntrudes(track, jt, mesh, -1)) n++;
  }
  return n;
}
