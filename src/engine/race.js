// src/engine/race.js — race director (plan 05 sections 5.5, 5.6 and 5.9).
//
// createRace builds the grid, the per-racer records and the race's view of the track (active obstacle rows for the
// design speed); race.step runs one fixed step in the order of 05 section 5.9. The engine never calls presentation
// code: everything that happened is in race.events, drained by the caller.

import {
  RACE_EVENTS, RACER_COUNT, FIXED_DT, createRacerState, createInputState, createVehicleSpec, createJetSpec,
  validateVehicleSpec, completeVehicleSpec, createRaceEvent, wrap01,
} from '../contracts.js';
import { mulberry32, hash32, randInt } from './prng.js';
import { carSolver, prepTrack, frameIdx } from './carPhysics.js';
import { MIN_SPACING, O, activeObstacles, nextRowAfter, rowAfter, blockedIntervals } from './obstacles.js';
import { pre, post, slipstream, addFlow, resetFlow, launchRev, launchGrade, applyLaunch, onRoad } from './flowEnergy.js';
import { HEAVY, applyHeavyHit, createCombat, grant, step as combatStep, threatDistance } from './combat.js';
import { impactGeometry, impactKeep, applyCarImpact } from './impact.js';
import { createGhost, ghostStep } from './ghost.js';
import { create as aiCreate, drive as aiDriveRacer } from './ai.js';
import { jetSolver, createJetAux, prepJet, resetJet, jetBumps } from './jetPhysics.js';
import { planJetElements, jetElementsStep, initJetPlanes } from './jetElements.js';
import { TUNING } from './tuning.js';

const R = TUNING.race, BU = TUNING.bump, HT = TUNING.hit, IM = TUNING.impact, FL = TUNING.flow, C = TUNING.car, J = TUNING.jet;
const EV = RACE_EVENTS;
const SPEED_SCALE_RANGE = [0.8, 1.5];

/**
 * Engine-private per-racer record (02 section 2.6), every field at its neutral value.
 * @param {import('../contracts.js').VehicleSpec} spec
 */
export function createAux(spec) {
  return {
    spec: completeVehicleSpec(spec),
    // solver
    s: 0, psiV: 0, beta: 0, driftVis: 0, pitchVel: 0, aLat: 0, aG: TUNING.ai.AG_DEFAULT, suspVel: 0, rollVis: 0,
    spinVis: 0, spinVel: 0, sinceHit: 0,                 // impact pass: the fishtail after a hit, seconds since the last hit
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
    // the private flight state of a jet (Stage 4); null for a car
    jet: spec.type === 'jet' ? createJetAux() : null,
  };
}

/**
 * The environment a solver step receives (05 section 5.2). `emit(type, racerId, value, detail, otherId)` pushes a
 * RaceEvent; `auxList` is the race.aux array. race.js builds one per race and only updates `time` each step.
 */
export function createEnv(track, tk, config, emit, auxList) {
  return { track, tk, time: 0, config, emit, aux: auxList, grantWeapon: null };
}

/**
 * @param {object} track    a built TrackDef
 * @param {import('../contracts.js').RaceConfig} config
 * @param {{playerAutopilot?: boolean, ghost?: object}} [options]   ghost: the stored ghost of this track (06 section 6.7)
 */
