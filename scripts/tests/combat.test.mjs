// Combat: the projectile pool, grants, fire and absorb, hits, the Aegis, obstacles that stop shots and the AI's use of
// weapons (plan 05 sections 5.7, 5.8 and 5.10; 06 section 6.6 rule 4; tests of 07 slice 9).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRaceConfig, createInputState, FIXED_DT, WEAPONS, wrap01 } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { recipeV1 as getRecipe } from '../lib/synthTracks.mjs';
import { fire, grant, threatDistance } from '../../src/engine/combat.js';
import { createRace } from '../../src/engine/race.js';
import { TUNING } from '../../src/engine/tuning.js';
import { toastFor } from '../../src/ui/hud.js';

const DT = FIXED_DT, CB = TUNING.combat;
let novice01 = null;
const novice = () => (novice01 ??= buildTrack(getRecipe('cyber_grid-novice-01')));
const withObstacles = (track, obstacles) => ({ ...track, obstacles });

// novice-01: row 1 is a pylon in lane -1 (x -10, blocking -12.1 to -7.9) on a 30 m road; 1000 to 1400 m is open road
// with no row, pad or gap; a weapon pad covers 170 to 188 m.
const PYLON_S = 1545.9, FLAT_ROW_S = 2039.471, PYLON_X = -10, OPEN_S = 1000, WEAPON_PAD_S = 170;

const makeRace = (cfg = {}, track = novice()) => createRace(track, createRaceConfig({ laps: 3, aiCount: 1, raceSeed: 1, mode: 'combat', ...cfg }));
function toGo(race) { while (race.time < -1.5 * DT) race.step(null); race.drainEvents(() => {}); }
/** Every racer moves along the track at its own speed; `fn(state, aux)` runs first in each step. */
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
/** Put racer `id` at arc position s, with its row tracking from there. */
function place(race, id, s, init = {}) {
  const a = race.aux[id], c = race.racers[id], rows = race.tk.rows, L = race.track.length;
  a.s = s; a.lastGroundS = s; c.t = wrap01(s / L);
  const k = rows.findIndex((r) => r.s > s);
  a.nextRowK = k >= 0 ? k : 0; a.nextRowS = k >= 0 ? rows[k].s : L + rows[0].s;
  Object.assign(c, init);
}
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
const press = (fields) => Object.assign(createInputState(), fields);
const FIRE = press({ fire: true });
const active = (race) => race.projectiles.filter((p) => p.active);

/**
 * Racer 0 (speed 0) holds `weapon` at (s0, x0); racer 1, an AI (speed 0), waits at (s1, x1). Racer 0 fires on the first
 * step. `drop(e)` is what racer 1's Capacitor lost on the step of event e: its AI spends charge on boosts and every car
 * regains a little each step, so whole-run differences say nothing.
 */
function duel({ weapon = 'PLASMA_BOLT', s0 = OPEN_S, x0 = 0, s1 = OPEN_S + 60, x1 = 0, speeds = [0, 0], track, steps = 240, afterFire } = {}) {
  const race = makeRace({}, track);
  stub(race, (c) => { c.speed = speeds[c.id]; });
  toGo(race);
  place(race, 0, s0, { x: x0, heldWeapon: weapon, capacitor: 100 });
  place(race, 1, s1, { x: x1, capacitor: 100 });
  const caps = [{ time: race.time, cap: 100 }], log = () => caps.push({ time: race.time, cap: race.racers[1].capacitor });
  const events = run(race, 1, FIRE, log);
  if (afterFire) afterFire(race);
  events.push(...run(race, steps - 1, null, log));
  const drop = (e) => { const k = caps.findIndex((c) => Math.abs(c.time - e.time) < 1e-9); return caps[k - 1].cap - caps[k].cap; };
  const maxDrop = () => Math.max(...caps.slice(1).map((c, k) => caps[k].cap - c.cap));
  return { race, events, target: race.racers[1], drop, maxDrop };
}

