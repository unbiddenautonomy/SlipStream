// scripts/tests/impact.test.mjs — the impact pass: what a car does when it hits an obstacle, the damage level, and the
// breaking switch (config.breakables, off by default: obstacles that go down when hit and come back). Car only: a jet's
// hit is unchanged (the jets' fingerprints in validate show it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RACE_EVENTS, CONTRACT_VERSION, createRacerState, createRaceConfig, createInputState, FIXED_DT } from '../../src/contracts.js';
import { TUNING } from '../../src/engine/tuning.js';
import { impactGeometry, impactKeep, impactSpeed, impactDamage, applyCarImpact, stepSpin } from '../../src/engine/impact.js';
import { HEAVY, applyHeavyHit, rowBlocker } from '../../src/engine/combat.js';
import { createAux, createRace } from '../../src/engine/race.js';
import { createVehicleSpec, createJetSpec } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { toastFor } from '../../src/ui/hud.js';
import { OBSTACLE_KINDS, RIG_SITE, rigBase, rigRace, xForSquare, crash, lostSeconds, ramRun } from '../lib/impactChecks.mjs';

const I = TUNING.impact, H = TUNING.hit, DT = FIXED_DT;
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const types = (r) => r.events.map((e) => e.type);
const of = (r, type) => r.events.filter((e) => e.type === type);
const run = (race, secs, input = null, onStep = null) => { const ev = []; for (let k = 0; k < Math.round(secs / DT); k++) { race.step(input); race.drainEvents((e) => ev.push(e)); if (onStep) onStep(k); } return ev; };

test('contract set 7: version 6, two appended events, the damage field, the breaking switch off', () => {
  assert.equal(CONTRACT_VERSION, 7);
  assert.deepEqual(Object.values(RACE_EVENTS).slice(35), ['impact', 'obstacle_break']);
  assert.equal(createRacerState(0).damage, 0);
  assert.equal(createRaceConfig().breakables, false);
});

test('the rig stands on a flat, straight, railed road', () => {
  const t = rigBase(), N = t.frames.length;
  for (let k = -3; k <= 70; k++) {
    const f = t.frames[(RIG_SITE.frame + k + N) % N];
    assert.ok(f.chunkId === 'straight_sprint' && f.hasRails && !f.isGap && f.width === 30 && Math.abs(f.curveLat) < 2e-5 && Math.abs(f.curveVert) < 2e-5 && Math.abs(f.binormal.y) < 0.01, `frame ${k}`);
  }
});

test('impactGeometry: the squareness is the share of the car front inside the obstacle, the side is the way out', () => {
  const g = { square: 0, side: 0 }, half = H.HIT_HALF;
  assert.deepEqual({ ...impactGeometry(0, half, -2, 2, 30, g) }, { square: 1, side: 1 });                 // inside, on the middle: right by rule
  assert.deepEqual({ ...impactGeometry(-0.5, half, -2, 2, 30, g) }, { square: 1, side: -1 });
  impactGeometry(-2 - half + 0.15, half, -2, 2, 30, g); assert.ok(near(g.square, 0.1) && g.side === -1);   // a corner from the left: thrown left
  impactGeometry(2 + half - 0.75, half, -2, 2, 30, g); assert.ok(near(g.square, 0.5) && g.side === 1);
  impactGeometry(2.74, half, -2, 2, 30, g); assert.ok(g.square > 0 && g.square < 0.01 && g.side === 1);    // a touch still has a side
  // a narrow post inside the car's width: the squareness is the post's share of the front
  impactGeometry(0.1, half, -0.3, 0.3, 30, g); assert.ok(near(g.square, 0.4) && g.side === 1);
  // an obstacle that reaches the road's edge throws the car inward, wherever the car is (the two walls of a pulse ring)
  assert.equal(impactGeometry(14, half, 3, 15, 30, g).side, -1);
  assert.equal(impactGeometry(-14, half, -15, -3, 30, g).side, 1);
});

