// src/engine/turtle.js — the turtle of the track generator: a pose that walks primitives and emits control points.
//
// GENERATOR FILE, a port of the Stage 1 reference (plan 03 section 3.3): exact arithmetic only, same order of operations.
// Used by trackGrammar.js (version 1), trackLayout.js (version 2) and the jet courses.
import { Vector3 } from 'three';
import { smoothstep as smooth, smootherstep as smoother } from './prng.js';
import { dsin, dcos, PI } from './dmath.js';

const V3 = Vector3;
export const TURTLE = Object.freeze({
  CP_SPACING: 20,          // metres between control points inside a primitive
  INT_DS: 2,               // metres per integration sub-step
  LOOP_CP: 11,             // metres between control points inside a loop
});

export function dirOf(psi, phi, out = new V3()) { return out.set(dsin(psi) * dcos(phi), dsin(phi), -dcos(psi) * dcos(phi)); }
export const newState = () => ({ p: new V3(0, 0, 0), psi: 0, phi: 0, roll: 0, w: 1, split: 0, lift: 0, s: 0 });
export const cloneState = (st) => ({ p: st.p.clone(), psi: st.psi, phi: st.phi, roll: st.roll, w: st.w, split: st.split, lift: st.lift, s: st.s });

/**
 * Walks one primitive (chunkLibrary.js) from `st`, which it advances; `emit(cp)` gets one control point per 20 m.
 * The control points of a loop carry `side`, the driver's right on the way in: buildFrames keeps the road square to it.
 */
export function runPrimitive(st, prim, emit) {
  const len = prim.len, turn = prim.turn || 0, dPitch = prim.dPitch || 0, bank = prim.bank || 0, dRoll = prim.dRoll || 0;
  const w0 = st.w, w1 = prim.w ?? st.w;
  const sp0 = st.split, sp1 = prim.split ?? st.split;
  const lf0 = st.lift, lf1 = prim.lift ?? st.lift;
  const nCp = Math.max(2, Math.round(len / (prim.loop ? TURTLE.LOOP_CP : TURTLE.CP_SPACING)));
  const psi0 = st.psi, phi0 = st.phi, roll0 = st.roll;
  const shift = prim.shift || 0, right = shift || prim.loop ? new V3(dcos(psi0), 0, dsin(psi0)) : null;
  const d = new V3();
  for (let k = 1; k <= nCp; k++) {
    const uA = (k - 1) / nCp, uB = k / nCp;
    const nSub = Math.max(1, Math.ceil((len / nCp) / TURTLE.INT_DS));
    for (let j = 0; j < nSub; j++) {
      const um = uA + (uB - uA) * (j + 0.5) / nSub;
      dirOf(psi0 + turn * smooth(um), phi0 + dPitch * smooth(um), d);
      st.p.addScaledVector(d, (len / nCp) / nSub);
    }
    if (shift) st.p.addScaledVector(right, shift * (smooth(uB) - smooth(uA)));
    const u = uB;
    st.psi = psi0 + turn * smooth(u); st.phi = phi0 + dPitch * smooth(u);
    st.roll = roll0 + dRoll * smoother(u);
    st.w = w0 + (w1 - w0) * smooth(u);
    st.split = sp0 + (sp1 - sp0) * smooth(u);
    st.lift = lf0 + (lf1 - lf0) * smooth(u);
    st.s += len / nCp;
    const sb = dsin(PI * u);
    emit({
      pos: st.p.clone(), roll: st.roll + bank * (sb * sb), width: st.w, profile: prim.profile || 'open',
      gap: !!prim.gap, rails: prim.rails !== false, split: st.split, lift: st.lift, psi: st.psi, phi: st.phi, side: prim.loop ? right : null,
    });
  }
  if (prim.loop) st.phi = phi0;          // once over the top: level again
}
