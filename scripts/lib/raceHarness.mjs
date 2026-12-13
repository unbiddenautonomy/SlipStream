// scripts/lib/raceHarness.mjs — headless all-AI race runner and its statistics (plan 07 section 7.3).
//
// runRace builds one race with every car on the AI (options.playerAutopilot), steps it to the results (or 2 x 140 s),
// drains the events into counters, tests the invariants of 07 section 7.3 after every step and folds the race hash.
// Counters come from public state and events only; race.aux is read for nothing but timing.

import { RACE_EVENTS, OBSTACLE_KINDS, FIXED_DT, createRaceConfig } from '../../src/contracts.js';
import { hashStep } from '../../src/engine/prng.js';
import { createRace } from '../../src/engine/race.js';

const EVENT_INDEX = new Map(Object.values(RACE_EVENTS).map((t, i) => [t, i]));
const NO_WEAPONS_IN_SPEED = new Set(['weapon_pickup', 'weapon_fire', 'absorb', 'shield_block', 'projectile_block']);
const AFTER_GO_ONLY = new Set(['pad', 'hit', 'weapon_pickup', 'weapon_fire', 'absorb']);
const OBSTACLE_KIND = new Set(OBSTACLE_KINDS);
const TIME_LIMIT_PER_LAP = 140;

/**
 * @param {object} track
 * @param {{mode?: string, laps?: number, aiCount?: number, aiSkill?: number, raceSeed?: number, speedScale?: number,
 *   crestHops?: boolean, hashEvery?: number, maxViolations?: number}} [opts]
 */