export function createRace(track, config, options = {}) {
  const problems = validateVehicleSpec(config.playerSpec);
  if (problems.length) throw new Error(`createRace: invalid player spec: ${problems.join('; ')}`);
  if (!(config.speedScale >= SPEED_SCALE_RANGE[0] && config.speedScale <= SPEED_SCALE_RANGE[1])) {
    throw new Error(`createRace: speedScale ${config.speedScale} is outside ${SPEED_SCALE_RANGE[0]} to ${SPEED_SCALE_RANGE[1]}`);
  }
  const n = 1 + config.aiCount;
  if (!(Number.isInteger(config.aiCount) && config.aiCount >= 0 && n <= RACER_COUNT)) throw new Error(`createRace: aiCount ${config.aiCount} is outside 0 to 7`);
  const dt = FIXED_DT, L = track.length, T0 = -(R.GRID_HOLD + R.COUNTDOWN);
  // contract set 5: a race has one vehicle class, the player's; a jet course takes jets only
  const jetRace = config.playerSpec.type === 'jet';
  if (!jetRace && track.recipe && track.recipe.vehicle === 'jet') throw new Error('createRace: a jet course needs a jet race');
  const specs = [config.playerSpec];
  for (let id = 1; id < n; id++) {
    const given = config.rivalSpecs ? config.rivalSpecs[id - 1] : null;       // contract set 4: a missing entry is the default of the class
    if (given) { const bad = validateVehicleSpec(given); if (bad.length) throw new Error(`createRace: invalid spec of racer ${id}: ${bad.join('; ')}`); }
    if (given && given.type !== config.playerSpec.type) throw new Error(`createRace: racer ${id} is a '${given.type}' in a '${config.playerSpec.type}' race`);
    specs.push(given || (jetRace ? createJetSpec() : createVehicleSpec()));
  }

  // row spacing for the design speed of this race
  let top = config.designTopSpeed > 0 ? config.designTopSpeed : 0;         // contract set 4: one design speed for every grid
  for (const sp of specs) top = Math.max(top, sp.topSpeed);
  const designSpeed = config.speedScale * top;
  const minSpacing = Math.max(MIN_SPACING, O.REACTION_TIME * designSpeed);
  const tk = prepTrack(track, minSpacing);
  for (const row of tk.rows) row.byLane = row.defs.slice().sort((a, b) => a.lane - b.lane || a.id - b.id);
  const jetElements = jetRace ? planJetElements(track, tk.rows, prepJet(tk), minSpacing) : null;

  // grid: the player in slot 7, the rivals shuffled into slots 0, 1, 2, ...
  const raceRng = mulberry32(hash32(track.recipe ? track.recipe.seed : 0, config.raceSeed, 0x52414345));
  const order = []; for (let id = 1; id < n; id++) order.push(id);
  for (let i = order.length - 1; i > 0; i--) { const j = randInt(raceRng, i + 1); const t = order[i]; order[i] = order[j]; order[j] = t; }
  const slotOf = new Array(n); slotOf[0] = RACER_COUNT - 1; order.forEach((id, k) => { slotOf[id] = k; });

  const racers = [], aux = [], inputs = [];
  for (let id = 0; id < n; id++) {
    const state = createRacerState(id), a = createAux(specs[id]);
    state.vehicleType = specs[id].type;
    const slot = track.grid[slotOf[id]], row = slot.index >> 1;
    a.s = -(R.GRID_S0 + R.GRID_ROW * row); a.lastGroundS = a.s; a.maxProgress = a.s / L;
    state.x = slot.x; state.t = wrap01(a.s / L); state.capacitor = specs[id].capacitorMax; state.progress = a.maxProgress;
    if (jetRace) resetJet(state, a, J.GRID_Y);
    racers.push(state); aux.push(a); inputs.push(createInputState());
  }

  const events = [];
  const race = {
    track, config, tk, racers, aux, events, designSpeed,
    jetRace, jetElements,                                // Stage 4: the rings and aerial hazards of a jet race, else null
    obstacles: activeObstacles(track, minSpacing),
    // impact pass: by obstacle id, the race time until which a broken obstacle is down (0: standing; always 0 without
    // config.breakables). Read-only for rendering.
    brokenUntil: new Float64Array(track.obstacles.length),
    phase: 'grid', stepIndex: 0, time: T0, results: null, ghost: null, projectiles: [],
    playerAutopilot: !!options.playerAutopilot,
    inputs, slotOf, env: null, rng: raceRng,
    playerFinishTime: null, started: false,
  };
  const emit = (type, racerId, value = 0, detail = '', otherId = -1) => { events.push(createRaceEvent(type, racerId, race.time, value, detail, otherId)); };
  const broken = race.brokenUntil; tk.brokenUntil = broken;            // the AI and the projectiles read it through tk and race
  const down = [], rowSOf = new Float64Array(track.obstacles.length);  // obstacles down and not yet cleared to come back; the arc position of each
  for (const r of tk.rows) for (const d of r.defs) rowSOf[d.id] = r.s;
  const env = createEnv(track, tk, config, emit, aux);
  env.time = T0;
  race.env = env;
  createCombat(race);                                  // race.projectiles (never used in Speed mode) and the grant stream
  if (config.mode === 'combat') env.grantWeapon = (state) => grant(race, state);
  race.ghost = createGhost(config.ghostEnabled ? options.ghost || null : null, config.playerSpec.type);   // recorder; player when a ghost is given
  race.threatDistance = (id) => threatDistance(race, id);

  const solvers = { car: carSolver, jet: jetSolver };
  const sPrev = new Float64Array(n), rankOrder = []; for (let id = 0; id < n; id++) rankOrder.push(id);

  // ---------------------------------------------------------------------------------------------- obstacle rows
  const initRows = (id) => { const r = nextRowAfter(tk, aux[id].s); aux[id].nextRowK = r.k; aux[id].nextRowS = r.s; };
  for (let id = 0; id < n; id++) { initRows(id); if (jetRace) initJetPlanes(race, id); }

  // ---------------------------------------------------------------------------------------------- wreck and respawn
  /** The gap a fall at or just after arc position s belongs to: { g, s0 } with s0 the unwrapped start of its lap, or null. */
  function gapAhead(s, maxFrames) {
    const i0 = frameIdx(tk, s);
    for (let k = 0; k <= maxFrames; k++) {
      const g = tk.gapOf[(i0 + k) % tk.N];
      if (g >= 0) {
        const lapBase = Math.floor((s + k * tk.ds) / L) * L;
        return { g, lapBase };
      }
    }
    return null;
  }
  function wreck(racer, detail, attackerId = -1) {
    if (racer.respawnTimer > 0) return;
    const a = aux[racer.id];
    racer.respawnTimer = R.RESPAWN_TIME;
    emit(EV.WRECK, racer.id, 0, detail, attackerId);
    resetFlow(racer, env);
    racer.heldWeapon = null; racer.driftDir = 0; racer.driftCharge = 0; racer.driftTier = 0; racer.boostTimer = 0; racer.boostPower = 0;
    racer.isOverdrive = false; racer.isLimpMode = false; racer.limpTimer = 0; racer.stunTimer = 0; racer.empTimer = 0; racer.slipstream = 0;
    racer.speed = 0; racer.vy = 0; racer.y = 0; racer.isAirborne = false; racer.vx = 0; racer.pitch = 0;
    a.falling = false; a.psiV = 0; a.beta = 0; a.driftVis = 0; a.pitchVel = 0; a.hop = false; a.hopTime = 0; a.hopArmed = true;
    a.spinVis = 0; a.spinVel = 0; racer.damage = 0;      // the drone brings back a whole car
    a.slingshotArmed = false; a.padId = -1;
    // respawn point
    let s = a.s, gap = null;
    if (detail === 'gap') gap = gapAhead(a.lastGroundS, tk.N);
    else if (detail === 'abyss') s = a.lastGroundS;
    else gap = gapAhead(a.s, Math.ceil(R.GAP_RESPAWN_GUARD / tk.ds));
    if (gap) {
      const gr = track.gaps[gap.g];
      let end = gap.lapBase + gr.tEnd * L; if (gr.tEnd <= gr.tStart) end += L;
      s = end + R.GAP_RESPAWN_AHEAD;
    }
    const f = track.frames[frameIdx(tk, s)];
    let x = 0;
    if (detail !== 'abyss' && f.profileType === 'split') x = (racer.branch || (racer.x >= 0 ? 1 : -1)) * f.splitOffset;
    if (!f.hasRails || a.jet) x = 0;
    if (a.jet) resetJet(racer, a, Math.min(J.RESPAWN_Y, tk.jet.yh[frameIdx(tk, s)] - J.TUBE_CLEAR));   // the drone holds a jet at its release height
    a.respawnS = s; a.respawnX = x;
    racer.t = wrap01(s / L); racer.x = x;            // public: where the drone holds the car until it is back in play
  }
  race.wreck = wreck;

  // ---------------------------------------------------------------------------------------------- bumps (05 section 5.5)
  function bumps() {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = racers[i], b = racers[j], A = aux[i], Bx = aux[j];
      if (A.bumpCooldown[j] > 0) A.bumpCooldown[j] = Math.max(0, A.bumpCooldown[j] - dt);
      if (a.respawnTimer > 0 || b.respawnTimer > 0 || !onRoad(a, A) || !onRoad(b, Bx)) continue;
      if (a.branch && b.branch && a.branch !== b.branch) continue;
      let dsab = (((Bx.s - A.s) % L) + L) % L; if (dsab > L / 2) dsab -= L;
      const dx = b.x - a.x, os = BU.LEN - Math.abs(dsab), ox = BU.WID - Math.abs(dx);
      if (os <= 0 || ox <= 0) continue;
      const mA = A.spec.mass, mB = Bx.spec.mass, M = mA + mB;
      if (ox < os) {                                   // side contact: separate laterally
        const sgn = dx >= 0 ? 1 : -1, push = Math.min(ox, BU.PUSH * dt);
        a.x -= (sgn * push * mB) / M; b.x += (sgn * push * mA) / M;
        let vxa = a.speed * Math.sin(A.psiV), vxb = b.speed * Math.sin(Bx.psiV);
        const vrel = (vxa - vxb) * sgn;                // > 0 while closing
        if (vrel > 0) {
          const J = (1 + BU.E_LAT) * vrel;
          vxa -= (sgn * J * mB) / M; vxb += (sgn * J * mA) / M;
          A.psiV = Math.asin(Math.max(-BU.VX_CAP, Math.min(BU.VX_CAP, vxa / Math.max(a.speed, 1))));
          Bx.psiV = Math.asin(Math.max(-BU.VX_CAP, Math.min(BU.VX_CAP, vxb / Math.max(b.speed, 1))));
          a.vx = a.speed * Math.sin(A.psiV); b.vx = b.speed * Math.sin(Bx.psiV);
        }
      } else {                                         // nose to tail
        const front = dsab >= 0 ? b : a, rear = dsab >= 0 ? a : b, rearAux = dsab >= 0 ? A : Bx;
        const mF = front === a ? mA : mB, mR = rear === a ? mA : mB;
        const dv = rear.speed - front.speed;
        if (dv > 0) { const J = (1 + BU.E_LONG) * dv; rear.speed -= (J * mF) / M; front.speed += (J * mR) / M; }
        rearAux.s -= Math.min(os, BU.POS_FIX * dt); rear.t = wrap01(rearAux.s / L);
      }
      if (A.bumpCooldown[j] === 0) { emit(EV.BUMP, i, 0, '', j); A.bumpCooldown[j] = BU.COOLDOWN; }
    }
  }

  // ---------------------------------------------------------------------------------------------- obstacle rows (05 section 5.6)
  const iv = [0, 0, 0, 0], geo = { square: 0, side: 1 };
  function obstacleRows() {
    if (!tk.rows.length) return;
    // a broken obstacle is cleared to come back once, REARM_LEAD before its time, and only with no car close behind it
    for (let q = down.length - 1; q >= 0; q--) {
      const oid = down[q];
      if (env.time < broken[oid] - IM.REARM_LEAD) continue;
      let near = false;
      for (let id = 0; id < n && !near; id++) {
        if (racers[id].respawnTimer > 0 || racers[id].isGhost) continue;
        const d = (((rowSOf[oid] - aux[id].s) % L) + L) % L;
        near = d < IM.REARM_CLEAR;
      }
      if (near) broken[oid] += IM.REARM_RETRY; else { down[q] = down[down.length - 1]; down.pop(); }
    }
    for (let id = 0; id < n; id++) {
      const c = racers[id], a = aux[id];
      if (c.respawnTimer > 0 || c.finished || c.isGhost) continue;
      if (a.s < a.nextRowS) continue;
      const row = tk.rows[a.nextRowK];
      const nx = rowAfter(tk, a.nextRowK, a.nextRowS); a.nextRowK = nx.k; a.nextRowS = nx.s;
      if (a.falling) continue;
      let hit = null, clearance = Infinity, nearKind = '';
      for (let d = 0; d < row.byLane.length && !hit; d++) {
        const def = row.byLane[d];
        if (broken[def.id] > env.time) continue;             // down: nothing to hit and nothing to miss
        const m = blockedIntervals(def, row.W, env.time, iv);
        for (let k = 0; k < m; k++) {
          const lo = iv[2 * k], hi = iv[2 * k + 1];
          if (c.x + HT.HIT_HALF > lo && c.x - HT.HIT_HALF < hi) { hit = def; impactGeometry(c.x, HT.HIT_HALF, lo, hi, row.W, geo); break; }
          const cl = Math.max(0, Math.max(lo - (c.x + C.CAR_HALF), c.x - C.CAR_HALF - hi));
          if (cl < clearance) { clearance = cl; nearKind = def.kind; }
        }
      }
      if (hit) {
        // the impact (engine/impact.js): the speed kept depends on how squarely the car met the obstacle; a hit that
        // landed also throws the car; with config.breakables a breakable obstacle goes down whenever a car in play drives into it
        const res = applyHeavyHit(race, c, hit.kind, -1, impactKeep(hit.kind, geo.square), geo.square);
        if (res === HEAVY.LANDED) { applyCarImpact(c, a, hit.kind, geo.square, geo.side); emit(EV.IMPACT, id, geo.side * Math.max(geo.square, 0.01), hit.kind, -1); }
        if (config.breakables && res !== HEAVY.OUT && IM.BY_KIND[hit.kind].breaks) { broken[hit.id] = env.time + IM.BREAK_TIME; down.push(hit.id); emit(EV.OBSTACLE_BREAK, id, hit.id, hit.kind, -1); }
      } else if (c.speed >= FL.NEAR_MISS_V_MIN && clearance < FL.NEAR_MISS_DIST) {
        emit(EV.NEAR_MISS, id, clearance, nearKind, -1);
        addFlow(c, a, env, FL.W_NEAR_MISS);
      }
    }
  }

  // ---------------------------------------------------------------------------------------------- laps and finish
  function laps(id, timePrev) {
    const c = racers[id], a = aux[id];
    const kTo = Math.floor(a.s / L);
    for (let k = Math.max(Math.floor(sPrev[id] / L) + 1, c.lap); k <= kTo; k++) {   // each line crossing this step, once
      const f = (k * L - sPrev[id]) / (a.s - sPrev[id]);
      const tCross = timePrev + f * dt;
      if (k >= 1) {
        const lapTime = tCross - a.lastCrossTime;
        c.bestLapTime = c.bestLapTime === null ? lapTime : Math.min(c.bestLapTime, lapTime);
        emit(EV.LAP, id, lapTime, '', -1);
      }
      a.lastCrossTime = tCross;
      c.lap = k + 1;
      if (k >= config.laps && !c.finished) {
        c.finished = true; c.totalTime = tCross; emit(EV.FINISH, id, tCross, '', -1);
        if (id === 0) { race.phase = 'finished'; race.playerFinishTime = race.time; }
      }
    }
    c.lapTime = c.lap >= 1 ? race.time - a.lastCrossTime : 0;
    if (!c.finished) c.totalTime = Math.max(0, race.time);
  }

  function respawnTick(id) {
    const c = racers[id], a = aux[id];
    if (c.respawnTimer <= 0) return;
    c.respawnTimer -= dt;
    if (c.respawnTimer > 1e-9) return;
    c.respawnTimer = 0;
    a.s = a.respawnS; c.x = a.respawnX; c.speed = R.RESPAWN_SPEED; c.invulnTimer = R.RESPAWN_INVULN;
    c.capacitor = Math.max(c.capacitor, R.RESPAWN_MIN_CHARGE);
    c.t = wrap01(a.s / L); c.vx = 0; c.branch = 0; a.lastGroundS = a.s;
    initRows(id);
    if (a.jet) { resetJet(c, a, c.y); initJetPlanes(race, id); }
    emit(EV.RESPAWN, id, 0, '', -1);
  }

  // ---------------------------------------------------------------------------------------------- ranking
  function rankCmp(p, q) {
    const a = racers[p], b = racers[q];
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    if (a.finished && a.totalTime !== b.totalTime) return a.totalTime - b.totalTime;
    if (!a.finished && a.progress !== b.progress) return b.progress - a.progress;
    return p - q;
  }
  function rank() {
    for (let id = 0; id < n; id++) { const a = aux[id]; a.maxProgress = Math.max(a.maxProgress, a.s / L); racers[id].progress = a.maxProgress; }
    for (let i = 1; i < n; i++) { const v = rankOrder[i]; let j = i - 1; while (j >= 0 && rankCmp(rankOrder[j], v) > 0) { rankOrder[j + 1] = rankOrder[j]; j--; } rankOrder[j + 1] = v; }
    for (let k = 0; k < n; k++) racers[rankOrder[k]].rank = k + 1;
  }
  rank();

  function finalize() {
    race.results = rankOrder.map((id) => {
      const c = racers[id];
      return { racerId: id, isPlayer: id === 0, rank: c.rank, finished: c.finished, totalTime: c.finished ? c.totalTime : race.time, bestLapTime: c.bestLapTime };
    });
  }

  // ---------------------------------------------------------------------------------------------- the step
  race.step = function step(playerInput) {
    if (race.results) return;
    const timePrev = race.time;
    race.stepIndex += 1; race.time = T0 + race.stepIndex * dt; env.time = race.time;
    const time = race.time;
    // 1. phase
    if (time < -R.COUNTDOWN) race.phase = 'grid';
    else if (time < 0) {
      if (race.phase === 'grid') { race.phase = 'countdown'; emit(EV.COUNTDOWN_TICK, -1, 3, '', -1); }
      else if (timePrev < -2 && time >= -2) emit(EV.COUNTDOWN_TICK, -1, 2, '', -1);
      else if (timePrev < -1 && time >= -1) emit(EV.COUNTDOWN_TICK, -1, 1, '', -1);
    } else if (!race.started) {
      race.started = true; race.phase = 'racing';
      emit(EV.GO, -1, 0, '', -1);
      for (let id = 0; id < n; id++) {
        const g = aux[id].ai;
        const humanLaunch = id === 0 && !race.playerAutopilot;
        applyLaunch(racers[id], aux[id], env, humanLaunch ? launchGrade(racers[id].launchRev) : (g && g.launch) || 'none');
      }
    }
    if (race.phase === 'grid') { rank(); return; }
    if (race.phase === 'countdown') {
      if (!race.playerAutopilot && playerInput) launchRev(racers[0], playerInput, dt);
      rank(); return;
    }
    // 2. inputs
    for (let id = 0; id < n; id++) {
      const inp = inputs[id];
      if (id === 0 && !race.playerAutopilot && !racers[0].finished) {
        if (playerInput) Object.assign(inp, playerInput); else Object.assign(inp, createInputState());
      } else aiDriveRacer(race, id, inp);
    }
    // 4. every racer in play: pre, solver, post
    for (let id = 0; id < n; id++) {
      const c = racers[id], a = aux[id], inp = inputs[id];
      sPrev[id] = a.s;
      if (c.respawnTimer > 0) continue;
      const solver = solvers[c.vehicleType];
      if (!solver) throw new Error(`race: no solver registered for '${c.vehicleType}'`);
      pre(c, a, inp, env, dt);
      solver.step(c, inp, env, dt);
      post(c, a, inp, env, dt);
      // impact pass: a hard rail impact marks the car too; damage repairs itself after REPAIR_DELAY without a hit
      if (a.out.wallImpact > IM.DAMAGE_WALL_MIN) { c.damage = Math.min(1, c.damage + IM.DAMAGE_WALL_K * (a.out.wallImpact - IM.DAMAGE_WALL_MIN)); a.sinceHit = 0; }
      else if (c.damage > 0) { a.sinceHit += dt; if (a.sinceHit > IM.REPAIR_DELAY) c.damage = Math.max(0, c.damage - IM.REPAIR_RATE * dt); }
      if (a.out.wrecked) wreck(c, a.fallCause || 'gap');
      if (inp.respawn) wreck(c, 'manual');
    }
    // 5. slipstream ; 6. bumps ; 7. obstacle rows ; 8. combat (Combat mode only)
    slipstream(racers, aux, env, dt);
    if (jetRace) { jetBumps(race, dt); jetElementsStep(race, applyHeavyHit); }
    else { bumps(); obstacleRows(); }
    if (config.mode === 'combat') combatStep(race, inputs, dt);
    // 9. laps, finish, respawn timers
    for (let id = 0; id < n; id++) { if (racers[id].respawnTimer === 0) laps(id, timePrev); else { if (!racers[id].finished) racers[id].totalTime = Math.max(0, time); } respawnTick(id); }
    // 10. ranking ; 11. ghost record and playback ; 12. race end
    rank();
    ghostStep(race);
    if (race.playerFinishTime !== null) {
      let all = true; for (let id = 0; id < n; id++) if (!racers[id].finished) { all = false; break; }
      if (all || time >= race.playerFinishTime + R.FINISH_TIMEOUT) finalize();
    }
  };

  race.drainEvents = function drainEvents(callback) {
    for (let i = 0; i < events.length; i++) callback(events[i]);
    events.length = 0;
  };
  race.registerSolver = function registerSolver(solver) { solvers[solver.type] = solver; };

  aiCreate(race);
  return race;
}