// ------------------------------------------------------------------------------------------------ the plasma bolt
test('a bolt fired at a car 60 m ahead on the same line hits it and drains 30', () => {
  const { events, drop } = duel();
  const fire = ofType(events, 'weapon_fire', 'PLASMA_BOLT');
  assert.equal(fire.length, 1);
  const hits = ofType(events, 'hit', 'PLASMA_BOLT');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].racerId, 1); assert.equal(hits[0].otherId, 0); assert.equal(hits[0].value, 30);
  assert.ok(Math.abs(drop(hits[0]) - 30) < 0.5, `drained ${drop(hits[0])}`);
  // spawned 3 m ahead at 70 m/s over the shooter, it reaches 2.1 m behind the target's centre
  const flight = hits[0].time - fire[0].time;
  assert.ok(Math.abs(flight - (60 - 3 - 2.1) / 70) < 2 * DT, `flight ${flight} s`);
});

test('obstacles stop shots: a pylon row between the cars stops the bolt there; 3 m beside the pylon it passes', () => {
  const blocked = duel({ s0: PYLON_S - 30, x0: PYLON_X, s1: PYLON_S + 30, x1: PYLON_X });
  const pb = ofType(blocked.events, 'projectile_block');
  assert.equal(pb.length, 1);
  assert.deepEqual([pb[0].racerId, pb[0].value, pb[0].detail], [0, 1, 'PLASMA_BOLT']);
  assert.equal(ofType(blocked.events, 'hit').length, 0);
  assert.ok(blocked.maxDrop() < 1, 'the target is untouched');
  assert.equal(active(blocked.race).length, 0, 'the bolt is gone');
  assert.equal(toastFor(pb[0]), 'SHOT BLOCKED', 'the HUD tells the shooter');
  assert.equal(toastFor({ ...pb[0], racerId: 3 }), null, 'and only the shooter');
  // the shot stops at the row: no further than one step past it
  const fire = ofType(blocked.events, 'weapon_fire')[0];
  const flight = pb[0].time - fire.time, travelled = 3 + 70 * (flight + DT);
  assert.ok(travelled >= 30 && travelled < 30 + 70 * DT + 1e-9, `stopped after ${travelled} m`);

  const beside = duel({ s0: PYLON_S - 30, x0: PYLON_X + 3, s1: PYLON_S + 30, x1: PYLON_X + 3 });
  assert.equal(ofType(beside.events, 'projectile_block').length, 0);
  assert.equal(ofType(beside.events, 'hit', 'PLASMA_BOLT').length, 1);
});

test('obstacles stop shots: an open crusher lets the bolt through, a closed one stops it', () => {
  const crusher = (phaseOffset) => withObstacles(novice(), novice().obstacles.map((o) => ({ ...o, kind: 'crusher', lane: 0, widthRatio: 0.3, frequency: 0, phaseOffset })));
  for (const [phase, blocks, hits] of [[0.99, 0, 1], [0, 1, 0]]) {
    // the row at PYLON_S lies on a 17 degree bank, where the race rules allow no crusher: use the row on the straight
    const { events } = duel({ s0: FLAT_ROW_S - 30, s1: FLAT_ROW_S + 30, track: crusher(phase) });
    assert.equal(ofType(events, 'projectile_block', 'PLASMA_BOLT').length, blocks, `phase ${phase}`);
    assert.equal(ofType(events, 'hit', 'PLASMA_BOLT').length, hits, `phase ${phase}`);
  }
});

test('a bolt passes a car 2 m to the side', () => {
  const { events, race, maxDrop } = duel({ x1: 2, steps: 260 });
  assert.equal(ofType(events, 'hit').length, 0);
  assert.ok(maxDrop() < 1);
  assert.equal(active(race).length, 0, 'it ran out after 2 s');
});