export function runRace(track, opts = {}) {
  const { mode = 'speed', laps = 2, aiCount = 7, aiSkill = 0.6, raceSeed = 1, speedScale = 1, crestHops = true } = opts;
  const config = createRaceConfig({ mode, laps, aiCount, aiSkill, raceSeed, ghostEnabled: false, speedScale, crestHops });
  const race = createRace(track, config, { playerAutopilot: true });
  const n = race.racers.length, dt = FIXED_DT;
  const st = {
    id: track.recipe ? track.recipe.id : '', racers: n, laps, carLaps: n * laps, steps: 0, ms: 0,
    unfinished: 0, falls: 0, stuck: 0, landings: 0, hardLandings: 0, wall: 0, bumps: 0, obstacleHits: 0, weaponHits: 0,
    hits: 0, nearMisses: 0, vMax: 0, winnerLap: null, overdrive: 0, boostPads: 0, hops: 0, flowSum: 0, flowSamples: 0,
    limps: 0, spread: null, orderChanges: 0, rowsActive: 0, rowsAll: 0, rowCrossings: 0, shieldBlocks: 0, projectileBlocks: 0,
    fired: {}, pickups: 0, absorbs: 0, limpHitWrecks: 0, hash: 0x811c9dc5, violations: [], counts: {},
  };
  const fail = (msg) => { if (st.violations.length < (opts.maxViolations ?? 20)) st.violations.push(`${st.id} t=${race.time.toFixed(3)}: ${msg}`); };

  // invariant 8, once per race
  const all = new Set(track.obstacles);
  if (race.obstacles.some((o) => !all.has(o))) fail('race.obstacles is not a subset of track.obstacles');
  if (speedScale === 1 && (race.obstacles.length !== track.obstacles.length || race.obstacles.some((o, k) => o !== track.obstacles[k]))) fail('race.obstacles differs from track.obstacles at speedScale 1');
  st.rowsAll = new Set(track.obstacles.map((o) => o.t)).size;
  st.rowsActive = new Set(race.obstacles.map((o) => o.t)).size;
  st.rowCrossings = st.rowsActive * laps * n;

  const progress = race.racers.map((r) => r.progress);
  const finishedBefore = new Array(n).fill(false);
  const limpOpen = new Array(n).fill(false);
  let order = race.racers.map((r) => r.rank).join(',');
  const onEvent = (e) => {
    const k = e.type + (e.detail ? ':' + e.detail : '');
    st.counts[k] = (st.counts[k] || 0) + 1;
    st.hash = hashStep(hashStep(hashStep(st.hash, EVENT_INDEX.get(e.type)), e.racerId + 1), Math.round(e.time * 1000));
    if (AFTER_GO_ONLY.has(e.type)) {
      if (e.time < 0) fail(`${e.type} before GO`);
      if (e.racerId >= 0 && finishedBefore[e.racerId]) fail(`${e.type} for finished racer ${e.racerId}`);
    }
    if (mode === 'speed' && NO_WEAPONS_IN_SPEED.has(e.type)) fail(`${e.type} in Speed mode`);
    switch (e.type) {
      case 'wreck':
        if (e.detail === 'gap' || e.detail === 'abyss') st.falls++;
        else if (e.detail === 'manual') st.stuck++;
        else if (e.detail === 'limp_hit') { st.limpHitWrecks++; if (e.otherId < 0) st.obstacleHits++; }
        limpOpen[e.racerId] = false;
        break;
      case 'jump_land': if (e.detail === 'hop') st.hops++; else { st.landings++; if (e.detail === 'hard') st.hardLandings++; } break;
      case 'bump': st.bumps++; break;
      case 'hit': st.hits++; if (OBSTACLE_KIND.has(e.detail)) st.obstacleHits++; else st.weaponHits++; break;
      case 'near_miss': st.nearMisses++; break;
      case 'pad': if (e.detail === 'boost') st.boostPads++; break;
      case 'limp_enter': st.limps++; if (limpOpen[e.racerId]) fail(`racer ${e.racerId}: limp_enter twice without limp_exit or wreck`); limpOpen[e.racerId] = true; break;
      case 'limp_exit': limpOpen[e.racerId] = false; break;
      case 'shield_block': st.shieldBlocks++; break;
      case 'projectile_block':
        st.projectileBlocks++;
        if (!(e.racerId >= 0 && e.racerId < n) || !race.obstacles.some((o) => o.id === e.value) || !(e.detail === 'PLASMA_BOLT' || e.detail === 'SEEKER_MISSILE')) fail(`malformed projectile_block ${JSON.stringify(e)}`);
        break;
      case 'weapon_fire': st.fired[e.detail] = (st.fired[e.detail] || 0) + 1; break;
      case 'weapon_pickup': st.pickups++; break;
      case 'absorb': st.absorbs++; break;
      default:
    }
  };

  const limit = laps * TIME_LIMIT_PER_LAP;
  const t0 = process.hrtime.bigint();
  while (!race.results && race.time <= limit) {
    for (let i = 0; i < n; i++) finishedBefore[i] = race.racers[i].finished;
    race.step(null);
    st.steps++;
    race.drainEvents(onEvent);
    const racing = race.phase === 'racing' || race.phase === 'finished';
    const ranks = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const r = race.racers[i], spec = race.aux[i].spec;
      if (!(Number.isFinite(r.t) && Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.speed) && Number.isFinite(r.capacitor))) fail(`racer ${i}: non-finite state`);
      if (!(r.capacitor >= 0 && r.capacitor <= spec.capacitorMax)) fail(`racer ${i}: capacitor ${r.capacitor}`);
      if (!(Number.isInteger(r.flowMultiplier) && r.flowMultiplier >= 1 && r.flowMultiplier <= 5)) fail(`racer ${i}: flowMultiplier ${r.flowMultiplier}`);
      if (r.rank >= 1 && r.rank <= n) ranks[r.rank - 1]++;
      if (r.progress < progress[i]) fail(`racer ${i}: progress went from ${progress[i]} to ${r.progress}`);
      progress[i] = r.progress;
      if (racing) {
        if (r.isScraping) st.wall += dt;
        if (r.isOverdrive) st.overdrive += dt;
        if (r.respawnTimer === 0 && !r.finished) { st.flowSum += r.flowMultiplier; st.flowSamples++; }
        if (r.speed > st.vMax) st.vMax = r.speed;
      }
    }
    if (ranks.some((c) => c !== 1)) fail(`ranks are not a permutation: ${race.racers.map((r) => r.rank)}`);
    const ord = race.racers.map((r) => r.rank).join(',');
    if (racing && ord !== order) st.orderChanges++;
    order = ord;
    if (race.stepIndex % 120 === 0) {
      for (const r of race.racers) {
        st.hash = hashStep(st.hash, Math.round(r.t * 1e6)); st.hash = hashStep(st.hash, Math.round(r.x * 1000));
        st.hash = hashStep(st.hash, Math.round(r.speed * 1000)); st.hash = hashStep(st.hash, Math.round(r.capacitor * 100));
        st.hash = hashStep(st.hash, r.flowMultiplier); st.hash = hashStep(st.hash, r.lap); st.hash = hashStep(st.hash, r.rank);
      }
    }
  }
  st.ms = Number(process.hrtime.bigint() - t0) / 1e6;
  st.hash >>>= 0;
  const fin = race.racers.filter((r) => r.finished).map((r) => r.totalTime).sort((a, b) => a - b);
  st.unfinished = n - fin.length;
  if (fin.length) { st.winnerLap = fin[0] / laps; st.spread = fin[fin.length - 1] - fin[0]; }
  st.race = race;
  return st;
}

/** Sum the statistics of several races (numbers add, objects merge, lists concatenate). */
export function sumRaces(list) {
  const t = { races: list.length, winnerLaps: [], spreads: [], violations: [], fired: {}, counts: {} };
  for (const s of list) {
    for (const [k, v] of Object.entries(s)) {
      if (k === 'race' || k === 'id' || k === 'hash') continue;
      if (typeof v === 'number') t[k] = k === 'vMax' ? Math.max(t[k] || 0, v) : (t[k] || 0) + v;
    }
    if (s.winnerLap !== null) t.winnerLaps.push(s.winnerLap);
    if (s.spread !== null) t.spreads.push(s.spread);
    t.violations.push(...s.violations);
    for (const [k, v] of Object.entries(s.fired)) t.fired[k] = (t.fired[k] || 0) + v;
    for (const [k, v] of Object.entries(s.counts)) t.counts[k] = (t.counts[k] || 0) + v;
  }
  return t;
}
