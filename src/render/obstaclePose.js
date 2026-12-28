// src/render/obstaclePose.js — every obstacle as a list of simple parts, posed from the engine's own blocked intervals
// (Stage 2, 6.6). Port of reference/obstaclePose.mjs. Pure numbers, no scene objects; obstacleSkins.js turns the parts into
// InstancedMesh matrices. Coordinates are frame-local metres at the obstacle's frame:
//   x across the road from the centre line, y up from the physics surface, z along the road (always 0: every part is centred on def.t).
// Port changes: the three numbers the reference copied from the engine (laser amplitude, crusher and ring duty) are read
// from the engine's O, and obstacleParts writes through module-level helpers instead of closures, so that posing every
// obstacle every frame allocates nothing.
import { blockedIntervals, obstacleX, O } from '../engine/obstacles.js';

export const GEO = Object.freeze({ BOX: 0, PRISM: 1, WALL: 2 });
// BOX   unit cube, centred        PRISM  8-sided column, 1 across (corners on the x axis), height 1, centred
// WALL  unit square in the x-y plane, centred: an energy curtain across the road
export const ROLE = Object.freeze({ BODY: 0, DANGER: 1, MARK: 2, WARN: 3, FIELD: 4 });
// BODY lit metal | DANGER blocks right now (blooms) | MARK steady marker light | WARN telegraph, flashing (never blooms)
// FIELD the faint steady curtain above a low barrier: it blocks, and it says so without glare
// What lies ON the road (the crusher's landing zone, the pulse ring's spans, the laser's line) is deck paint, not a part:
// see obstaclePaint below. Paint follows the crowned deck exactly; a flat instance would float over it or sink into it.
export const FLAG = Object.freeze({ HIT: 1, TRANSIT: 2 });
// HIT: the part's x extent IS a blocked interval of the engine.  TRANSIT: a crusher block on its way up or down (blocks nothing).

export const STRIDE = 8;          // geo, role, x, y, sx, sy, sz, flags
export const MAX_PARTS = 9;       // pulse_ring: 3 gantry + 2 emitters + 2 curtains + 2 gate markers
export const POSE = Object.freeze({
  sink: 0.2,                      // bases reach this far below the surface, so nothing floats over the crowned deck
  pylonHeight: 9.0, pylonCore: 0.96, collarY: [1.1, 3.2], collarH: 0.28, capH: 0.2,
  barrierHeight: 1.4, barrierDepth: 1.0, fieldTop: 6.0,
  legOut: 0.45, legSize: 0.5, legFoot: 0.35,   // gantry legs stand on the lips at x = +-(W/2 + legOut), from legFoot below the surface
  laserBeam: 6.75, laserHead: 6.2,            // beam centre height, underside of the emitter head
  laserAmp: O.LASER_AMP,                      // the engine's, in road widths: only used for the length of the floor line
  crusherBeam: 12.4, crusherHeight: 5.0, crusherDepth: 2.0, crusherLift: 6.5, crusherRise: 0.05, crusherWarn: 0.85, crusherDuty: O.CRUSHER_DUTY,
  ringBeam: 7.2, ringTop: 6.7, ringWarn: 0.88, ringDuty: O.RING_DUTY,
  crusherPad: 2.4, ringPad: 1.6, laserPad: 0.35,   // length along the road of the three deck markings
  flashHz: 6,
});

const frac = (x) => x - Math.floor(x);
const iv = [0, 0, 0, 0];
let _out = null, _at = 0, n = 0;                 // the part writer of the obstacleParts call in progress
function put(geo, role, x, y, sx, sy, sz, flags = 0) { const o = _at + n * STRIDE; _out[o] = geo; _out[o + 1] = role; _out[o + 2] = x; _out[o + 3] = y; _out[o + 4] = sx; _out[o + 5] = sy; _out[o + 6] = sz; _out[o + 7] = flags; n++; }
function gantry(W, beamY, beamH, depth) {
  const P = POSE, legH = beamY + P.legFoot;
  for (let s = -1; s <= 1; s += 2) put(GEO.BOX, ROLE.BODY, s * (W / 2 + P.legOut), (beamY - P.legFoot) / 2, P.legSize, legH, P.legSize);
  put(GEO.BOX, ROLE.BODY, 0, beamY, W + 2 * P.legOut + P.legSize, beamH, depth);
}

/**
 * Writes the parts of one obstacle at race time `time` into `out` (Float32Array or array, STRIDE numbers per part,
 * starting at `at`) and returns the number of parts. W is the road width at the obstacle's frame.
 */