test('the numbers of a hit: speed kept, the floor, damage', () => {
  assert.deepEqual(OBSTACLE_KINDS.map((k) => [I.BY_KIND[k].keep, I.BY_KIND[k].shove, I.BY_KIND[k].hop, I.BY_KIND[k].breaks, I.BY_KIND[k].damage]), [
    [0.34, 1, 0, true, 0.3], [0.42, 0.4, 1, true, 0.25], [0.25, 0.5, 0, false, 0.45], [0.8, 0, 0, false, 0.15], [0.72, 0, 0, false, 0.2],
  ]);
  assert.deepEqual(Object.keys(I.BY_KIND), OBSTACLE_KINDS);
  assert.ok(near(impactKeep('pylon', 0), I.KEEP_CLIP) && near(impactKeep('pylon', 1), 0.34) && near(impactKeep('pylon', 0.5), 0.61));
  assert.equal(impactKeep('SEEKER_MISSILE', 1), 1);                                   // not an obstacle: no entry
  for (const k of OBSTACLE_KINDS) assert.ok(impactKeep(k, 1) < impactKeep(k, 0.5) && impactKeep(k, 0.5) < impactKeep(k, 0));
  assert.ok(near(impactSpeed(90, 0.34), 30.6) && impactSpeed(20, 0.34) === I.V_FLOOR && impactSpeed(10, 0.34) === 10);
  assert.ok(near(impactDamage('pylon', 1), 0.3) && near(impactDamage('pylon', 0), 0.12) && impactDamage('PLASMA_BOLT') === I.DAMAGE_OTHER && impactDamage('sky_net') === I.DAMAGE_OTHER);
});

test('a pylon head on: a third of the speed, a nose dive, the pylon stays standing; the car drives out of it', () => {
  const free = crash({ square: null, secs: 5 }), r = crash({ square: 1, secs: 5 });
  assert.ok(near(r.vBefore, 90, 0.2) && near(r.vAfter, r.vBefore * 0.34, 0.2), `${r.vBefore} ${r.vAfter}`);
  assert.deepEqual(types(r).filter((t) => ['hit', 'impact', 'obstacle_break', 'wreck', 'wall_scrape'].includes(t)), ['hit', 'impact']);
  const [imp] = of(r, 'impact');
  assert.ok(imp.detail === 'pylon' && Math.abs(imp.value) === 1 && r.race.brokenUntil[0] === 0);
  assert.ok(near(r.damage, 0.3) && r.finite && r.air === 0 && r.scrape === 0);
  const lost = lostSeconds(r, free);
  assert.ok(lost > 1.0 && lost < 1.7, `lost ${lost}`);
  assert.ok(r.vEnd > 85, `back to ${r.vEnd} m/s after 5 s`);
  assert.ok(r.thrown > 0.5 && r.thrown < 2.5 && r.yaw > 0.08 && r.yaw < 0.25, `thrown ${r.thrown} yaw ${r.yaw}`);
});

test('a clipped corner: little speed, thrown aside with a fishtail, the same to the left and to the right', () => {
  const free = crash({ square: null, secs: 5 }), l = crash({ square: 0.1, secs: 5 }), r = crash({ square: 0.1, fromLeft: false, secs: 5 });
  assert.ok(near(l.vAfter / l.vBefore, impactKeep('pylon', 0.1), 0.01));
  assert.ok(lostSeconds(l, free) < 0.5);
  assert.ok(l.xEnd < l.x0 - 2 && r.xEnd > r.x0 + 2, `${l.xEnd - l.x0} ${r.xEnd - r.x0}`);           // away from the pylon
  assert.ok(near(l.xEnd - l.x0, -(r.xEnd - r.x0), 1e-3) && near(l.yaw, r.yaw, 1e-6));
  assert.ok(l.yaw > 0.17 && l.yaw < 0.44 && l.yaw > crash({ square: 1 }).yaw);                      // more fishtail than head on
  assert.ok(Math.sign(of(l, 'impact')[0].value) === -1 && Math.sign(of(r, 'impact')[0].value) === 1);
  assert.ok(near(Math.abs(of(l, 'impact')[0].value), 0.1, 0.02));
  // the fishtail rings out and rests at exactly zero
  const a = l.aux; for (let k = 0; k < 600; k++) l.race.step(null);
  assert.ok(a.spinVis === 0 && a.spinVel === 0);
});

test('a low barrier is hopped: up and over, an ordinary hop landing, no boost and no penalty', () => {
  const r = crash({ kind: 'barrier_low', square: 1 });
  assert.ok(r.air > 0.25 && r.air < 0.5 && r.yMax > 0.2 && r.yMax < 0.6, `air ${r.air} y ${r.yMax}`);
  const land = of(r, 'jump_land');
  assert.ok(land.length === 1 && land[0].detail === 'hop');
  assert.equal(of(r, 'boost').length, 0);
  assert.equal(of(r, 'obstacle_break').length, 0);
  assert.equal(crash({ kind: 'barrier_low', square: 0.2 }).air, 0);                                 // a corner of it: no hop
  assert.equal(crash({ kind: 'pylon', square: 1 }).air, 0);
});

