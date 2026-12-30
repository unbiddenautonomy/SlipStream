// scripts/lib/raceHarness.mjs — headless all-AI race runner and its statistics (plan 07 section 7.3).
//
// runRace builds one race with every car on the AI (options.playerAutopilot), steps it to the results (or 2 x 140 s),
// drains the events into counters, tests the invariants of 07 section 7.3 after every step and folds the race hash.
// Counters come from public state and events only; race.aux is read for nothing but timing.

import { RACE_EVENTS, OBSTACLE_KINDS, FIXED_DT, DEFAULT_CAR_SPEC, createRaceConfig, createVehicleSpec } from '../../src/contracts.js';
import { MIN_SPACING, O, prepRows } from '../../src/engine/obstacles.js';
import { hashStep } from '../../src/engine/prng.js';
import { createRace } from '../../src/engine/race.js';
import { TUNING } from '../../src/engine/tuning.js';

const EVENT_INDEX = new Map(Object.values(RACE_EVENTS).map((t, i) => [t, i]));
const NO_WEAPONS_IN_SPEED = new Set(['weapon_pickup', 'weapon_fire', 'absorb', 'shield_block', 'projectile_block']);
const AFTER_GO_ONLY = new Set(['pad', 'hit', 'weapon_pickup', 'weapon_fire', 'absorb']);
const OBSTACLE_KIND = new Set(OBSTACLE_KINDS);
const JET_ONLY = new Set(['barrel_roll', 'deflect', 'ring', 'boundary']);   // Stage 4: a car race never emits these
const J = TUNING.jet;
const TIME_LIMIT_PER_LAP = 140;
const INSIDE = 0.05;                              // m a car may be inside a solid or another car after a step
// but for a car that comes down on another from a jump (carContact.js, `sunk`): the two slide apart at SINK_V, so what they
// overlap has to shrink every step, to nothing. SLIDE is nine tenths of a step of it: their own speeds move them a little too
const SLIDE = 0.9 * TUNING.contact.SINK_V * FIXED_DT;

/**
 * @param {object} track
 * @param {{mode?: string, laps?: number, aiCount?: number, aiSkill?: number, raceSeed?: number, speedScale?: number,
 *   crestHops?: boolean, hashEvery?: number, maxViolations?: number, playerSpec?: object, rivalSpecs?: object[],
 *   loadouts?: object[], designTopSpeed?: number}} [opts]   the last four go into the RaceConfig as they are (contract set 4)
 */