export function obstacleParts(def, W, time, out, at = 0) {
  _out = out; _at = at; n = 0;
  const c = obstacleX(def, W), h = def.widthRatio * W / 2, P = POSE;
  const blocked = blockedIntervals(def, W, time, iv);
  const flash = (Math.floor(time * 2 * P.flashHz) & 1) === 0;
  switch (def.kind) {
    case 'pylon': {
      const H = P.pylonHeight + P.sink;
      put(GEO.PRISM, ROLE.BODY, c, (P.pylonHeight - P.sink) / 2, 2 * P.pylonCore * h, H, 2 * P.pylonCore * h);
      for (let k = 0; k < P.collarY.length; k++) put(GEO.PRISM, ROLE.DANGER, c, P.collarY[k], 2 * h, P.collarH, 2 * h, k === 0 ? FLAG.HIT : 0);
      put(GEO.PRISM, ROLE.MARK, c, P.pylonHeight - P.capH / 2, 2 * h, P.capH, 2 * h);
      break;
    }
    case 'barrier_low': {
      put(GEO.BOX, ROLE.BODY, c, (P.barrierHeight - P.sink) / 2, 2 * h, P.barrierHeight + P.sink, P.barrierDepth, FLAG.HIT);
      put(GEO.BOX, ROLE.DANGER, c, P.barrierHeight + 0.05, 2 * h, 0.1, 0.3);
      put(GEO.WALL, ROLE.FIELD, c, (P.barrierHeight + 0.1 + P.fieldTop) / 2, 2 * h, P.fieldTop - P.barrierHeight - 0.1, 1);
      break;
    }
    case 'laser_sweep': {
      const cc = (iv[0] + iv[1]) / 2;
      gantry(W, P.laserBeam, 0.5, 0.5);
      put(GEO.BOX, ROLE.BODY, cc, P.laserHead + 0.15, 2 * h, 0.3, 0.7);
      put(GEO.WALL, ROLE.DANGER, cc, P.laserHead / 2, 2 * h, P.laserHead, 1, FLAG.HIT);
      break;
    }
    case 'crusher': {
      const p = frac(def.frequency * time + def.phaseOffset);
      let lift = 0, transit = 0;
      if (!blocked) {
        if (p >= P.crusherWarn) { const u = (p - P.crusherWarn) / (1 - P.crusherWarn); lift = P.crusherLift * (1 - u * u); }       // falls faster and faster
        else { const u = Math.min(1, Math.max(0, (p - P.crusherDuty) / P.crusherRise)); lift = P.crusherLift * u * u * (3 - 2 * u); }
        transit = lift < P.crusherLift ? FLAG.TRANSIT : 0;
      }
      gantry(W, P.crusherBeam, 0.6, 0.8);
      put(GEO.BOX, ROLE.BODY, c, lift + P.crusherHeight / 2, 2 * h - 0.04, P.crusherHeight, P.crusherDepth, transit);
      put(GEO.BOX, blocked ? ROLE.DANGER : ROLE.MARK, c, lift + 0.25, 2 * h, 0.5, P.crusherDepth + 0.04, (blocked ? FLAG.HIT : 0) | transit);
      const top = lift + P.crusherHeight, bottom = P.crusherBeam - 0.3;
      for (let s = -1; s <= 1; s += 2) put(GEO.BOX, ROLE.BODY, c + s * 0.5 * h, (top + bottom) / 2, 0.4, Math.max(0.01, bottom - top), 0.4);
      break;
    }
    case 'pulse_ring': {
      const gate = (1 - def.widthRatio) * W, lim = (W - gate) / 2, cg = Math.min(lim, Math.max(-lim, c));
      const p = frac(def.frequency * time + def.phaseOffset), warn = !blocked && p >= P.ringWarn;
      gantry(W, P.ringBeam, 0.5, 0.6);
      for (let k = 0; k < 2; k++) {
        const lo = k === 0 ? -W / 2 : cg + gate / 2, hi = k === 0 ? cg - gate / 2 : W / 2;     // the two spans either side of the gate
        const mid = (lo + hi) / 2, len = hi - lo;
        if (len < 0.05) continue;
        put(GEO.BOX, ROLE.BODY, mid, P.ringBeam - 0.4, Math.max(0.1, len - 0.2), 0.3, 0.6);
        if (blocked) put(GEO.WALL, ROLE.DANGER, mid, P.ringTop / 2, len, P.ringTop, 1, FLAG.HIT);
        else if (warn && flash) put(GEO.WALL, ROLE.WARN, mid, P.ringTop / 2, len, P.ringTop, 1);
      }
      for (let s = -1; s <= 1; s += 2) put(GEO.BOX, ROLE.MARK, cg + s * gate / 2, P.ringBeam - 0.85, 0.3, 1.2, 0.3);
      break;
    }
    default: break;
  }
  _out = null;
  return n;
}

/** The largest number of parts any obstacle kind produces, per geometry: [BOX, PRISM, WALL]. Used to size the instance buffers. */
export const PARTS_PER_KIND = Object.freeze({
  pylon: [0, 4, 0], barrier_low: [2, 0, 1], laser_sweep: [4, 0, 1], crusher: [7, 0, 0], pulse_ring: [7, 0, 2],
});

/**
 * Deck markings of one obstacle, as items for roadProfile.buildPaint (kinds 7 crusher zone, 8 pulse ring span, 9 laser line).
 * L is the lap length. The paint shader reads the cycle from freq and phase with the same formula as the engine:
 * p = fract(freq * time + phase).
 */
export function obstaclePaint(def, W, L, items = []) {
  const c = obstacleX(def, W), h = def.widthRatio * W / 2, s = def.t * L, P = POSE;
  const add = (kind, len, x, halfWidth) => { const s0 = (((s - len / 2) % L) + L) % L; items.push({ kind, s0, s1: s0 + len, x, halfWidth, freq: def.frequency, phase: def.phaseOffset }); };
  if (def.kind === 'crusher') add(7, P.crusherPad, c, h);
  else if (def.kind === 'laser_sweep') add(9, P.laserPad, c, Math.min(W / 2, P.laserAmp * W + h));
  else if (def.kind === 'pulse_ring') {
    const gate = (1 - def.widthRatio) * W, lim = (W - gate) / 2, cg = Math.min(lim, Math.max(-lim, c));
    for (const [lo, hi] of [[-W / 2, cg - gate / 2], [cg + gate / 2, W / 2]]) if (hi - lo >= 0.05) add(8, P.ringPad, (lo + hi) / 2, (hi - lo) / 2);
  }
  return items;
}
