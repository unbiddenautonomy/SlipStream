// src/engine/race.js — race director (plan 05 section 5.9).
//
// Slice 6 holds only the two factories that let unit tests and scripts/validate.mjs run the solver without a race.
// The director itself (createRace and its step) arrives with slice 7.

import { RACER_COUNT } from '../contracts.js';
import { TUNING } from './tuning.js';

/**
 * Engine-private per-racer record (02 section 2.6), every field at its neutral value.
 * @param {import('../contracts.js').VehicleSpec} spec
 */
export function createAux(spec) {
  return {
    spec,
    // solver
    s: 0, psiV: 0, beta: 0, driftVis: 0, pitchVel: 0, aLat: 0, aG: TUNING.ai.AG_DEFAULT, suspVel: 0, rollVis: 0,
    falling: false, fallCause: '', hop: false, hopTime: 0, hopArmed: true, lastGroundS: 0,
    out: { driftReleased: -1, landed: 0, wallImpact: 0, wrecked: false },
    // flowEnergy
    speedBonus: 0, accelMul: 1, gripMul: 1, steerMul: 1, handicap: 1, throttleLock: false,
    scrapeTime: 0, flowIdle: 0, stallTimer: 0, padId: -1, overdriveLatch: false, slingshotArmed: false,
    // obstacle rows
    nextRowK: -1, nextRowS: Infinity,
    // combat
    mineImmuneTimer: 0, fireDelay: 0,
    // race
    respawnS: 0, respawnX: 0, maxProgress: -Infinity, lastCrossTime: 0, bumpCooldown: new Float32Array(RACER_COUNT),
    // ai
    ai: null,
  };
}

/**
 * The environment a solver step receives (05 section 5.2). `emit(type, racerId, value, detail, otherId)` pushes a
 * RaceEvent; `auxList` is the race.aux array. race.js builds one per race and only updates `time` each step.
 */
export function createEnv(track, tk, config, emit, auxList) {
  return { track, tk, time: 0, config, emit, aux: auxList, grantWeapon: null };
}
