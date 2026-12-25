// src/render/raceView.js — the poses a frame draws, between the fixed steps of the simulation (plan 06 section 6.1).
//
// A race moves in steps of 1/120 s and a screen draws when it likes, so every racer is drawn between its pose before the
// latest step and its pose after it. Used by the race (main.js) and by the race behind the landing menu (showRace.js).
import { deltaT, racerHeading, wrap01 } from '../contracts.js';
import { shortRoll } from './jetPose.js';

export const newPose = () => ({ t: 0, x: 0, y: 0, heading: 0, pitch: 0, roll: 0, suspension: 0 });

/** A racer's (or a ghost's) pose now, into `out`. */
export function poseOf(r, out) {
  out.t = r.t; out.x = r.x; out.y = r.y; out.heading = racerHeading(r); out.pitch = r.pitch; out.roll = r.roll; out.suspension = r.suspension;
  return out;
}

/** The pose `alpha` (0..1) of the way from `p`, the pose before the latest step, to racer `r` now, into `out`. */
export function lerpPose(p, r, alpha, out) {
  out.t = wrap01(p.t + deltaT(p.t, r.t) * alpha);
  out.x = p.x + (r.x - p.x) * alpha; out.y = p.y + (r.y - p.y) * alpha;
  out.heading = shortRoll(p.heading, racerHeading(r), alpha);                                       // the short way round: a car can spin
  out.pitch = p.pitch + (r.pitch - p.pitch) * alpha; out.roll = shortRoll(p.roll, r.roll, alpha);   // a barrel roll ends with a 2π step
  out.suspension = p.suspension + (r.suspension - p.suspension) * alpha;
  return out;
}
