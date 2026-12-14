// src/render/targeting.js — what the held weapon would be aimed at (pure: no DOM, no clock, no three)
//
// pickTarget(racers, player, trackLength, out, jet) -> out { id, distance, kind }   kind 0 none, 1 seeker lock, 2 bolt line
//
// One rule for the cockpit visor's lock marker, with the numbers of Stage 1's HUD reticle (hud.js keeps them as local
// constants, so they are typed here with the same values). Candidates are racers that are not the player, not a ghost,
// not finished and in play. `out` is reused: nothing is allocated.
// Stage 4: in a jet race (jet true) the test is the engine's jetAim, in track space, from the public state only: within
// SEEKER_RANGE and SEEKER_CONE of the jet's flight direction for a seeker, AIM_RANGE and AIM_CONE for a bolt (the shot the
// engine aims). The flight direction is (cos g cos psi, cos g sin psi, sin g) = (sqrt(1 - nx^2 - ny^2), vx / v, vy / v), as
// jetPhysics writes vx and vy, so the marker never promises a lock the engine will not give.
import { TUNING } from '../engine/tuning.js';

const J = TUNING.jet, COS_SEEKER = Math.cos(J.SEEKER_CONE), COS_AIM = Math.cos(J.AIM_CONE);

export const TARGETING = Object.freeze({ seekerRange: 320, boltRange: 140, boltHalfWidth: 1.5 });

const wrap01 = (v) => v - Math.floor(v);

/** Fills `out` with the nearest racer ahead that the held weapon would go for; id -1 (kind 0) when there is none. */
export function pickTarget(racers, player, trackLength, out = { id: -1, distance: 0, kind: 0 }, jet = false) {
  out.id = -1; out.distance = 0; out.kind = 0;
  if (!player || !racers) return out;
  const w = player.heldWeapon;
  const kind = w === 'SEEKER_MISSILE' ? 1 : w === 'PLASMA_BOLT' ? 2 : 0;
  if (!kind) return out;
  if (jet) return jetTarget(racers, player, trackLength, out, kind);
  const range = kind === 1 ? TARGETING.seekerRange : TARGETING.boltRange;
  let best = Infinity;
  for (let i = 0; i < racers.length; i++) {
    const r = racers[i];
    if (r === player || r.isPlayer || r.isGhost || r.finished || r.respawnTimer > 0) continue;
    const ahead = wrap01(r.t - player.t) * trackLength;
    if (!(ahead > 0) || ahead > range || ahead >= best) continue;
    if (kind === 2 && Math.abs(r.x - player.x) > TARGETING.boltHalfWidth) continue;
    best = ahead; out.id = r.id; out.distance = ahead;
  }
  if (out.id >= 0) out.kind = kind;
  return out;
}

/** The jet race's rule: jetAim of combat.js on the public state. */
function jetTarget(racers, player, L, out, kind) {
  const range = kind === 1 ? J.SEEKER_RANGE : J.AIM_RANGE, cosCone = kind === 1 ? COS_SEEKER : COS_AIM;
  const v = player.speed, nx = v > 1e-9 ? player.vx / v : 0, ny = v > 1e-9 ? player.vy / v : 0, ns = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
  let best = Infinity;
  for (let i = 0; i < racers.length; i++) {
    const o = racers[i];
    if (o === player || o.isPlayer || o.isGhost || o.finished || o.respawnTimer > 0) continue;
    const d = wrap01(o.t - player.t) * L;
    if (!(d > 0 && d <= range && d < best)) continue;
    const dx = o.x - player.x, dy = o.y - player.y;
    if (d * ns + dx * nx + dy * ny >= cosCone * Math.sqrt(d * d + dx * dx + dy * dy)) { best = d; out.id = o.id; out.distance = d; }
  }
  if (out.id >= 0) out.kind = kind;
  return out;
}