test('energy and the crusher: a laser and a pulse ring slow without throwing, a crusher almost stops', () => {
  const beam = crash({ kind: 'laser_sweep', square: 1 }), jaws = crash({ kind: 'crusher', square: 1 });
  assert.ok(beam.thrown < 0.01 && beam.yaw < 1e-6 && near(beam.vAfter / beam.vBefore, 0.8, 0.01));
  assert.ok(near(jaws.vAfter / jaws.vBefore, 0.25, 0.01) && jaws.thrown > 0.2);
  const ring = rigRace({ kind: 'pulse_ring', widthRatio: 0.6, x: -10 }), ev = run(ring.race, 1);   // a 12 m gate: walls to -6 and from 6
  assert.ok(ev.some((e) => e.type === 'impact' && e.detail === 'pulse_ring' && e.value > 0));
  assert.ok(near(ring.aux.psiV, 0, 0.02));
});

test('a hit never leaves the car under the floor speed, and a slow car is not sped up', () => {
  const slow = crash({ square: 1, speed: 30 });
  assert.ok(near(slow.vAfter, I.V_FLOOR, 0.3), `${slow.vAfter}`);
  const crawl = crash({ square: 1, speed: 8 });
  assert.ok(crawl.vBefore < I.V_FLOOR && crawl.vAfter >= crawl.vBefore - 0.01 && crawl.vAfter < crawl.vBefore + 0.5, `${crawl.vBefore} ${crawl.vAfter}`);   // one step of throttle, no more
});

test('shield, protection and Limp Mode: the car is not thrown', () => {
  const KEEP = ['hit', 'impact', 'shield_block', 'wreck', 'obstacle_break'];
  const shield = crash({ square: 1, setup: (c) => { c.aegisTimer = 3; } });
  assert.deepEqual(types(shield).filter((t) => KEEP.includes(t)), ['shield_block']);
  assert.ok(shield.vMin > 85 && shield.thrown < 0.01);
  const safe = crash({ square: 1, setup: (c) => { c.invulnTimer = 0.5; } });
  assert.deepEqual(types(safe).filter((t) => KEEP.includes(t)), []);
  assert.ok(safe.vMin > 85 && safe.thrown < 0.01 && safe.car.damage === 0);
  const limp = crash({ square: 1, secs: 0.2, setup: (c) => { c.isLimpMode = true; c.limpTimer = 9; c.capacitor = 0; } });
  assert.deepEqual(types(limp).filter((t) => KEEP.includes(t)), ['wreck']);
  assert.equal(of(limp, 'wreck')[0].detail, 'limp_hit');
});

test('applyHeavyHit says what it did, and a hit without an impact keeps the kind\'s own speed share', () => {
  assert.deepEqual(HEAVY, { OUT: 0, IGNORED: 1, BLOCKED: 2, WRECKED: 3, LANDED: 4 });
  const { race, car } = rigRace({ x: 12 });                           // beside the pylon: nothing happens by itself
  car.speed = 60;
  assert.equal(applyHeavyHit(race, car, 'pylon', -1), HEAVY.LANDED);
  assert.ok(near(car.speed, 60 * H.BY_KIND.pylon.speed) && near(car.damage, 0.3));                  // the old call: the kind's speed
  assert.equal(applyHeavyHit(race, car, 'pylon', -1), HEAVY.IGNORED);
  car.invulnTimer = 0; car.aegisTimer = 2;
  assert.equal(applyHeavyHit(race, car, 'pylon', -1), HEAVY.BLOCKED);
  car.invulnTimer = 0; car.aegisTimer = 0; car.speed = 60;
  assert.equal(applyHeavyHit(race, car, 'PLASMA_BOLT', 1, -1), HEAVY.LANDED);
  assert.ok(near(car.speed, 60 * H.BY_KIND.PLASMA_BOLT.speed) && near(car.damage, 0.5));            // a weapon: DAMAGE_OTHER
  car.invulnTimer = 0; car.speed = 60;
  assert.equal(applyHeavyHit(race, car, 'pylon', -1, 0.5, 0), HEAVY.LANDED);
  assert.ok(near(car.speed, 30) && near(car.damage, 0.62));                                          // an impact: the share and the squareness handed in
  car.respawnTimer = 1;
  assert.equal(applyHeavyHit(race, car, 'pylon', -1), HEAVY.OUT);
});

