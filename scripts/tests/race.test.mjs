// Race director: clock, grid, laps, ranking, wreck and respawn, bumps, obstacle rows, heavy hits, the on-the-road rule
// and the speed scale (plan 05 sections 5.2 and 5.5 to 5.9; tests of 07 slice 7).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRaceConfig, createVehicleSpec, createInputState, FIXED_DT, wrap01 } from '../../src/contracts.js';
import { buildFrames } from '../../src/engine/spline.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { recipeV1 as getRecipe } from '../lib/synthTracks.mjs';
import { carSolver, prepTrack } from '../../src/engine/carPhysics.js';
import { blockedIntervals, prepRows } from '../../src/engine/obstacles.js';
import { pre } from '../../src/engine/flowEnergy.js';
import { applyHeavyHit } from '../../src/engine/combat.js';
import { createRace, createAux, createEnv } from '../../src/engine/race.js';
import { TUNING } from '../../src/engine/tuning.js';
import { circle, toTrackDef } from '../lib/synthTracks.mjs';

const DT = FIXED_DT;
const cache = new Map();
const catalogTrack = (id) => { if (!cache.has(id)) cache.set(id, buildTrack(getRecipe(id))); return cache.get(id); };
const novice = () => catalogTrack('cyber_grid-novice-01');
/** A copy of a track with other obstacles; frames, queries and everything else are shared. */
const withObstacles = (track, obstacles) => ({ ...track, obstacles });

const makeRace = (track, cfg = {}, opts = {}) => createRace(track, createRaceConfig({ laps: 3, aiCount: 7, raceSeed: 1, ...cfg }), opts);
/** Step through the grid and the countdown; the next step is GO. */
function toGo(race) { while (race.time < -1.5 * DT) race.step(null); }
/**
 * Replace the car solver: every racer moves along the track at its own `speed`, nothing else changes unless `fn`
 * says so. `fn(state, aux)` runs first.
 */
function stub(race, fn) {
  const L = race.track.length;
  race.registerSolver({
    type: 'car',
    step(state, input, env, dt) {
      const a = env.aux[state.id];
      a.out.driftReleased = -1; a.out.landed = 0; a.out.wallImpact = 0; a.out.wrecked = false;
      if (fn) fn(state, a, dt);
      a.s += state.speed * dt; state.t = wrap01(a.s / L);
    },
  });
}
/** Put racer `id` at arc position s (the solver will move it from there). */
function place(race, id, s, init = {}) {
  const a = race.aux[id], c = race.racers[id];
  a.s = s; a.lastGroundS = s; c.t = wrap01(s / race.track.length);
  Object.assign(c, init);
  race.place(id);
}
/** Step and collect the events. */
function run(race, steps, input = null, onStep) {
  const events = [];
  for (let k = 0; k < steps && !race.results; k++) {
    race.step(input);
    race.drainEvents((e) => events.push(e));
    if (onStep) onStep(k);
  }
  return events;
}
const ofType = (events, type, detail) => events.filter((e) => e.type === type && (detail === undefined || e.detail === detail));

// ------------------------------------------------------------------------------------------------ director
test('stub solver at 50 m/s: every lap is L / 50 within 1 ms, totals follow the grid, finished racers rank by time', () => {
  const tr = novice(), L = tr.length;
  const race = makeRace(tr, { laps: 2 });
  stub(race, (c, a) => { c.speed = 50; c.capacitor = a.spec.capacitorMax; });
  const events = run(race, 2 * 140 * 120);
  assert.ok(race.results, 'the race ends');
  const lapEvents = ofType(events, 'lap');
  assert.equal(lapEvents.length, 16);
  for (const e of lapEvents) assert.ok(Math.abs(e.value - L / 50) < 1e-3, `lap ${e.value} vs ${L / 50}`);
  // the GO step already runs the solvers (05 section 5.9), so the cars roll from the start of that step, at -dt
  for (const c of race.racers) {
    const s0 = -(TUNING.race.GRID_S0 + TUNING.race.GRID_ROW * (race.track.grid[race.slotOf[c.id]].index >> 1));
    assert.ok(Math.abs(c.totalTime - ((2 * L - s0) / 50 - DT)) < 1e-6, `racer ${c.id} total ${c.totalTime}`);
  }
  assert.deepEqual(race.results.map((r) => r.rank), [1, 2, 3, 4, 5, 6, 7, 8]);
  for (let k = 1; k < 8; k++) assert.ok(race.results[k].totalTime >= race.results[k - 1].totalTime);
  // the player shares the last grid row with one rival: an exact tie in time, broken by the lower id
  assert.deepEqual([race.results[6].racerId, race.slotOf[race.results[7].racerId]], [0, 6]);
});