export function runRace(track, opts = {}) {
  const { mode = 'speed', laps = 2, aiCount = 7, aiSkill = 0.6, raceSeed = 1, speedScale = 1, crestHops = true } = opts;
  const init = { mode, laps, aiCount, aiSkill, raceSeed, ghostEnabled: false, speedScale, crestHops };
  for (const k of ['playerSpec', 'rivalSpecs', 'loadouts', 'designTopSpeed']) if (opts[k]) init[k] = opts[k];
  const config = createRaceConfig(init);
  const race = createRace(track, config, { playerAutopilot: true });
  const n = race.racers.length, dt = FIXED_DT;
  const st = {
    id: track.recipe ? track.recipe.id : '', racers: n, laps, carLaps: n * laps, steps: 0, ms: 0,
    unfinished: 0, falls: 0, stuck: 0, landings: 0, hardLandings: 0, wall: 0, bumps: 0, obstacleHits: 0, weaponHits: 0,
    hits: 0, nearMisses: 0, vMax: 0, winnerLap: null, overdrive: 0, boostPads: 0, hops: 0, flowSum: 0, flowSamples: 0,
    limps: 0, spread: null, orderChanges: 0, rowsActive: 0, rowsAll: 0, rowCrossings: 0, shieldBlocks: 0, projectileBlocks: 0,
    fired: {}, pickups: 0, absorbs: 0, limpHitWrecks: 0, landedOn: 0, hash: 0x811c9dc5, violations: [], counts: {},
    ranks: null, overdriveBy: new Array(n).fill(0),     // per racer id: final rank, seconds of Overdrive (lists: sumRaces skips them)
  };
  const fail = (msg) => { if (st.violations.length < (opts.maxViolations ?? 20)) st.violations.push(`${st.id} t=${race.time.toFixed(3)}: ${msg}`); };

  // invariant 8, once per race
  const all = new Set(track.obstacles);
  if (race.obstacles.some((o) => !all.has(o))) fail('race.obstacles is not a subset of track.obstacles');
  // every row is active while the race's spacing floor is the default car's (a faster build on the grid raises it)
  const floorOf = (v) => Math.max(MIN_SPACING, O.REACTION_TIME * v);
  // (every row the race rules pass: obstacles.rowRule drops a row too close ahead of a demanding chunk, and a timed gate on a bank)
  const std = prepRows(track).flatMap((r) => r.defs);
  if (!race.jetRace && floorOf(race.designSpeed) === floorOf(DEFAULT_CAR_SPEC.topSpeed) && (race.obstacles.length !== std.length || race.obstacles.some((o, k) => o !== std[k]))) fail('race.obstacles differs from the planned rows the race rules pass, at the default design speed');
  st.rowsAll = new Set(track.obstacles.map((o) => o.t)).size;
  st.rowsActive = new Set(race.obstacles.map((o) => o.t)).size;
  st.rowCrossings = st.rowsActive * laps * n;

  const progress = race.racers.map((r) => r.progress);
  const finishedBefore = new Array(n).fill(false), sinking = new Float64Array(n * n);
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
    if (!race.jetRace && (JET_ONLY.has(e.type) || (e.type === 'boost' && (e.detail === 'vortex' || e.detail === 'ring')))) fail(`${k} in a car race`);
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
        if (!(e.racerId >= 0 && e.racerId < n) || !(e.value >= 0 ? race.obstacles.some((o) => o.id === e.value) : !!race.jetElements && race.jetElements.hazards.some((h) => h.id === -1 - e.value)) || !(e.detail === 'PLASMA_BOLT' || e.detail === 'SEEKER_MISSILE')) fail(`malformed projectile_block ${JSON.stringify(e)}`);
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
      if (race.jetRace) {
        if (!(r.y >= J.HARD_DOWN - 0.5 && r.y <= J.HARD_UP + 0.5)) fail(`racer ${i}: jet height ${r.y}`);
        if (!(r.barrelTimer >= 0 && r.barrelTimer <= J.ROLL_TIME + 1e-9 && r.barrelCooldown >= 0 && r.barrelCooldown <= J.ROLL_COOLDOWN + 1e-9 && r.boundary >= 0)) fail(`racer ${i}: roll or boundary state out of range`);
      } else {
        if (r.barrelTimer !== 0 || r.barrelCooldown !== 0 || r.boundary !== 0) fail(`racer ${i}: a car carries jet state`);
        if (race.solids.overlap(i) > INSIDE) fail(`racer ${i}: ${race.solids.overlap(i).toFixed(3)} m inside a solid`);
        for (let j = i + 1; j < n; j++) {
          const deep = race.contacts.overlap(i, j), was = sinking[i * n + j], landed = was > 0 ? deep <= was - SLIDE : r.isAirborne || race.racers[j].isAirborne;
          if (deep > INSIDE && !landed) fail(`racer ${i}: ${deep.toFixed(3)} m inside racer ${j}`);
          if (deep > INSIDE && was === 0 && landed) st.landedOn++;
          sinking[i * n + j] = deep > INSIDE ? deep : 0;
        }
      }
      if (r.rank >= 1 && r.rank <= n) ranks[r.rank - 1]++;
      if (r.progress < progress[i]) fail(`racer ${i}: progress went from ${progress[i]} to ${r.progress}`);
      progress[i] = r.progress;
      if (racing) {
        if (r.isScraping) st.wall += dt;
        if (r.isOverdrive) { st.overdrive += dt; st.overdriveBy[i] += dt; }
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
        if (r.vehicleType === 'jet') st.hash = hashStep(st.hash, Math.round(r.y * 1000));
      }
    }
  }
  st.ms = Number(process.hrtime.bigint() - t0) / 1e6;
  st.hash >>>= 0;
  const fin = race.racers.filter((r) => r.finished).map((r) => r.totalTime).sort((a, b) => a - b);
  st.unfinished = n - fin.length;
  if (fin.length) { st.winnerLap = fin[0] / laps; st.spread = fin[fin.length - 1] - fin[0]; }
  st.ranks = race.racers.map((r) => r.rank);
  st.race = race;
  return st;
}

/**
 * A solo time trial with the whole game layer (Overdrive, recharge, pads, Flow): one car of `spec` on the AI at the
 * given skill (1 = pace 0.90, no row misses), `laps` laps of which the first, from the standing start, is a warm-up.
 * Returns { finished, lapTime (mean of the timed laps, s), laps (every lap time), falls, wall (s), overdrive (s per
 * timed lap) }.
 */
export function runTimeTrial(track, spec = createVehicleSpec(), { laps = 3, aiSkill = 1, speedScale = 1 } = {}) {
  const config = createRaceConfig({ mode: 'speed', laps, aiCount: 0, aiSkill, raceSeed: 1, ghostEnabled: false, speedScale, playerSpec: spec });
  const race = createRace(track, config, { playerAutopilot: true });
  const me = race.racers[0], times = [], dt = FIXED_DT, limit = laps * TIME_LIMIT_PER_LAP;
  let falls = 0, wall = 0, overdrive = 0;
  const onEvent = (e) => { if (e.type === 'lap') times.push(e.value); else if (e.type === 'wreck') falls++; };
  while (!race.results && race.time <= limit) {
    race.step(null);
    race.drainEvents(onEvent);
    if (me.lap >= 2 && !me.finished) { if (me.isScraping) wall += dt; if (me.isOverdrive) overdrive += dt; }
  }
  const timed = times.slice(1);
  return {
    finished: !!race.results && timed.length === laps - 1,
    lapTime: timed.length ? timed.reduce((a, b) => a + b, 0) / timed.length : NaN,
    laps: times, falls, wall, overdrive: overdrive / Math.max(1, laps - 1),
  };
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