// ------------------------------------------------------------------------------------------------ the breaking switch
test('nothing breaks by default: the pylon hits car after car and lap after lap', () => {
  const { race, car, aux, row } = rigRace({ x: 0 });
  let ev = run(race, 0.5);
  assert.ok(ev.some((e) => e.type === 'impact') && !ev.some((e) => e.type === 'obstacle_break') && race.brokenUntil[0] === 0);
  assert.equal(rowBlocker(race.tk.rows[0], 0, race.time, 1, race.brokenUntil), race.tk.rows[0].byLane[0]);
  run(race, 1.5);                                                     // past the 0.9 s of protection
  aux.s = row.s - 1.5 + race.track.length; car.x = 0; car.speed = 90; aux.psiV = 0; aux.nextRowK = 0; aux.nextRowS = aux.s + 1.5;
  ev = run(race, 0.5);
  assert.ok(ev.some((e) => e.type === 'impact'), ev.map((e) => e.type).join());
});

test('breakables: only the pylon and the low barrier go down, also under a shield, under protection and in Limp Mode', () => {
  const KEEP = ['hit', 'impact', 'shield_block', 'wreck', 'obstacle_break'], on = { square: 1, breakables: true };
  const r = crash({ ...on });
  assert.deepEqual(types(r).filter((t) => KEEP.includes(t)), ['hit', 'impact', 'obstacle_break']);
  const [brk] = of(r, 'obstacle_break');
  assert.ok(brk.value === 0 && brk.detail === 'pylon' && brk.racerId === 0);
  assert.equal(of(crash({ ...on, kind: 'barrier_low' }), 'obstacle_break').length, 1);
  for (const kind of ['crusher', 'laser_sweep', 'pulse_ring']) {
    const q = crash({ ...on, kind });
    assert.ok(of(q, 'impact').length === 1 && of(q, 'obstacle_break').length === 0 && q.race.brokenUntil[0] === 0, kind);
  }
  assert.deepEqual(types(crash({ ...on, setup: (c) => { c.aegisTimer = 3; } })).filter((t) => KEEP.includes(t)), ['shield_block', 'obstacle_break']);
  assert.deepEqual(types(crash({ ...on, setup: (c) => { c.invulnTimer = 0.5; } })).filter((t) => KEEP.includes(t)), ['obstacle_break']);
  assert.deepEqual(types(crash({ ...on, secs: 0.2, setup: (c) => { c.isLimpMode = true; c.limpTimer = 9; c.capacitor = 0; } })).filter((t) => KEEP.includes(t)), ['wreck', 'obstacle_break']);
  // an energy gate is passed under protection without a mark
  assert.deepEqual(types(crash({ ...on, kind: 'laser_sweep', setup: (c) => { c.invulnTimer = 0.5; } })).filter((t) => KEEP.includes(t)), []);
  // the car's own physics is the same with the switch on
  const off = crash({ square: 1 });
  assert.ok(r.vAfter === off.vAfter && r.xEnd === off.xEnd && r.dist === off.dist);
});

test('breakables: a broken obstacle is down for 7 s: nothing to hit, nothing to miss, nothing to block a shot', () => {
  const { race, car, aux, row } = rigRace({ x: 0, breakables: true });
  let ev = run(race, 0.5);
  assert.ok(ev.some((e) => e.type === 'obstacle_break'));
  const until = race.brokenUntil[0];
  assert.ok(near(until, race.time - 0.5 + I.BREAK_TIME, 0.05) && race.tk.brokenUntil === race.brokenUntil);
  assert.equal(rowBlocker(race.tk.rows[0], 0, race.time, 1), race.tk.rows[0].byLane[0]);
  assert.equal(rowBlocker(race.tk.rows[0], 0, race.time, 1, race.brokenUntil), null);
  // the same car again, through the same place, two seconds later: no hit and no near miss
  const again = (x) => { aux.s = row.s - 1.5 + Math.round((aux.s - row.s) / race.track.length + 1) * race.track.length; car.x = x; car.speed = 90; car.invulnTimer = 0; aux.psiV = 0; aux.nextRowK = 0; aux.nextRowS = aux.s + 1.5; };
  run(race, 1.5); again(0);
  ev = run(race, 0.5);
  assert.ok(!ev.some((e) => ['hit', 'impact', 'near_miss', 'obstacle_break'].includes(e.type)), ev.map((e) => e.type).join());
  // and once it is back it is hit again
  while (race.brokenUntil[0] > race.time) race.step(null);
  race.drainEvents(() => {});
  again(0);
  ev = run(race, 0.5);
  assert.ok(ev.some((e) => e.type === 'impact') && race.brokenUntil[0] > until + 1);
});