// ------------------------------------------------------------------------------------------------ the seeker missile
test('a seeker closes sideways at 14 m/s and cannot catch a target that pulls away faster than 45 m/s', () => {
  const race = makeRace();
  stub(race, (c) => { c.speed = c.id === 1 ? 40 : 0; });
  toGo(race);
  place(race, 0, OPEN_S, { x: -10, heldWeapon: 'SEEKER_MISSILE' });
  place(race, 1, OPEN_S + 20, { x: 10 });
  run(race, 1, FIRE);
  const p = active(race)[0];
  assert.equal(p.kind, 'SEEKER_MISSILE'); assert.equal(p.targetId, 1);
  assert.ok(Math.abs(threatDistance(race, 1) - (20 + 40 * DT - 3 - 45 * DT)) < 1e-9, 'the target sees it coming');
  let x = p.x, closing = 0;
  const events = run(race, 5 * 120, null, () => {
    if (!p.active) return;
    const dx = p.x - x; x = p.x;
    assert.ok(dx <= 14 * DT + 1e-9, `sideways ${dx / DT} m/s`);
    if (Math.abs(race.racers[1].x - p.x) > 1) { assert.ok(Math.abs(dx - 14 * DT) < 1e-9); closing++; }
  });
  assert.ok(closing > 80, 'it homed in over more than 80 steps');
  const hits = ofType(events, 'hit', 'SEEKER_MISSILE');
  assert.equal(hits.length, 1); assert.equal(hits[0].value, 40);

  // a target at 46 m/s pulls away from a missile fired from standstill: it runs out after 5 s
  const away = makeRace();
  stub(away, (c) => { c.speed = c.id === 1 ? 46 : 0; });
  toGo(away);
  place(away, 0, OPEN_S, { x: 0, heldWeapon: 'SEEKER_MISSILE' });
  place(away, 1, OPEN_S + 20, { x: 0 });
  const missed = run(away, 1, FIRE).concat(run(away, 5 * 120 + 2));
  assert.equal(ofType(missed, 'weapon_fire').length, 1);
  assert.equal(ofType(missed, 'hit').length, 0);
  assert.equal(active(away).length, 0);
});

test('a seeker with nobody within 320 m ahead flies straight', () => {
  const { race, events } = duel({ weapon: 'SEEKER_MISSILE', s1: OPEN_S + 330, x1: 8, steps: 2 });
  assert.equal(ofType(events, 'weapon_fire').length, 1);
  const p = active(race)[0];
  assert.equal(p.targetId, -1); assert.equal(p.x, 0);
});

// ------------------------------------------------------------------------------------------------ the shock mine
const MINE_S = OPEN_S - CB.MINE.DROP;
/** Racer 0 drops a mine at OPEN_S - 6 and is moved 50 m on; racer 1 is then put at (MINE_S + along, across). */
const mineAt = (along, across, steps = 120) => duel({
  weapon: 'SHOCK_MINE', s1: OPEN_S + 200, steps,
  afterFire: (race) => { place(race, 0, OPEN_S + 50); place(race, 1, MINE_S + along, { x: across }); },
});

test('a mine arms after 0.4 s, then hits anyone within 2.5 m along and 2.0 m across and sets a 1.5 s EMP', () => {
  const { events, race, drop } = mineAt(0, 0);
  const fire = ofType(events, 'weapon_fire', 'SHOCK_MINE'), hits = ofType(events, 'hit', 'SHOCK_MINE');
  assert.equal(fire.length, 1); assert.equal(hits.length, 1);
  const armed = hits[0].time - fire[0].time;
  // the step of the drop counts down too: armed 0.4 s after the start of that step, within one step
  assert.ok(armed > 0.4 - 2 * DT - 1e-9 && armed <= 0.4 + 1e-9, `armed after ${armed} s`);
  assert.equal(hits[0].value, 35); assert.equal(hits[0].otherId, 0);
  assert.equal(active(race).length, 0, 'spent');
  assert.ok(Math.abs(drop(hits[0]) - 35) < 0.5, `drained ${drop(hits[0])}`);
  // EMP: read on the step of the hit
  const again = mineAt(0, 0, 1);
  let emp = null;
  run(again.race, 60, null, () => { if (emp === null && again.race.racers[1].stunTimer > 0) emp = again.race.racers[1].empTimer; });
  assert.equal(emp, 1.5);
  for (const [along, across, hit] of [[2.4, 0, 1], [-2.4, 0, 1], [2.6, 0, 0], [0, 1.9, 1], [0, -1.9, 1], [0, 2.1, 0]]) {
    assert.equal(ofType(mineAt(along, across).events, 'hit').length, hit, `${along} m along, ${across} m across`);
  }
});