test('grid: the player in slot 7; the same raceSeed gives the same rival order, another seed another', () => {
  const tr = novice();
  const a = makeRace(tr, { raceSeed: 1 }), b = makeRace(tr, { raceSeed: 1 }), c = makeRace(tr, { raceSeed: 2 });
  assert.equal(a.slotOf[0], 7);
  assert.equal(a.aux[0].s, -(14 + 9 * 3));
  assert.equal(a.racers[0].x, tr.grid[7].x);
  assert.deepEqual([...a.slotOf], [...b.slotOf]);
  assert.notDeepEqual([...a.slotOf], [...c.slotOf]);
  assert.deepEqual([...a.slotOf].sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(a.phase, 'grid'); assert.equal(a.time, -4);
});

test('countdown: ticks at -3, -2 and -1, GO at 0, nothing moves before it', () => {
  const race = makeRace(novice());
  const s0 = race.aux.map((a) => a.s);
  const events = [];
  while (!race.started) { race.step(null); race.drainEvents((e) => events.push(e)); }
  const ticks = ofType(events, 'countdown_tick');
  assert.deepEqual(ticks.map((e) => e.value), [3, 2, 1]);
  for (const [e, t] of ticks.map((e, k) => [e, -3 + k])) assert.ok(Math.abs(e.time - t) < DT, `tick ${e.value} at ${e.time}`);
  const go = ofType(events, 'go');
  assert.equal(go.length, 1); assert.ok(Math.abs(go[0].time) < 1e-9);
  assert.equal(race.phase, 'racing');
  // the GO step itself ran the solver: before it nobody had moved
  assert.equal(ofType(events.filter((e) => e.time < 0), 'boost').length, 0);
  for (let id = 0; id < 8; id++) assert.ok(race.aux[id].s >= s0[id]);
});

test('ranking: finished racers first by totalTime, then by progress, ties by id', () => {
  const race = makeRace(novice(), { aiCount: 3 });
  stub(race, (c) => { c.speed = c.id === 3 ? 20 : 50; });
  toGo(race); run(race, 240);
  assert.equal(race.racers[3].rank, 4, 'the slow car is last');
  race.racers[3].finished = true; race.racers[3].totalTime = 2;
  race.racers[2].finished = true; race.racers[2].totalTime = 1;
  run(race, 1);
  assert.equal(race.racers[2].rank, 1); assert.equal(race.racers[3].rank, 2);
  const rest = [0, 1].sort((p, q) => race.racers[q].progress - race.racers[p].progress || p - q);
  assert.deepEqual(rest.map((id) => race.racers[id].rank), [3, 4]);
});

test('a fall into the gap respawns 30 m past its end after 0.7 s, at 35 m/s, invulnerable for 1.5 s, with at least 25 charge', () => {
  const tr = novice(), L = tr.length, gap = tr.gaps[0];
  const race = makeRace(tr, { aiCount: 0 });
  toGo(race);
  place(race, 0, gap.tStart * L - 3, { speed: 12, x: 0, capacitor: 3 });
  let progress = race.racers[0].progress, respawned = null, wreck = null;
  const events = [];
  for (let k = 0; k < 6 * 120 && !respawned; k++) {
    race.step(null);
    race.drainEvents((e) => {
      events.push(e);
      if (e.type === 'wreck') wreck = e;
      if (e.type === 'respawn') respawned = { e, s: race.aux[0].s, speed: race.racers[0].speed, invuln: race.racers[0].invulnTimer, cap: race.racers[0].capacitor, x: race.racers[0].x };
    });
    assert.ok(race.racers[0].progress >= progress, 'progress never decreases');
    progress = race.racers[0].progress;
  }
  assert.ok(wreck, 'the car fell'); assert.equal(wreck.detail, 'gap');
  assert.ok(respawned, 'and came back');
  assert.ok(Math.abs(respawned.e.time - (wreck.time - DT) - 0.7) < 1e-9, `respawn ${respawned.e.time - wreck.time + DT} s after the step of the fall`);
  assert.ok(Math.abs(respawned.s - (gap.tEnd * L + 30)) < 1e-9, `respawn at ${respawned.s}, gap ends at ${gap.tEnd * L}`);
  assert.equal(respawned.speed, 35); assert.equal(respawned.invuln, 1.5); assert.ok(respawned.cap >= 25); assert.equal(respawned.x, 0);
  run(race, 120, null, () => { assert.ok(race.racers[0].progress >= progress); progress = race.racers[0].progress; });
});

test('a manual respawn costs 0.7 s and puts the car back where it was', () => {
  const race = makeRace(novice(), { aiCount: 0 });
  stub(race);
  toGo(race);
  place(race, 0, 300, { speed: 40, x: 5 });
  const events = run(race, 1, Object.assign(createInputState(), { respawn: true }));
  assert.equal(ofType(events, 'wreck', 'manual').length, 1);
  const more = run(race, 83);                      // the step of the wreck counts down too: 84 steps in all
  assert.equal(ofType(more, 'respawn').length, 1);
  assert.ok(Math.abs(race.aux[0].s - (300 + 40 * DT)) < 1e-6, `at ${race.aux[0].s}`);
});

// ------------------------------------------------------------------------------------------------ bumps
function sideBySide(cfg = {}) {
  const race = makeRace(novice(), { aiCount: 1, ...cfg });
  stub(race);
  toGo(race);
  const vx = 3, psi = Math.asin(vx / 50);
  place(race, 0, 250, { speed: 50, x: -0.95 }); race.aux[0].psiV = psi;
  place(race, 1, 250, { speed: 50, x: 0.95 }); race.aux[1].psiV = -psi;
  return race;
}

test('bumps: side by side the cars part and leave each other, slower than they met', () => {
  const race = sideBySide();
  const events = run(race, 1);
  const [a, b] = race.racers;
  const va = a.vx + race.aux[0].kickX, vb = b.vx + race.aux[1].kickX;                                  // sideways: the path and the knock
  assert.ok(Math.abs(va + vb) < 1e-9 && vb - va > 0 && vb - va <= TUNING.contact.E_LAT * 6 + 1e-9, `vx ${va} ${vb}`);
  assert.ok(b.x - a.x >= TUNING.bump.WID - 1e-6, 'out of each other');
  assert.equal(ofType(events, 'bump').length, 1);
  assert.equal(a.flowMultiplier, 1); assert.equal(ofType(events, 'flow_reset').length, 0);
});

test('bumps: with masses 2400 and 1200 the lighter car receives twice the change', () => {
  const race = sideBySide({ playerSpec: createVehicleSpec({ mass: 2400 }) });
  run(race, 1);
  const [a, b] = race.racers;
  const dA = Math.abs(a.vx + race.aux[0].kickX - 3), dB = Math.abs(b.vx + race.aux[1].kickX - -3);
  assert.ok(dA > 1 && Math.abs(dB - 2 * dA) < 0.02, `changes ${dA} ${dB}`);
});

test('bumps: nose to tail the rear car loses speed and the front car gains it', () => {
  const race = makeRace(novice(), { aiCount: 1 });
  stub(race);
  toGo(race);
  place(race, 0, 250, { speed: 60, x: 0 }); place(race, 1, 253, { speed: 50, x: 0 });
  const events = run(race, 1);
  const [rear, front] = race.racers;
  assert.ok(rear.speed < 60 && front.speed > 50, `${rear.speed} ${front.speed}`);
  assert.ok(Math.abs(rear.speed + front.speed - 110) < 1e-9, 'equal masses: momentum kept');
  assert.ok(Math.abs(front.speed - rear.speed - TUNING.contact.E_LONG * 10) < 1e-9, 'a tenth of the closing speed comes back');
  assert.equal(ofType(events, 'bump').length, 1);
});

test('bumps: one event a contact, however long it lasts; race.rub tells that it goes on', () => {
  const race = makeRace(novice(), { aiCount: 1 });
  stub(race, (c, a, dt) => { a.psiV = c.id === 0 ? 0.02 : -0.02; a.kickX = 0; c.yawSlip = 0; c.x += c.speed * Math.sin(a.psiV) * dt; });        // they keep leaning on each other
  toGo(race);
  place(race, 0, 250, { speed: 50, x: -0.9 }); place(race, 1, 250, { speed: 50, x: 0.9 });
  let rubbing = 0;
  const bumps = ofType(run(race, 144, null, () => { if (race.rub[0].time === race.time && race.rub[1].time === race.time) rubbing++; }), 'bump');
  assert.equal(bumps.length, 1);
  assert.ok(rubbing > 100, `${rubbing} of 144 steps`);
});

// ------------------------------------------------------------------------------------------------ obstacle rows
const PYLON_S = 1545.9;           // novice-01: pylon in lane -1 (x -10, 4.2 m wide) on a 30 m road

function throughPylon(x, speed = 60) {
  const race = makeRace(novice(), { aiCount: 0 });
  stub(race);
  toGo(race);
  place(race, 0, PYLON_S - 30, { speed, x });
  race.aux[0].nextRowK = 1; race.aux[0].nextRowS = race.tk.rows[1].s;
  let at = null;
  const events = run(race, 240, null, () => {
    // the first step after it met the pylon, or passed the row
    if (at === null && (race.aux[0].s >= PYLON_S || race.racers[0].stunTimer > 0)) { const c = race.racers[0]; at = { cap: c.capacitor, speed: c.speed, stun: c.stunTimer, flow: c.flowProgress, s: race.aux[0].s }; }
  });
  return { race, events, at };
}

test('obstacles: a car driven squarely into a pylon is hit once, loses 20 charge, is stunned for 0.35 s and stands at its face', () => {
  const row = novice().obstacles.find((o) => o.id === 1), iv = [0, 0, 0, 0];
  blockedIntervals(row, 30, 0, iv);
  assert.deepEqual(iv.slice(0, 2).map((v) => Math.round(v * 10) / 10), [-12.1, -7.9]);
  const { events, at } = throughPylon(-10, 80), face = PYLON_S - TUNING.solid.FOOT.pylon.len * 4.2 - TUNING.bump.LEN / 2;
  const hits = ofType(events, 'hit');
  assert.equal(hits.length, 1); assert.equal(hits[0].detail, 'pylon'); assert.equal(hits[0].value, 20);
  assert.equal(at.cap, 80); assert.equal(at.speed, 0); assert.equal(at.stun, 0.35);
  assert.ok(Math.abs(at.s - face) < 0.05, `${at.s} ${face}`);
  assert.deepEqual(ofType(events, 'wreck').map((e) => e.detail), ['crash']);                          // the drone clears it (solids.test.mjs)
});

test('obstacles: 1 m beside a pylon at 60 m/s is a near miss with Flow progress', () => {
  const { events, at, race } = throughPylon(-7.9 + 0.9 + 1.0);
  assert.equal(ofType(events, 'hit').length, 0);
  const nm = ofType(events, 'near_miss');
  assert.equal(nm.length, 1); assert.equal(nm[0].detail, 'pylon'); assert.ok(Math.abs(nm[0].value - 1) < 1e-9);
  assert.ok(Math.abs(at.flow - 0.8 * race.aux[0].spec.flowComboGain) < 1e-9, `flow ${at.flow}`);
  // below 30 m/s it is not a near miss
  assert.equal(ofType(throughPylon(-6, 25).events, 'near_miss').length, 0);
});

test('obstacles: an open crusher gives neither a hit nor a near miss; a closed one hits', () => {
  const crusher = (phaseOffset) => withObstacles(novice(), novice().obstacles.map((o) => ({ ...o, kind: 'crusher', lane: 0, widthRatio: 0.3, frequency: 0, phaseOffset })));
  for (const [phase, hits] of [[0.99, 0], [0, 1]]) {
    const race = makeRace(crusher(phase), { aiCount: 0 });
    stub(race);
    toGo(race);
    // the row at 1545.9 m lies on a 17 degree bank, where the race rules allow no crusher: use the next row, on a straight
    place(race, 0, race.tk.rows[1].s - 30, { speed: 60, x: 0 });
    race.aux[0].nextRowK = 1; race.aux[0].nextRowS = race.tk.rows[1].s;
    const events = run(race, 120);
    assert.equal(ofType(events, 'hit', 'crusher').length, hits, `phase ${phase}`);
    assert.equal(ofType(events, 'near_miss').length, 0, `phase ${phase}`);
  }
});

test('row tracking: 3 laps down the middle with a laser across every row is 15 hits, one per row per lap', () => {
  const tr = withObstacles(novice(), novice().obstacles.map((o) => ({ ...o, kind: 'laser_sweep', lane: 0, widthRatio: 0.14, frequency: 0, phaseOffset: 0 })));
  const race = makeRace(tr, { aiCount: 0, laps: 3 });
  stub(race, (c, a) => { c.speed = 80; c.x = 0; c.capacitor = a.spec.capacitorMax; });
  const keys = new Set();
  let hits = 0;
  while (!race.results && race.time < 400) {
    race.step(null);
    race.drainEvents((e) => {
      if (e.type !== 'hit') return;
      hits++;
      const s = race.aux[0].s, lap = Math.floor(s / tr.length), row = race.tk.rows.findIndex((r) => Math.abs(lap * tr.length + r.s - s) < 3);
      assert.ok(row >= 0, `hit at ${s} is not at a row`);
      keys.add(`${lap}:${row}`);
    });
  }
  assert.ok(race.results);
  assert.equal(race.tk.rows.length, 5);
  assert.equal(hits, 15); assert.equal(keys.size, 15);
});

// ------------------------------------------------------------------------------------------------ heavy hits
function hitRig() {
  const race = makeRace(novice(), { aiCount: 0 });
  stub(race);
  toGo(race);
  place(race, 0, 300, { speed: 0, x: 0 });
  const events = [];
  const drain = () => { race.drainEvents((e) => events.push(e)); return events; };
  return { race, c: race.racers[0], events, drain };
}

test('heavy hits: the hit that empties the Capacitor enters Limp Mode without a wreck; a hit in Limp Mode wrecks', () => {
  const { race, c, drain } = hitRig();
  c.capacitor = 20;
  applyHeavyHit(race, c, 'pylon');
  assert.equal(c.isLimpMode, true); assert.equal(c.respawnTimer, 0); assert.equal(c.capacitor, 0);
  assert.equal(ofType(drain(), 'limp_enter').length, 1); assert.equal(ofType(drain(), 'wreck').length, 0);
  // a second hit within 0.9 s is ignored
  applyHeavyHit(race, c, 'pylon');
  run(race, 60); applyHeavyHit(race, c, 'pylon');
  assert.equal(ofType(drain(), 'hit').length, 1); assert.equal(ofType(drain(), 'wreck').length, 0);
  run(race, 49);
  assert.equal(c.invulnTimer, 0); assert.equal(c.isLimpMode, true);
  applyHeavyHit(race, c, 'pylon');
  const w = ofType(drain(), 'wreck');
  assert.equal(w.length, 1); assert.equal(w[0].detail, 'limp_hit'); assert.equal(w[0].otherId, -1);
});

test('heavy hits: an active Aegis blocks a hit, in Limp Mode too, and loses 1.5 s', () => {
  const { race, c, drain } = hitRig();
  c.capacitor = 20; c.aegisTimer = 5;
  applyHeavyHit(race, c, 'pylon', 3);
  assert.equal(c.capacitor, 20); assert.equal(c.aegisTimer, 3.5); assert.equal(c.invulnTimer, 0.3);
  const sb = ofType(drain(), 'shield_block');
  assert.equal(sb.length, 1); assert.equal(sb[0].detail, 'pylon'); assert.equal(sb[0].otherId, 3);
  c.isLimpMode = true; c.limpTimer = 2; c.invulnTimer = 0;
  applyHeavyHit(race, c, 'pylon');
  assert.equal(c.respawnTimer, 0); assert.equal(c.aegisTimer, 2);
  assert.equal(ofType(drain(), 'wreck').length, 0); assert.equal(ofType(drain(), 'shield_block').length, 2);
});

// ------------------------------------------------------------------------------------------------ on the road
const BOOST_PAD_S = 616.65;       // novice-01: boost pad at x 0

test('on the road: a crest hop takes pads, gives and receives slipstream; a ramp jump does neither; cars touch at the same height', () => {
  const air = (hopIds) => (c, a) => { c.isAirborne = hopIds !== null; a.hop = hopIds !== null && hopIds.includes(c.id); };
  // pads
  for (const [mode, want] of [[[0], 1], [[], 0]]) {
    const race = makeRace(novice(), { aiCount: 0 });
    stub(race, air(mode)); toGo(race);
    place(race, 0, BOOST_PAD_S - 10, { speed: 50, x: 0 });
    assert.equal(ofType(run(race, 60), 'pad', 'boost').length, want, `pad, hop ${mode}`);
  }
  // slipstream: follower 0 is 20 m behind leader 1
  for (const [mode, drafts] of [[[0, 1], true], [[0], false], [[1], false]]) {
    const race = makeRace(novice(), { aiCount: 1 });
    stub(race, air(mode)); toGo(race);
    place(race, 0, 280, { speed: 50, x: 0 }); place(race, 1, 300, { speed: 50, x: 0 });
    run(race, 60);
    assert.equal(race.racers[0].slipstream > 0, drafts, `slipstream, hop ${mode}`);
  }
  // bumps: whoever is at the same height touches, a car in a jump passes over one on the road
  for (const [mode, y, want] of [[[0, 1], 0, 1], [[0], 3, 0]]) {
    const race = makeRace(novice(), { aiCount: 1 });
    stub(race, air(mode)); toGo(race);
    place(race, 0, 250, { speed: 50, x: -0.5 }); place(race, 1, 250, { speed: 50, x: 0.5 });
    race.aux[0].psiV = 0.05; race.racers[0].y = y;
    assert.equal(ofType(run(race, 1), 'bump').length, want, `bump, hop ${mode}`);
  }
});

test('on the road: Flow gains 0.4 when a hop of at least 0.4 s lands, nothing for a shorter one', () => {
  for (const [hopTime, gain] of [[0.5, 0.4], [0.3, 0]]) {
    const race = makeRace(novice(), { aiCount: 0 });
    let land = false;
    stub(race, (c, a) => { if (land) { a.out.landed = 4; a.hopTime = hopTime; land = false; } });
    toGo(race);
    place(race, 0, 300, { speed: 50, x: 0 });
    run(race, 1);
    const before = race.racers[0].flowProgress;
    land = true; run(race, 1);
    assert.ok(Math.abs(race.racers[0].flowProgress - before - gain * race.aux[0].spec.flowComboGain) < 1e-9, `hop ${hopTime}`);
  }
});

// ------------------------------------------------------------------------------------------------ speed scale
test('speed scale 1.25: design speed 125, a flat straight passes 112.5 m/s and never exceeds 125.6 m/s', () => {
  const race = makeRace(novice(), { speedScale: 1.25 });
  assert.equal(race.designSpeed, 125);
  const tr = toTrackDef(buildFrames(circle(20000, 256), 0), { baseWidth: 400 });
  const config = createRaceConfig({ speedScale: 1.25 });
  const aux = createAux(createVehicleSpec()), tk = prepTrack(tr);
  const state = { ...race.racers[0], id: 0, x: 0, t: 0, speed: 0, capacitor: 100 };
  aux.s = 0;
  const env = createEnv(tr, tk, config, () => {}, [aux]);
  const input = Object.assign(createInputState(), { throttle: 1 });
  let vMax = 0;
  for (let i = 0; i < 30 * 120; i++) { env.time = (i + 1) * DT; pre(state, aux, input, env, DT); carSolver.step(state, input, env, DT); vMax = Math.max(vMax, state.speed); }
  assert.ok(vMax > 112.5 && vMax <= 125.6, `top speed ${vMax}`);
});

test('speed scale: race.obstacles is a strict subset at 1.25 on arctic_overdrive-hyper-01 and every row the race rules pass at 1', () => {
  const tr = catalogTrack('arctic_overdrive-hyper-01');
  const fast = makeRace(tr, { speedScale: 1.25 }), std = makeRace(tr, { speedScale: 1 });
  const all = new Set(tr.obstacles);
  assert.ok(fast.obstacles.every((o) => all.has(o)));
  assert.ok(fast.obstacles.length < tr.obstacles.length, `${fast.obstacles.length} of ${tr.obstacles.length}`);
  assert.deepEqual(std.obstacles, prepRows(tr).flatMap((r) => r.defs));
  assert.equal(std.obstacles.length, tr.obstacles.length - 2);      // two rows fall to the race rules (rowRule)
  for (const v of [0.69, 1.51, NaN]) assert.throws(() => makeRace(tr, { speedScale: v }), /speedScale/);
  for (const v of [0.7, 1.5]) assert.doesNotThrow(() => makeRace(tr, { speedScale: v }));
});

test('createRace rejects an invalid player spec and an unknown solver type at step time', () => {
  assert.throws(() => makeRace(novice(), { playerSpec: createVehicleSpec({ mass: 10 }) }), /player spec/);
  const race = makeRace(novice(), { aiCount: 0 });
  race.racers[0].vehicleType = 'hovercraft';
  toGo(race);
  assert.throws(() => race.step(null), /no solver registered for 'hovercraft'/);
});

// ------------------------------------------------------------------------------------------------ contract set 4
test('rivalSpecs: racer k + 1 drives the given spec, a missing entry is the default car, an invalid one is rejected by id', () => {
  const big = createVehicleSpec({ capacitorMax: 135, topSpeed: 97 }), fast = createVehicleSpec({ topSpeed: 104 });
  const race = makeRace(novice(), { aiCount: 3, rivalSpecs: [big, undefined, fast] });
  assert.deepEqual(race.racers.map((r) => r.capacitor), [100, 135, 100, 100]);
  assert.equal(race.designSpeed, 104);
  assert.equal(makeRace(novice(), { aiCount: 3 }).designSpeed, 100);
  assert.throws(() => makeRace(novice(), { aiCount: 3, rivalSpecs: [big, createVehicleSpec({ mass: 10 })] }), /invalid spec of racer 2: mass/);
});

test('designTopSpeed: one design speed whoever is on the grid, never below the fastest car', () => {
  const tr = catalogTrack('arctic_overdrive-hyper-01');
  const a = makeRace(tr, { aiCount: 0, designTopSpeed: 104.0375 });
  const b = makeRace(tr, { aiCount: 2, designTopSpeed: 104.0375, rivalSpecs: [createVehicleSpec({ topSpeed: 103 })] });
  assert.equal(a.designSpeed, 104.0375); assert.equal(b.designSpeed, 104.0375);
  assert.deepEqual(a.obstacles, b.obstacles);
  assert.equal(makeRace(tr, { aiCount: 1, designTopSpeed: 101, rivalSpecs: [createVehicleSpec({ topSpeed: 104 })] }).designSpeed, 104);
  assert.equal(makeRace(tr, { aiCount: 0, designTopSpeed: 104.0375, speedScale: 1.25 }).designSpeed, 1.25 * 104.0375);
  assert.equal(makeRace(tr, { aiCount: 0 }).designSpeed, 100, 'without it the Stage 1 rule holds');
});