test('breakables: a broken obstacle never comes back in front of a close car', () => {
  const { race, car, aux, row } = rigRace({ x: 0, breakables: true });
  run(race, 0.2);
  const until = race.brokenUntil[0], L = race.track.length;
  // park the car 200 m before the obstacle: it stays down, a second at a time
  const park = (metres) => { aux.s = row.s - metres + L; car.speed = 0; car.x = 12; aux.nextRowK = 0; aux.nextRowS = row.s + L; };
  const hold = createInputState(); hold.brake = 1;
  park(200);
  run(race, I.BREAK_TIME + 3, hold, () => { car.speed = 0; });
  assert.ok(race.brokenUntil[0] > race.time && race.brokenUntil[0] >= until + 3 - 1e-9, `${race.brokenUntil[0]} ${race.time}`);
  assert.ok(near((race.brokenUntil[0] - until) % I.REARM_RETRY, 0, 1e-6) || near((race.brokenUntil[0] - until) % I.REARM_RETRY, I.REARM_RETRY, 1e-6));
  // move it 400 m back: the obstacle is cleared at the next look and is back within REARM_LEAD + REARM_RETRY
  park(400);
  const t0 = race.time;
  run(race, I.REARM_LEAD + I.REARM_RETRY + 0.1, hold, () => { car.speed = 0; });
  assert.ok(race.brokenUntil[0] <= race.time && race.brokenUntil[0] > t0, `${race.brokenUntil[0]} ${race.time}`);
});

test('breakables: a rival steers around a standing pylon on its line and keeps its line through one that is down', () => {
  const pass = (lane, down) => {
    const { race, car, aux, row, lo, hi } = rigRace({ lane, lead: 150, speed: 80, autopilot: true, breakables: true });
    if (down) race.brokenUntil[0] = race.time + 60;
    let xAt = NaN;
    const ev = run(race, 2.5, null, () => { if (Number.isNaN(xAt) && aux.s >= row.s) xAt = car.x; });
    return { xAt, inside: xAt > lo && xAt < hi, met: ev.filter((e) => ['hit', 'impact', 'near_miss', 'obstacle_break'].includes(e.type)).map((e) => e.type) };
  };
  const clear = pass(-1, true), standing = pass(1, false), down = pass(1, true);       // the driver's own line runs through the right lane here
  assert.ok(!standing.inside && !standing.met.includes('hit'), `around it: ${standing.xAt}`);
  assert.ok(down.inside && down.met.length === 0, `through its place: ${down.xAt} ${down.met}`);
  assert.equal(down.xAt, clear.xAt);
});

// ------------------------------------------------------------------------------------------------ damage, the spring, the rammer
test('damage: hits add up, hard rail impacts add, it repairs itself, a wreck clears it, and nothing reads it', () => {
  const r = crash({ square: 1, secs: 2 });
  assert.ok(near(r.car.damage, 0.3));                                 // still inside REPAIR_DELAY
  const input = createInputState(); input.throttle = 1;
  const hold = createInputState(); hold.brake = 1;                    // stand on the straight while it repairs
  run(r.race, I.REPAIR_DELAY - 2 + 1, hold);
  assert.ok(near(r.car.damage, 0.3 - I.REPAIR_RATE * 1, 0.01), `${r.car.damage}`);
  run(r.race, 7, hold);
  assert.equal(r.car.damage, 0);
  // a hard rail impact
  const w = rigRace({ x: 0, speed: 90 }); w.car.x = 12;
  w.aux.psiV = 0.35;
  const ev = run(w.race, 1, input);
  const scrape = ev.find((e) => e.type === 'wall_scrape');
  assert.ok(scrape && scrape.value > I.DAMAGE_WALL_MIN && near(w.car.damage, I.DAMAGE_WALL_K * (scrape.value - I.DAMAGE_WALL_MIN), 0.01), `${scrape && scrape.value} ${w.car.damage}`);
  // a wreck brings back a whole car
  w.car.damage = 0.8; w.race.wreck(w.car, 'manual');
  assert.equal(w.car.damage, 0);
  // for the eye only: the same race with the damage forced to 1 every step is the same race
  const pose = (force) => { const q = rigRace({ x: 3 }); const out = []; run(q.race, 3, input, () => { if (force) q.car.damage = 1; out.push(q.car.x, q.car.speed, q.aux.s); }); return out; };
  assert.deepEqual(pose(true), pose(false));
});

