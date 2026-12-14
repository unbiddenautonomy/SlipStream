// src/engine/lapSim.js — one car, one timed lap, no race (plan 07 section 7.3; reference run-sim.mjs).
//
// The car is driven by the driving controller alone (no game layer). The first lap is a warm-up from a rolling start;
// the second is timed. Used by `npm run validate` (check `laps`), by unit tests and by the Studio's curation check.

import { createVehicleSpec, createRacerState, createRaceConfig, createInputState, RACE_EVENTS, FIXED_DT } from '../contracts.js';
import { blockedIntervals, MIN_SPACING, O } from './obstacles.js';
import { carSolver, prepTrack, frameIdx } from './carPhysics.js';
import { prepAi, aiDrive } from './ai.js';
import { createAux, createEnv } from './race.js';
import { TUNING } from './tuning.js';

const C = TUNING.car, EV = RACE_EVENTS;
const TIME_LIMIT = 500;            // s; a track that is not done by then is a timeout
const HOP_HIT_WINDOW = 0.5;        // s after a crest hop lands during which an obstacle hit still counts as a hop hit
const RESPAWN_SPEED = 35, ROLLING_START = 60, RESPAWN_AHEAD = 3;

/**
 * @param {object} track  a built TrackDef with obstacles
 * @param {{pace?: number, drift?: boolean, avoid?: boolean, crestHops?: boolean, speedScale?: number,
 *   spec?: import('../contracts.js').VehicleSpec}} [opts]   spec: the car that drives the lap (the default car when left out)
 * @returns {{finished: boolean, timeout: boolean, nonFinite: boolean, lapTime: number, meanSpeed: number, wall: number,
 *   rows: number, hits: number, hopHits: number, falls: number, clean: number, hard: number, hops: number, hopAirMax: number,
 *   t1: number, t2: number, crestEvents: number}}
 */
export function runLap(track, { pace = 0.78, drift = true, avoid = true, crestHops = true, speedScale = 1, spec = createVehicleSpec() } = {}) {
  const dt = FIXED_DT;
  const state = createRacerState(0), aux = createAux(spec);
  const config = createRaceConfig({ speedScale, crestHops });
  const tk = prepTrack(track, Math.max(MIN_SPACING, O.REACTION_TIME * speedScale * spec.topSpeed));
  const seed = track.recipe ? track.recipe.seed : 0;
  aux.ai = prepAi(tk, pace, spec, (seed & 1) ? 1 : -1, 0, speedScale);
  aux.s = 0; state.x = 0; state.speed = ROLLING_START;
  const { N, L, ds } = tk, frames = track.frames;

  const st = { finished: false, timeout: false, nonFinite: false, lapTime: 0, meanSpeed: 0, wall: 0, rows: 0, hits: 0, hopHits: 0,
    falls: 0, clean: 0, hard: 0, hops: 0, hopAirMax: 0, t1: 0, t2: 0, crestEvents: 0 };
  let time = 0, timed = false, lapStart = 0, hopT0 = -1, sinceHopLand = 9;
  const emit = (type, racerId, value, detail) => {
    if (type === EV.JUMP_LAUNCH) { if (detail === 'crest') { st.crestEvents++; hopT0 = time; } else hopT0 = -1; }
    if (type === EV.JUMP_LAND && detail === 'hop') {
      st.crestEvents++;
      if (hopT0 >= 0 && timed) { st.hops++; st.hopAirMax = Math.max(st.hopAirMax, time - hopT0 + dt); }
      hopT0 = -1; sinceHopLand = 0;
    }
    if (!timed) return;
    if (type === EV.JUMP_LAND && detail !== 'hop') { if (detail === 'hard') st.hard++; else st.clean++; }
    if (type === EV.DRIFT_RELEASE) { if (value === 1) st.t1++; else if (value === 2) st.t2++; }
  };
  const env = createEnv(track, tk, config, emit, [aux]);
  const input = createInputState(), cfg = { drift, avoid, others: null, padTarget: null }, tmp = [0, 0, 0, 0];

  while (time < TIME_LIMIT) {
    aiDrive(state, aux, tk, time, cfg, input);
    aux.accelMul = (1 + (state.boostTimer > 0 ? C.BOOST_ACCEL_BONUS : 0)) * speedScale;   // what flowEnergy.pre would set here
    const sPrev = aux.s;
    env.time = time + dt; carSolver.step(state, input, env, dt); time += dt; sinceHopLand += dt;
    if (!Number.isFinite(state.speed) || !Number.isFinite(state.x) || !Number.isFinite(aux.s) || !Number.isFinite(state.y)) { st.nonFinite = true; break; }
    if (aux.out.wrecked) {
      // no race here, so the harness respawns: past the hazard, on the next railed frame that is not a gap
      if (timed) st.falls++;
      let i = frameIdx(tk, aux.s), guard = 0;
      while ((frames[i].isGap || !frames[i].hasRails) && guard++ < 200) i = (i + 1) % N;
      aux.s = Math.floor(aux.s / L) * L + ((i + RESPAWN_AHEAD) % N) * ds; if (aux.s < sPrev) aux.s += L;
      state.x = 0; state.y = 0; state.vy = 0; state.speed = RESPAWN_SPEED; state.pitch = 0; state.isAirborne = false;
      aux.psiV = 0; aux.beta = 0; aux.pitchVel = 0; aux.falling = false;
    }
    if (timed) {
      if (state.isScraping) st.wall += dt;
      const a = ((sPrev % L) + L) % L, b = a + (aux.s - sPrev);
      for (let k = 0; k < tk.rows.length; k++) {
        const r = tk.rows[k], rs = r.s < a ? r.s + L : r.s;
        if (!(rs > a && rs <= b)) continue;
        st.rows++;
        let hit = false;
        for (const d of r.defs) {
          const n = blockedIntervals(d, tk.W[r.i], time, tmp);
          for (let m = 0; m < n; m++) if (state.x + C.CAR_HALF > tmp[2 * m] && state.x - C.CAR_HALF < tmp[2 * m + 1]) hit = true;
        }
        if (hit) { st.hits++; if (aux.hop || sinceHopLand < HOP_HIT_WINDOW) st.hopHits++; }
      }
    }
    if (!timed && aux.s >= L) { timed = true; lapStart = aux.s; st.lapTime = 0; }
    else if (timed) { st.lapTime += dt; if (aux.s >= lapStart + L) { st.finished = true; break; } }
  }
  st.timeout = !st.finished && !st.nonFinite;
  st.meanSpeed = st.finished ? L / st.lapTime : 0;
  return st;
}
