// src/render/jetTips.js — wingtip vapour of the jets (Stage 4 prompt 8.2): two pale ribbons per jet under high load.
//
// createTipRibbons({ parent, ships }) -> { update(race, view, dt), dispose() }
//
// One ribbon pool of its own (two ribbons for each of eight racers), so it cannot starve another effect. Per jet and frame:
//   load = |sin(bank)| / sin 65 deg * (speed / 110)^2,   bank = barrelTimer > 0 ? steer * 65 deg : roll
//   on   = load >= 0.55 or barrelTimer > 0
// A ribbon is taken when `on` starts, at 0.35 * smoothstep(0.55, 0.9, load) of pale grey; points are added every TIP_STEP
// metres along the tip's way (several in one long frame), never once per frame, so a ribbon is about 17 m long at any
// frame rate; it is let go when `on` ends. Vapour, not light: the level is far below the bloom threshold and the material carries no glow flag.
// The tips come from the jet model (ShipModel.tips, model space, following the sweep). Nothing in update allocates.
import { Vector3 } from 'three';
import { TUNING } from '../engine/tuning.js';
import { createRibbonPool } from './combatVfx.js';

const J = TUNING.jet;
export const TIPS = Object.freeze({ count: 16, points: 14, width: 0.05, color: 0xdfe8f0, level: 0.35, on: 0.55, full: 0.9, step: 1.2, vRef: 110 });
const RACERS = TIPS.count / 2;
const SIN_BANK = Math.sin(J.BANK_MAX);
const smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** The load of a jet's pose and state (exported for the tests). */
export function tipLoad(p) {
  const bank = p.barrelTimer > 0 ? p.steer * J.BANK_MAX : p.roll, v = p.speed / TIPS.vRef;
  return (Math.abs(Math.sin(bank)) / SIN_BANK) * v * v;
}

export function createTipRibbons({ parent, ships }) {
  const pool = createRibbonPool({ parent, count: TIPS.count, points: TIPS.points, width: TIPS.width });
  pool.mesh.material.userData.glow = false;           // vapour, not light
  const slot = new Int32Array(TIPS.count).fill(-1);   // racer id * 2 + side -> ribbon id, or -1
  const last = new Float64Array(TIPS.count * 3);      // the point last added to each slot's ribbon
  const p = new Vector3(), q = new Vector3(), side = new Vector3();
  let race = null;

  function releaseRacer(id) { for (let k = id * 2; k < id * 2 + 2; k++) if (slot[k] >= 0) { pool.release(slot[k]); slot[k] = -1; } }
  function releaseAll() { for (let id = 0; id < RACERS; id++) releaseRacer(id); }

  function update(r, view, dt) {
    if (r !== race) { releaseAll(); race = r; }
    if (race && race.racers && race.jetRace) {
      const n = Math.min(race.racers.length, RACERS);
      for (let id = 0; id < n; id++) {
        const st = race.racers[id], pose = view && view.racers && view.racers[id] ? view.racers[id] : st;
        const load = tipLoad({ barrelTimer: st.barrelTimer, steer: st.steer, roll: pose.roll, speed: st.speed });
        const on = (load >= TIPS.on || st.barrelTimer > 0) && !(st.respawnTimer > 0);
        const tips = on ? ships.getTips(id) : null, m = tips ? ships.getMatrix(id) : null;
        if (!m) { releaseRacer(id); continue; }
        side.setFromMatrixColumn(m, 0).normalize();
        for (let s = 0; s < 2; s++) {
          const k = id * 2 + s;
          p.copy(tips[s]).applyMatrix4(m);
          if (slot[k] < 0) {
            const rib = pool.acquire(TIPS.color, TIPS.level * smoothstep(TIPS.on, TIPS.full, Math.max(load, st.barrelTimer > 0 ? TIPS.full : 0)));
            for (let j = 0; j < TIPS.count; j++) if (slot[j] === rib) slot[j] = -1;   // the pool took the oldest ribbon from another slot
            slot[k] = rib;
            pool.push(rib, p, side); last[k * 3] = p.x; last[k * 3 + 1] = p.y; last[k * 3 + 2] = p.z;
            continue;
          }
          // by distance, not by frame: one point every TIP_STEP metres along the way the tip went, however long the frame
          const dx = p.x - last[k * 3], dy = p.y - last[k * 3 + 1], dz = p.z - last[k * 3 + 2], d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d < TIPS.step) continue;
          const steps = Math.floor(d / TIPS.step);
          if (steps > TIPS.points) { pool.push(slot[k], p, side); last[k * 3] = p.x; last[k * 3 + 1] = p.y; last[k * 3 + 2] = p.z; continue; }   // a jump
          for (let j = 1; j <= steps; j++) {
            const f = (j * TIPS.step) / d;
            q.set(last[k * 3] + dx * f, last[k * 3 + 1] + dy * f, last[k * 3 + 2] + dz * f);
            pool.push(slot[k], q, side);
          }
          last[k * 3] = q.x; last[k * 3 + 1] = q.y; last[k * 3 + 2] = q.z;
        }
      }
      for (let id = n; id < RACERS; id++) releaseRacer(id);
    } else releaseAll();
    pool.update(dt);
  }

  return {
    update,
    /** The pool (tests). */
    get pool() { return pool; },
    dispose() { releaseAll(); pool.dispose(); race = null; },
  };
}
