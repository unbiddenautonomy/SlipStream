// src/render/jetPose.js — where a jet is and which way it points, for every view that draws or follows one (Stage 4
// prompt 4.1 and 8.2). A jet lives in the plain frame: world = P + x·B + y·N, never trackToWorld.
//
// jetBasis(track, pose, outP, outFwd, outUp, frame, rolled = true) writes the position, the nose direction and the up
//   direction of a pose { t, x, y, heading, pitch, roll } (rolled false leaves the roll out: the first-person camera).
// shortRoll(prev, cur, alpha) interpolates a roll the short way round.
import { Vector3 } from 'three';
import { jetToWorld } from '../engine/jetPhysics.js';

const fwd0 = new Vector3();

export function jetBasis(track, p, outP, outFwd, outUp, frame, rolled = true, lift = 0) {
  jetToWorld(track, p.t, p.x, p.y + lift, outP, frame);           // also leaves the frame at p.t in `frame`
  const T = frame.tangent, B = frame.binormal, N = frame.normal;
  const ch = Math.cos(p.heading), sh = Math.sin(p.heading), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
  fwd0.copy(T).multiplyScalar(ch).addScaledVector(B, sh).normalize();
  outFwd.copy(fwd0).multiplyScalar(cp).addScaledVector(N, sp);
  outUp.copy(N).multiplyScalar(cp).addScaledVector(fwd0, -sp);
  // re-orthogonalise against the frame's float error, then the whole roll (bank and barrel roll)
  outFwd.normalize(); outUp.addScaledVector(outFwd, -outUp.dot(outFwd)).normalize();
  if (rolled && p.roll !== 0) outUp.applyAxisAngle(outFwd, p.roll);
  return outP;
}

/** prev + alpha of the shortest arc from prev to cur: a barrel roll ends with the state's roll stepping by 2π. */
export function shortRoll(prev, cur, alpha) {
  let d = cur - prev;
  d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
  return prev + d * alpha;
}