test('a mine ignores its owner for 2.0 s, then hits it', () => {
  const race = makeRace({ aiCount: 0 });
  stub(race, (c) => { c.speed = 0; });
  toGo(race);
  place(race, 0, OPEN_S, { x: 0, heldWeapon: 'SHOCK_MINE' });
  const events = run(race, 1, FIRE);
  place(race, 0, MINE_S);                                                    // back onto the mine
  events.push(...run(race, 3 * 120));
  const fire = ofType(events, 'weapon_fire')[0], hits = ofType(events, 'hit', 'SHOCK_MINE');
  assert.equal(hits.length, 1); assert.equal(hits[0].racerId, 0); assert.equal(hits[0].otherId, 0);
  const t = hits[0].time - fire.time;
  assert.ok(t > 2 - 2 * DT - 1e-9 && t <= 2 + DT + 1e-9, `owner hit after ${t} s`);
});

test('a mine lying on an obstacle row is not removed by it', () => {
  const { race, events } = duel({ weapon: 'SHOCK_MINE', s0: PYLON_S + CB.MINE.DROP, x0: PYLON_X, s1: OPEN_S, steps: 300 });
  assert.equal(ofType(events, 'projectile_block').length, 0);
  const m = active(race);
  assert.equal(m.length, 1); assert.equal(m[0].kind, 'SHOCK_MINE'); assert.ok(Math.abs(m[0].s - PYLON_S) < 1e-9);
});

test('a mine cannot be dropped during a ramp jump and stays in the slot; it can be during a crest hop', () => {
  for (const [hop, dropped] of [[false, 0], [true, 1]]) {
    const race = makeRace({ aiCount: 0 });
    stub(race, (c, a) => { c.speed = 50; c.isAirborne = true; a.hop = hop; });
    toGo(race);
    place(race, 0, OPEN_S, { x: 0, heldWeapon: 'SHOCK_MINE' });
    const events = run(race, 3, FIRE);
    assert.equal(ofType(events, 'weapon_fire').length, dropped, `hop ${hop}`);
    assert.equal(race.racers[0].heldWeapon, dropped ? null : 'SHOCK_MINE', `hop ${hop}`);
    assert.equal(active(race).length, dropped, `hop ${hop}`);
  }
});

// ------------------------------------------------------------------------------------------------ the Aegis shield
test('the Aegis lasts 4 s and each block costs 1.5 s', () => {
  const race = makeRace();
  stub(race, (c) => { c.speed = 30; });                                     // moving: a stopped AI respawns after 3 s
  toGo(race);
  place(race, 0, OPEN_S, { x: 0, heldWeapon: 'AEGIS_SHIELD', capacitor: 100 });
  place(race, 1, OPEN_S - 30, { x: 0, capacitor: 100 });
  const c = race.racers[0], rival = race.racers[1];
  let events = run(race, 1, FIRE);
  assert.equal(ofType(events, 'weapon_fire', 'AEGIS_SHIELD').length, 1);
  assert.equal(c.aegisTimer, 4); assert.equal(active(race).length, 0);
  let steps = 0;
  run(race, 600, null, () => { if (c.aegisTimer > 0) steps++; });
  assert.ok(Math.abs(steps + 1 - 4 * 120) <= 1, `lasted ${steps + 1} steps`);

  // a bolt from 30 m behind, 1 s into a new shield: blocked, nothing drained, and the shield ends 1.5 s early
  c.heldWeapon = 'AEGIS_SHIELD';
  events = run(race, 1, FIRE).concat(run(race, 119));
  rival.heldWeapon = 'PLASMA_BOLT';
  assert.equal(fire(race, rival), true);
  const before = c.aegisTimer;
  let left = 0;
  events.push(...run(race, 600, null, () => { if (c.aegisTimer > 0) left++; }));
  const sb = ofType(events, 'shield_block');
  assert.equal(sb.length, 1);
  assert.deepEqual([sb[0].racerId, sb[0].detail, sb[0].otherId], [0, 'PLASMA_BOLT', 1]);
  assert.equal(c.capacitor, 100); assert.equal(ofType(events, 'hit').length, 0);
  assert.ok(Math.abs(left * DT - (before - 1.5)) < 2 * DT, `${left * DT} s left after the shot, ${before} s before it`);
});

