// src/render/targeting.js — what the held weapon would be aimed at (pure: no DOM, no clock, no three)
//
// pickTarget(racers, player, trackLength, out) -> out { id, distance, kind }   kind 0 none, 1 seeker lock, 2 bolt line
//
// One rule for the cockpit visor's lock marker, with the numbers of Stage 1's HUD reticle (hud.js keeps them as local
// constants, so they are typed here with the same values). Candidates are racers that are not the player, not a ghost,
// not finished and in play. `out` is reused: nothing is allocated.

export const TARGETING = Object.freeze({ seekerRange: 320, boltRange: 140, boltHalfWidth: 1.5 });

const wrap01 = (v) => v - Math.floor(v);

/** Fills `out` with the nearest racer ahead that the held weapon would go for; id -1 (kind 0) when there is none. */
export function pickTarget(racers, player, trackLength, out = { id: -1, distance: 0, kind: 0 }) {
  out.id = -1; out.distance = 0; out.kind = 0;
  if (!player || !racers) return out;
  const w = player.heldWeapon;
  const kind = w === 'SEEKER_MISSILE' ? 1 : w === 'PLASMA_BOLT' ? 2 : 0;
  if (!kind) return out;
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
