// src/engine/obstacles.js — layer 2: obstacles (plan 03 section 3.14). GENERATOR FILE, ported from the Stage 1 reference.
import { hashStep } from './prng.js';

/** uint32 fingerprint of a track's pads (type, tStart, tEnd, x, halfWidth, rounded). */
export function padHash(pads) {
  let h = 0x811c9dc5; const T = ['none', 'boost', 'weapon', 'recharge'];
  for (const p of pads) { h = hashStep(h, T.indexOf(p.type)); h = hashStep(h, Math.round(p.tStart * 1e6)); h = hashStep(h, Math.round(p.tEnd * 1e6)); h = hashStep(h, Math.round(p.x * 100)); h = hashStep(h, Math.round(p.halfWidth * 100)); }
  return h >>> 0;
}