// ------------------------------------------------------------------------------------------------ fire, absorb, the pool
test('fire and absorb on one step fires; absorb alone adds 25 to the Capacitor, up to its maximum', () => {
  const race = makeRace({ aiCount: 0 });
  stub(race, (c) => { c.speed = 0; });
  toGo(race);
  place(race, 0, OPEN_S, { x: 0, heldWeapon: 'PLASMA_BOLT', capacitor: 50 });
  const c = race.racers[0];
  // the Capacitor regains a little every step: compare with the change of a step without absorbing
  const tick = () => { const b = c.capacitor; run(race, 1); return c.capacitor - b; }, idle = tick();
  assert.ok(idle >= 0 && idle < 0.1);
  let before = c.capacitor;
  let events = run(race, 1, press({ fire: true, absorb: true }));
  assert.equal(ofType(events, 'weapon_fire').length, 1); assert.equal(ofType(events, 'absorb').length, 0);
  assert.ok(Math.abs(c.capacitor - before - idle) < 1e-6, 'nothing absorbed'); assert.equal(c.heldWeapon, null);

  c.heldWeapon = 'SHOCK_MINE'; before = c.capacitor;
  events = run(race, 1, press({ absorb: true }));
  const ab = ofType(events, 'absorb');
  assert.equal(ab.length, 1); assert.equal(ab[0].value, 25); assert.equal(ab[0].detail, 'SHOCK_MINE');
  assert.ok(Math.abs(c.capacitor - before - idle - 25) < 1e-6, `absorbed ${c.capacitor - before}`);
  assert.equal(c.heldWeapon, null); assert.equal(ofType(events, 'weapon_fire').length, 0);
  c.heldWeapon = 'AEGIS_SHIELD'; c.capacitor = 90;
  run(race, 1, press({ absorb: true }));
  assert.equal(c.capacitor, race.aux[0].spec.capacitorMax);
  // with nothing held both do nothing
  events = run(race, 1, press({ fire: true, absorb: true }));
  assert.equal(events.filter((e) => e.type === 'weapon_fire' || e.type === 'absorb').length, 0);
});

test('with 24 projectiles alive the oldest mine is recycled; with no mine to recycle the weapon stays in the slot', () => {
  let next = null;
  const race = makeRace({ aiCount: 0 });
  stub(race, (c) => { c.speed = 50; if (next) c.heldWeapon = next; });
  toGo(race);
  place(race, 0, OPEN_S, { x: 0 });
  const c = race.racers[0];
  next = 'SHOCK_MINE'; run(race, 2, FIRE);
  const mines = active(race).slice().sort((p, q) => p.born - q.born);
  assert.equal(mines.length, 2);
  const [first, second] = mines.map((p) => ({ p, s: p.s }));
  next = 'PLASMA_BOLT'; run(race, 22, FIRE);
  assert.equal(active(race).length, CB.POOL);
  // the 25th shot takes the oldest mine's record, the 26th the other's
  run(race, 1, FIRE);
  assert.equal(first.p.kind, 'PLASMA_BOLT'); assert.equal(second.p.kind, 'SHOCK_MINE'); assert.equal(second.p.s, second.s);
  run(race, 1, FIRE);
  assert.equal(second.p.kind, 'PLASMA_BOLT');
  assert.equal(active(race).length, CB.POOL);
  // 24 bolts alive: the next one cannot be fired and stays held
  next = null; c.heldWeapon = 'PLASMA_BOLT';
  const events = run(race, 1, FIRE);
  assert.equal(ofType(events, 'weapon_fire').length, 0); assert.equal(c.heldWeapon, 'PLASMA_BOLT');
  // a mine drop is the same: it may only recycle a mine
  c.heldWeapon = 'SHOCK_MINE';
  assert.equal(ofType(run(race, 1, FIRE), 'weapon_fire').length, 0); assert.equal(c.heldWeapon, 'SHOCK_MINE');
});

test('pool of 24 mines: the 25th recycles the oldest', () => {
  const race = makeRace({ aiCount: 0 });
  stub(race, (c) => { c.speed = 50; c.heldWeapon = 'SHOCK_MINE'; });
  toGo(race);
  place(race, 0, OPEN_S, { x: 0 });
  run(race, CB.POOL, FIRE);
  const pool = active(race);
  assert.equal(pool.length, CB.POOL);
  const oldest = pool.reduce((a, b) => (b.born < a.born ? b : a)), youngestBorn = Math.max(...pool.map((p) => p.born));
  const events = run(race, 1, FIRE);
  assert.equal(ofType(events, 'weapon_fire').length, 1);
  assert.equal(active(race).length, CB.POOL);
  assert.equal(oldest.born, youngestBorn + 1, 'the oldest record holds the new mine');
  assert.ok(Math.abs(oldest.s - (race.aux[0].s - CB.MINE.DROP)) < 1e-9, 'dropped 6 m behind the car');
});

