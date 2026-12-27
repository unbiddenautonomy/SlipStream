// src/render/carTrails.js — the cars' ribbon trails (Stage 3, 6.14).
//
// A quiet cue that a drift is charged or a boost is running: two thin ribbons per car in the car's palette colour, drawn
// from the trail anchors of a garage model. One ribbon pool of its own (the effects keep theirs for the missiles):
// sixteen ribbons are two for each of eight cars. The level 0.30 is far below the bloom threshold: a trail is a thin
// coloured line, not a light.
//
// createCarTrails({ parent, ships }) -> { update(race, view, dt), dispose() }
import { Vector3 } from 'three';
import { createRibbonPool } from './combatVfx.js';

export const TRAIL = Object.freeze({ count: 16, points: 24, width: 0.10, level: 0.30, minSpeed: 30 });
const RACERS = TRAIL.count / 2;                       // racer ids 0..7; the ghost (id 8) never has trails

/**
 * @param {{parent: Object, ships: Object}} opts  the world scene and the ship rig (getMatrix, getTrail).
 */
export function createCarTrails({ parent, ships }) {
  const pool = createRibbonPool({ parent, count: TRAIL.count, points: TRAIL.points, width: TRAIL.width });
  const slot = new Int32Array(TRAIL.count).fill(-1);  // racer id * 2 + side -> ribbon id, or -1
  const p = new Vector3(), side = new Vector3();
  let race = null;

  function releaseRacer(id) {
    for (let k = id * 2; k < id * 2 + 2; k++) if (slot[k] >= 0) { pool.release(slot[k]); slot[k] = -1; }
  }
  function releaseAll() { for (let id = 0; id < RACERS; id++) releaseRacer(id); }

  /** A racer's trails are on while it is on the road, fast, in play and drifting at tier 1 or boosting. */
  const wants = (r) => !r.isAirborne && r.speed >= TRAIL.minSpeed && !(r.respawnTimer > 0)
    && (r.driftTier >= 1 || r.boostTimer > 0 || r.isOverdrive);

  function update(r, view, dt) {
    if (r !== race) { releaseAll(); race = r; }
    if (race && race.racers) {
      const n = Math.min(race.racers.length, RACERS);
      for (let id = 0; id < n; id++) {
        const trail = view.trails !== false && wants(race.racers[id]) ? ships.getTrail(id) : null;
        const m = trail ? ships.getMatrix(id) : null;
        if (!m) { releaseRacer(id); continue; }
        side.setFromMatrixColumn(m, 0).normalize();
        for (let s = 0; s < 2; s++) {
          const k = id * 2 + s, a = trail.anchors[s];
          if (slot[k] < 0) {
            const rib = pool.acquire(trail.glow, TRAIL.level);
            for (let j = 0; j < TRAIL.count; j++) if (slot[j] === rib) slot[j] = -1;   // the pool took the oldest ribbon from another slot
            slot[k] = rib;
          }
          p.set(a[0], a[1], a[2]).applyMatrix4(m);
          pool.push(slot[k], p, side);
        }
      }
      for (let id = n; id < RACERS; id++) releaseRacer(id);
    }
    pool.update(dt);
  }

  return {
    update,
    dispose() { releaseAll(); pool.dispose(); race = null; },
  };
}