test('the fishtail spring: nothing when never kicked, bounded when kicked hard', () => {
  const aux = createAux(createVehicleSpec());
  assert.ok(aux.spinVis === 0 && aux.spinVel === 0 && aux.sinceHit === 0);
  assert.equal(stepSpin(aux, DT), 0);
  aux.spinVel = 50; let peak = 0;
  for (let k = 0; k < 1200; k++) peak = Math.max(peak, Math.abs(stepSpin(aux, DT)));
  assert.ok(peak === I.YAW_MAX && aux.spinVis === 0 && aux.spinVel === 0);
  // applyCarImpact in the air: thrown, but no second hop
  const car = createRacerState(0); car.speed = 60; car.isAirborne = true; car.y = 1; car.vy = 2;
  applyCarImpact(car, aux, 'barrier_low', 1, 1);
  assert.ok(car.vy === 2 && car.y === 1 && aux.psiV > 0 && aux.hop === false);
});

test('a driver who aims at every obstacle of a circuit finishes, with no wreck from an impact', () => {
  const track = buildTrack(getRecipe('solar_ruins-hyper-02'));        // 18 obstacles of all five kinds
  for (const breakables of [false, true]) {
    const r = ramRun(track, 7, { breakables });
    assert.ok(r.finished && r.impacts >= 8 && Object.keys(r.byKind).length === 5, JSON.stringify(r.byKind));
    assert.ok(breakables ? r.breaks >= 4 : r.breaks === 0, `${r.breaks}`);
    assert.deepEqual(r.wrecksAfter, []);
    assert.ok(r.nonFinite === 0 && r.maxStep < 1 && r.backNear === 0);
  }
});

test('a jet: its hit is as before (no impact, the kind\'s own speed share); the damage level counts and repairs', () => {
  const race = createRace(rigBase(), createRaceConfig({ laps: 3, aiCount: 0, raceSeed: 1, ghostEnabled: false, playerSpec: createJetSpec() }), { playerAutopilot: true });
  const jet = race.racers[0];
  while (race.time < 3) race.step(null);                              // through the countdown and up to speed
  race.drainEvents(() => {});
  const v = jet.speed;
  assert.equal(applyHeavyHit(race, jet, 'sky_net', -1), HEAVY.LANDED);
  assert.ok(near(jet.speed, v * H.BY_KIND.sky_net.speed) && near(jet.damage, I.DAMAGE_OTHER));
  const ev = run(race, I.REPAIR_DELAY + 1);
  assert.deepEqual(ev.filter((e) => ['hit', 'wreck', 'impact', 'obstacle_break'].includes(e.type)).map((e) => `${e.type} ${e.detail}`), ['hit sky_net']);
  assert.ok(near(jet.damage, I.DAMAGE_OTHER - I.REPAIR_RATE * 1, 0.005), `${jet.damage}`);
});

// ------------------------------------------------------------------------------------------------ the words on the screen
test('no word for what the car shows: an obstacle hit, a gap and the edge are silent; what cannot be seen keeps its word', () => {
  const t = (type, detail, jet = false) => toastFor({ type, racerId: 0, detail, value: 0 }, { jet });
  for (const k of OBSTACLE_KINDS) assert.equal(t('hit', k), null, k);
  for (const k of ['PLASMA_BOLT', 'SEEKER_MISSILE', 'SHOCK_MINE']) assert.equal(t('hit', k), 'HIT', k);
  for (const k of ['sky_net', 'drone_curtain', 'debris_block', 'shutter', 'PLASMA_BOLT']) assert.equal(t('hit', k, true), 'HIT', k);   // a jet's hit is as before
  assert.deepEqual([t('wreck', 'gap'), t('wreck', 'abyss'), t('wreck', 'corridor'), t('wreck', 'limp_hit'), t('wreck', 'manual')], [null, null, 'OUT OF BOUNDS', 'WRECKED', 'RESET']);
  assert.deepEqual([t('wreck', 'gap', true), t('wreck', 'corridor', true)], ['TOO LOW', 'OUT OF BOUNDS']);
  assert.deepEqual([t('shield_block', 'pylon'), t('limp_enter', ''), t('impact', 'pylon'), t('obstacle_break', 'pylon')], ['BLOCKED', 'SYSTEM LIMP', null, null]);
  // the events of a real crash on the rig: nothing to read
  assert.deepEqual(crash({ square: 1 }).events.map((e) => toastFor(e)).filter(Boolean), []);
});