// ------------------------------------------------------------------------------------------------ grants
test('over 10 000 grants at rank 1, 4 and 8 the shares are within 2 points of the GRANT rows', () => {
  const race = makeRace({ aiCount: 0 });
  for (const [rank, row] of [[1, 0], [4, 1], [8, 2]]) {
    const counts = [0, 0, 0, 0], state = { id: 0, rank, heldWeapon: null };
    for (let k = 0; k < 10000; k++) { grant(race, state); counts[WEAPONS.indexOf(state.heldWeapon)]++; }
    race.drainEvents(() => {});
    for (let w = 0; w < 4; w++) assert.ok(Math.abs(counts[w] / 10000 - CB.GRANT[row][w]) < 0.02, `rank ${rank} ${WEAPONS[w]} ${counts[w] / 100}%`);
  }
});

test('a weapon pad grants once into an empty slot in Combat mode and never in Speed mode', () => {
  for (const [mode, granted] of [['combat', true], ['speed', false]]) {
    const race = makeRace({ mode, aiCount: 0 });
    stub(race, (c) => { c.speed = 50; });
    toGo(race);
    place(race, 0, WEAPON_PAD_S - 10, { x: 0 });
    const events = run(race, 60);
    assert.equal(ofType(events, 'pad', 'weapon').length, 1, mode);
    assert.equal(ofType(events, 'weapon_pickup').length, granted ? 1 : 0, mode);
    assert.equal(race.racers[0].heldWeapon !== null, granted, mode);
    if (granted) assert.equal(toastFor(ofType(events, 'weapon_pickup')[0]), race.racers[0].heldWeapon.replace(/_/g, ' '));
  }
});

test('in Speed mode fire and absorb do nothing', () => {
  const race = makeRace({ mode: 'speed', aiCount: 0 });
  stub(race, (c) => { c.speed = 0; });
  toGo(race);
  place(race, 0, OPEN_S, { x: 0, heldWeapon: 'PLASMA_BOLT', capacitor: 50 });
  const events = run(race, 5, press({ fire: true })).concat(run(race, 5, press({ absorb: true })));
  assert.equal(events.filter((e) => e.type === 'weapon_fire' || e.type === 'absorb').length, 0);
  assert.equal(race.racers[0].heldWeapon, 'PLASMA_BOLT'); assert.ok(race.racers[0].capacitor < 51, 'nothing absorbed');
  assert.equal(active(race).length, 0);
});

// ------------------------------------------------------------------------------------------------ the AI (06 §6.6 rule 4)
test('a rival holding a bolt does not fire while an obstacle row covers its target, and does when the line is clear', () => {
  for (const [x, fires] of [[PYLON_X, false], [PYLON_X + 6, true]]) {
    const race = makeRace();
    stub(race, (c) => { c.speed = 0; });
    toGo(race);
    place(race, 1, PYLON_S - 30, { x, heldWeapon: 'PLASMA_BOLT', capacitor: 100 });
    place(race, 0, PYLON_S + 30, { x, capacitor: 100 });
    const t0 = race.time;
    const events = run(race, 2 * 120);                                       // under the 3 s that make a stopped AI respawn
    assert.equal(ofType(events, 'weapon_fire').length, fires ? 1 : 0, `x ${x}`);
    assert.equal(race.racers[1].heldWeapon, fires ? null : 'PLASMA_BOLT', `x ${x}`);
    assert.equal(ofType(events, 'projectile_block').length, 0, `x ${x}`);
    if (fires) {
      const fire = ofType(events, 'weapon_fire')[0];
      assert.ok(Math.abs(fire.time - t0 - race.aux[1].ai.react) < 2 * DT, `fired after ${fire.time - t0} s`);
      assert.equal(ofType(events, 'hit', 'PLASMA_BOLT').length, 1);
    }
  }
});
