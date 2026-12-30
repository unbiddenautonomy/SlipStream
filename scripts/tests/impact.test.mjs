// scripts/tests/impact.test.mjs — what a hit does to a car that drives out of it (a clipped corner, a barricade, an energy
// gate), the damage level, and barricades that go down and come back. What stops a car is in solids.test.mjs. Car only: a
// jet's hit is unchanged (the jets' fingerprints in validate show it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RACE_EVENTS, CONTRACT_VERSION, createRacerState, createRaceConfig, createInputState, FIXED_DT } from '../../src/contracts.js';
import { TUNING } from '../../src/engine/tuning.js';
import { impactGeometry, impactKeep, impactSpeed, impactDamage, applyCarImpact, turnPath, stepSpin, stepKick } from '../../src/engine/impact.js';
import { HEAVY, applyHeavyHit, rowBlocker } from '../../src/engine/combat.js';
import { createAux, createRace } from '../../src/engine/race.js';
import { createVehicleSpec, createJetSpec } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { standingIntervals, panelCount } from '../../src/engine/obstacles.js';
import { recipeV1 } from '../lib/synthTracks.mjs';
import { toastFor } from '../../src/ui/hud.js';
import { OBSTACLE_KINDS, RIG_SITE, rigBase, rigRace, xForSquare, crash, lostSeconds, ramRun } from '../lib/impactChecks.mjs';

const I = TUNING.impact, H = TUNING.hit, DT = FIXED_DT;
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const types = (r) => r.events.map((e) => e.type);
const of = (r, type) => r.events.filter((e) => e.type === type);
const run = (race, secs, input = null, onStep = null) => { const ev = []; for (let k = 0; k < Math.round(secs / DT); k++) { race.step(input); race.drainEvents((e) => ev.push(e)); if (onStep) onStep(k); } return ev; };

test('contract sets 7 and 10: version 9, three appended events, the damage field, barricades break by default', () => {
  assert.equal(CONTRACT_VERSION, 15);
  assert.deepEqual(Object.values(RACE_EVENTS).slice(35, 38), ['impact', 'obstacle_break', 'spin']);
  assert.ok(createRacerState(0).damage === 0 && createRacerState(0).spinTimer === 0);
  assert.equal(createRaceConfig().breakables, true);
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
  assert.deepEqual(OBSTACLE_KINDS.map((k) => { const b = I.BY_KIND[k]; return [b.solid, b.keep, b.shove, b.breaks, b.damage]; }), [
    [true, 0.3, 1, false, 0.4], [true, 0.5, 0.4, true, 0.25], [true, 0.3, 1, false, 0.45], [false, 0.8, 0, false, 0.15], [false, 0.72, 0, false, 0.2],
  ]);
  assert.deepEqual(Object.keys(I.BY_KIND), OBSTACLE_KINDS);
  assert.ok(near(impactKeep('pylon', 0), I.KEEP_CLIP) && near(impactKeep('pylon', 1), 0.3) && near(impactKeep('pylon', 0.5), 0.59));
  assert.equal(impactKeep('SEEKER_MISSILE', 1), 1);                                   // not an obstacle: no entry
  for (const k of OBSTACLE_KINDS) assert.ok(impactKeep(k, 1) < impactKeep(k, 0.5) && impactKeep(k, 0.5) < impactKeep(k, 0));
  assert.ok(near(impactSpeed(90, 0.5), 45) && impactSpeed(20, 0.5) === I.V_FLOOR && impactSpeed(10, 0.5) === 10);
  assert.ok(near(impactDamage('pylon', 1), 0.4) && near(impactDamage('pylon', 0), 0.16) && impactDamage('PLASMA_BOLT') === I.DAMAGE_OTHER && impactDamage('sky_net') === I.DAMAGE_OTHER);
});

test('a barricade head on: the car ploughs through with half its speed, shakes, and never leaves the road', () => {
  const free = crash({ square: null, secs: 5 }), r = crash({ kind: 'barrier_low', square: 1, secs: 5 });
  assert.ok(near(r.vBefore, 90, 1) && near(r.vAfter, r.vBefore * 0.5, 0.2), `${r.vBefore} ${r.vAfter}`);
  assert.deepEqual(types(r).filter((t) => ['hit', 'impact', 'obstacle_break', 'wreck', 'wall_scrape', 'jump_land'].includes(t)), ['hit', 'impact', 'obstacle_break']);
  const [imp] = of(r, 'impact');
  assert.ok(imp.detail === 'barrier_low' && near(Math.abs(imp.value), 1) && r.race.panelsDown[0] === 1);
  assert.ok(near(r.damage, 0.2) && r.finite && r.air === 0 && r.yMax === 0 && r.scrape === 0 && r.deep === 0);
  const lost = lostSeconds(r, free);
  assert.ok(lost > 0.6 && lost < 1.2, `lost ${lost}`);
  assert.ok(r.vEnd > 85, `back to ${r.vEnd} m/s after 5 s`);
  assert.ok(r.thrown > 0.2 && r.thrown < 1 && r.yaw > 0.04 && r.yaw < 0.15, `thrown ${r.thrown} yaw ${r.yaw}`);
});

test('a clipped corner: little speed, thrown aside with a fishtail, the same to the left and to the right', () => {
  const free = crash({ square: null, secs: 5 }), l = crash({ square: 0.1, secs: 4 }), r = crash({ square: 0.1, fromLeft: false, secs: 4 });
  assert.ok(near(l.vAfter / l.vBefore, impactKeep('pylon', 0.1 / TUNING.solid.GLANCE), 0.01));
  assert.ok(lostSeconds(crash({ square: 0.1, secs: 5 }), free) < 0.5);
  assert.ok(l.xEnd < l.x0 - 2 && r.xEnd > r.x0 + 2, `${l.xEnd - l.x0} ${r.xEnd - r.x0}`);           // away from the turret
  assert.ok(near(l.xEnd, -r.xEnd, 1e-6) && near(l.yaw, r.yaw, 1e-9) && near(l.dist, r.dist, 1e-6));
  assert.ok(l.yaw > 0.17 && l.yaw < 0.44 && l.yaw > crash({ kind: 'barrier_low', square: 1 }).yaw);  // more fishtail than through a barricade
  assert.ok(Math.sign(of(l, 'impact')[0].value) === -1 && Math.sign(of(r, 'impact')[0].value) === 1);
  assert.ok(near(Math.abs(of(l, 'impact')[0].value), 0.1, 0.02));
  // the fishtail rings out and rests at exactly zero
  const a = l.aux; for (let k = 0; k < 600; k++) l.race.step(null);
  assert.ok(a.spinVis === 0 && a.spinVel === 0);
});

test('energy: a laser and a pulse ring slow without throwing, and cost their charge once a pass', () => {
  const beam = crash({ kind: 'laser_sweep', square: 1 });
  assert.ok(beam.thrown < 0.01 && beam.yaw < 1e-6 && near(beam.vAfter / beam.vBefore, 0.8, 0.01) && of(beam, 'hit').length === 1);
  assert.ok(near(of(beam, 'impact')[0].time, (12 - TUNING.bump.LEN / 2) / 90, 0.02), 'it is the nose that meets the beam');
  const ring = rigRace({ kind: 'pulse_ring', widthRatio: 0.6, x: -10 }), ev = run(ring.race, 1);   // a 12 m gate: walls to -6 and from 6
  assert.ok(ev.some((e) => e.type === 'impact' && e.detail === 'pulse_ring' && e.value > 0));
  assert.ok(near(ring.aux.psiV, 0, 0.02));
});

test('a hit never leaves the car under the floor speed, and a slow car is not sped up', () => {
  const slow = crash({ kind: 'barrier_low', square: 1, speed: 15, lead: 5 });
  assert.ok(near(slow.vAfter, I.V_FLOOR, 0.3), `${slow.vAfter}`);
  const crawl = crash({ kind: 'barrier_low', square: 1, speed: 8, lead: 3.5 });
  assert.ok(crawl.vBefore < I.V_FLOOR && crawl.vAfter >= crawl.vBefore - 0.01 && crawl.vAfter < crawl.vBefore + 0.5, `${crawl.vBefore} ${crawl.vAfter}`);   // one step of throttle, no more
});

test('shield, protection and Limp Mode: the car goes through a barricade untouched, or is wrecked', () => {
  const KEEP = ['hit', 'impact', 'shield_block', 'wreck', 'obstacle_break'], got = (r) => types(r).filter((t) => KEEP.includes(t)), wall = { kind: 'barrier_low', square: 1 };
  const shield = crash({ ...wall, setup: (c) => { c.aegisTimer = 3; } });
  assert.deepEqual(got(shield), ['shield_block', 'obstacle_break']);
  assert.ok(shield.vMin > 85 && shield.thrown < 0.01);
  const safe = crash({ ...wall, setup: (c) => { c.invulnTimer = 0.5; } });
  assert.deepEqual(got(safe), ['obstacle_break']);
  assert.ok(safe.vMin > 85 && safe.thrown < 0.01 && safe.car.damage === 0);
  const LIMP = (c) => { c.isLimpMode = true; c.limpTimer = 9; c.capacitor = 0; };
  for (const kind of ['barrier_low', 'pylon', 'laser_sweep']) {
    const limp = crash({ kind, square: 1, secs: 0.2, setup: LIMP });
    assert.deepEqual(got(limp), kind === 'barrier_low' ? ['wreck', 'obstacle_break'] : ['wreck']);
    assert.equal(of(limp, 'wreck')[0].detail, 'limp_hit');
  }
  // an energy gate is passed under protection without a mark
  assert.deepEqual(got(crash({ kind: 'laser_sweep', square: 1, setup: (c) => { c.invulnTimer = 0.5; } })), []);
});

test('applyHeavyHit says what it did, and a hit without an impact keeps the kind\'s own speed share', () => {
  assert.deepEqual(HEAVY, { OUT: 0, IGNORED: 1, BLOCKED: 2, WRECKED: 3, LANDED: 4 });
  const { race, car } = rigRace({ x: 12 });                           // beside the pylon: nothing happens by itself
  car.speed = 60;
  assert.equal(applyHeavyHit(race, car, 'pylon', -1), HEAVY.LANDED);
  assert.ok(near(car.speed, 60 * H.BY_KIND.pylon.speed) && near(car.damage, 0.32));                  // the old call: the kind's speed
  assert.equal(applyHeavyHit(race, car, 'pylon', -1), HEAVY.IGNORED);
  car.invulnTimer = 0; car.aegisTimer = 2;
  assert.equal(applyHeavyHit(race, car, 'pylon', -1), HEAVY.BLOCKED);
  car.invulnTimer = 0; car.aegisTimer = 0; car.speed = 60;
  assert.equal(applyHeavyHit(race, car, 'PLASMA_BOLT', 1, -1), HEAVY.LANDED);
  assert.ok(near(car.speed, 60 * H.BY_KIND.PLASMA_BOLT.speed) && near(car.damage, 0.48));            // a weapon: DAMAGE_OTHER
  car.invulnTimer = 0; car.speed = 60;
  assert.equal(applyHeavyHit(race, car, 'pylon', -1, 0.5, 0), HEAVY.LANDED);
  assert.ok(near(car.speed, 30) && near(car.damage, 0.608));                                          // an impact: the share and the squareness handed in
  car.respawnTimer = 1;
  assert.equal(applyHeavyHit(race, car, 'pylon', -1), HEAVY.OUT);
});

test('durability: a car takes a quarter more hits than their numbers say before it goes limp, and a solid wrecks it from 260 km/h', () => {
  assert.equal(H.DURABILITY, 1.25);
  const { race, car } = rigRace({ x: 12 });
  let hits = 0;
  while (!car.isLimpMode) { car.invulnTimer = 0; applyHeavyHit(race, car, 'pylon', -1); hits++; }
  assert.equal(hits, 5);                                               // 25 each of 100: 4 without it
  // the start speeds; the car picks up about 1.5 m/s on the way to the turret, and 260 km/h is 72.2 m/s
  for (const [speed, resets] of [[60, 0], [70, 0], [72, 1]]) assert.equal(of(crash({ square: 1, speed, secs: 2 }), 'wreck').length, resets, `${speed} m/s head on`);
});

// ------------------------------------------------------------------------------------------------ barricades that go down
const again = ({ race, car, aux, row }, x, lead = 12) => {      // the same car once more, in front of the row
  aux.s = row.s - lead + Math.round((aux.s - row.s) / race.track.length + 1) * race.track.length;
  car.x = x; car.speed = 90; car.invulnTimer = 0; aux.psiV = 0; aux.spinVis = 0; aux.spinVel = 0; race.place(0);
};

test('standingIntervals: a barrier without the barricades that are down; everything else as blocked', () => {
  const def = { id: 1, kind: 'barrier_low', lane: 0, widthRatio: 0.36, frequency: 0, phaseOffset: 0 }, until = new Float64Array(3), down = new Uint8Array(3), out = [0, 0, 0, 0];
  const at = (mask, time = 5) => { down[1] = mask; const n = standingIntervals(def, 30, time, until, down, out); return Array.from({ length: n }, (_, k) => [out[2 * k], out[2 * k + 1]].map((v) => Math.round(v * 100) / 100)); };
  assert.equal(panelCount(10.8), 3);
  assert.deepEqual(at(0b111), [[-5.4, 5.4]]);                         // not broken: the bits say nothing
  until[1] = 9;
  assert.deepEqual(at(0), [[-5.4, 5.4]]);
  assert.deepEqual(at(0b010), [[-5.4, -1.8], [1.8, 5.4]]);
  assert.deepEqual(at(0b001), [[-1.8, 5.4]]);
  assert.deepEqual(at(0b111), []);
  assert.deepEqual(at(0b111, 9), [[-5.4, 5.4]]);                      // whole again
  assert.equal(standingIntervals(def, 30, 5, null, null, out), 1);
  for (const w of [1, 2, 3.6, 5.4, 7.2, 10.8, 14.4, 20]) assert.ok(panelCount(w) >= 1 && panelCount(w) <= 4);
});

test('only the barricades the car touches go down, the others stay solid', () => {
  // three barricades side by side, 10.8 m; the car meets the left one's outer half
  const wide = { kind: 'barrier_low', widthRatio: 0.36 }, rig = rigRace({ ...wide, x: -4.6 });
  let ev = run(rig.race, 0.3);
  assert.deepEqual(ev.filter((e) => ['hit', 'impact', 'obstacle_break'].includes(e.type)).map((e) => e.type), ['hit', 'impact', 'obstacle_break']);
  assert.equal(rig.race.panelsDown[0], 0b001);
  assert.equal(rowBlocker(rig.race.tk.rows[0], -4.6, rig.race.time, 1, rig.race.brokenUntil, rig.race.panelsDown), null);
  assert.ok(rowBlocker(rig.race.tk.rows[0], 0, rig.race.time, 1, rig.race.brokenUntil, rig.race.panelsDown));
  // through the seam of the two that stand: both go
  run(rig.race, 1.5); again(rig, 1.8);
  ev = run(rig.race, 0.3);
  assert.equal(ev.filter((e) => e.type === 'obstacle_break').length, 1);
  assert.equal(rig.race.panelsDown[0], 0b111);
  // in between two barricades: both, and one hit
  const seam = rigRace({ ...wide, x: 1.8 });
  ev = run(seam.race, 0.3);
  assert.ok(seam.race.panelsDown[0] === 0b110 && ev.filter((e) => e.type === 'hit').length === 1);
});

test('a broken barrier is down for 7 s: nothing to hit, nothing to miss, nothing to block a shot', () => {
  const rig = rigRace({ kind: 'barrier_low' }), { race } = rig, NOTHING = ['hit', 'impact', 'near_miss', 'obstacle_break'];
  let ev = run(race, 0.5);
  assert.ok(ev.some((e) => e.type === 'obstacle_break'));
  const until = race.brokenUntil[0];
  assert.ok(near(until, race.time - 0.4 + I.BREAK_TIME, 0.05) && race.tk.brokenUntil === race.brokenUntil && race.tk.panelsDown === race.panelsDown);
  assert.equal(rowBlocker(race.tk.rows[0], 0, race.time, 1), race.tk.rows[0].byLane[0]);
  assert.equal(rowBlocker(race.tk.rows[0], 0, race.time, 1, race.brokenUntil, race.panelsDown), null);
  // the same car again, through the same place, two seconds later: no hit and no near miss
  run(race, 1.5); again(rig, 0);
  ev = run(race, 0.5);
  assert.ok(!ev.some((e) => NOTHING.includes(e.type)), ev.map((e) => e.type).join());
  // and once it is back it is hit again
  while (race.brokenUntil[0] > race.time) race.step(null);
  race.drainEvents(() => {});
  again(rig, 0);
  ev = run(race, 0.5);
  assert.ok(ev.some((e) => e.type === 'impact') && race.brokenUntil[0] > until + 1);
});

test('a broken barrier never rises in front of a close car, nor under one', () => {
  const { race, car, aux, row } = rigRace({ kind: 'barrier_low' });
  run(race, 0.2);
  const until = race.brokenUntil[0], L = race.track.length;
  // park the car 200 m before it: it stays down, a second at a time
  const park = (metres) => { aux.s = row.s - metres + L; car.speed = 0; car.x = 12; race.place(0); };
  const hold = createInputState(); hold.brake = 1;
  park(200);
  run(race, I.BREAK_TIME + 3, hold, () => { car.speed = 0; });
  assert.ok(race.brokenUntil[0] > race.time && race.brokenUntil[0] >= until + 3 - 1e-9, `${race.brokenUntil[0]} ${race.time}`);
  assert.ok(near((race.brokenUntil[0] - until) % I.REARM_RETRY, 0, 1e-6) || near((race.brokenUntil[0] - until) % I.REARM_RETRY, I.REARM_RETRY, 1e-6));
  // on its line
  park(-3); car.x = 0;
  run(race, 3, hold, () => { car.speed = 0; });
  assert.ok(race.brokenUntil[0] > race.time);
  // move it 400 m back: the barrier is cleared at the next look and stands within REARM_LEAD + REARM_RETRY
  park(400);
  const t0 = race.time;
  run(race, I.REARM_LEAD + I.REARM_RETRY + 0.1, hold, () => { car.speed = 0; });
  assert.ok(race.brokenUntil[0] <= race.time && race.brokenUntil[0] > t0, `${race.brokenUntil[0]} ${race.time}`);
});

test('a rival steers around a standing barrier on its line and keeps its line through one that is down', () => {
  const pass = (lane, down) => {
    const { race, car, aux, row, lo, hi } = rigRace({ kind: 'barrier_low', lane, lead: 150, speed: 80, autopilot: true });
    if (down) { race.brokenUntil[0] = race.time + 60; race.panelsDown[0] = 0xff; }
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
  const r = crash({ square: 0.1, secs: 2 }), hurt = impactDamage('pylon', Math.abs(of(r, 'impact')[0].value)) / H.DURABILITY;
  assert.ok(near(r.car.damage, hurt));                                 // still inside REPAIR_DELAY
  const input = createInputState(); input.throttle = 1;
  const hold = createInputState(); hold.brake = 1;                    // stand on the straight while it repairs
  run(r.race, I.REPAIR_DELAY - 2 + 1, hold);
  assert.ok(near(r.car.damage, hurt - I.REPAIR_RATE * 1, 0.01), `${r.car.damage}`);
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
  // an impact turns the path; the body follows without a jump, and nothing lifts the car
  const car = createRacerState(0); car.speed = 60;
  applyCarImpact(car, aux, 'barrier_low', 1, 1);
  assert.ok(aux.psiV > 0 && near(aux.psiV + car.yawSlip, 0) && car.vy === 0 && !car.isAirborne);
  turnPath(car, aux, -0.2);
  assert.ok(aux.psiV === -0.2 && near(aux.psiV + car.yawSlip, 0));
});

test('the knock: dies away in under two seconds and rests at exactly zero', () => {
  const aux = createAux(createVehicleSpec());
  assert.ok(aux.kickS === 0 && aux.kickX === 0 && aux.crashT === 0);
  aux.kickS = -12; aux.kickX = 8; let way = 0, t = 0;
  while ((aux.kickS !== 0 || aux.kickX !== 0) && t < 5) { way += aux.kickS * DT; stepKick(aux, DT); t += DT; }
  assert.ok(t < 2 && near(way, -12 / I.KICK_LAMBDA, 0.1), `${t} s, ${way} m`);
});

test('a driver who aims at every obstacle of a circuit finishes, never inside a solid, with no fall from an impact', () => {
  const track = buildTrack(recipeV1('solar_ruins-hyper-02'));        // 18 obstacles of all five kinds
  const r = ramRun(track, 7);
  assert.ok(r.finished && r.impacts >= 8 && r.crashes >= 2 && r.breaks >= 3 && Object.keys(r.byKind).length >= 4, JSON.stringify([r.crashes, r.breaks, r.byKind]));
  assert.deepEqual(r.wrecksAfter, []);
  assert.ok(r.nonFinite === 0 && r.maxStep < 1 && r.backNear === 0 && r.deep < 0.05, `${r.maxStep} ${r.deep}`);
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
test('no pop-up for anything the car, the sparks, the sound or a readout shows', () => {
  const quiet = ['launch_result', 'jump_land', 'near_miss', 'drift_release', 'flow_up', 'flow_reset', 'slipstream', 'hit', 'shield_block', 'limp_enter',
    'ring', 'deflect', 'weapon_pickup', 'projectile_block', 'bump', 'impact', 'obstacle_break'];
  for (const type of quiet) for (const detail of ['', 'perfect', 'pylon', 'PLASMA_BOLT']) assert.equal(toastFor({ type, racerId: 0, detail, value: 2 }), null, `${type} ${detail}`);
  // the events of a real crash on the rig: nothing to read
  assert.deepEqual(crash({ square: 1 }).events.map((e) => toastFor(e)).filter(Boolean), []);
});
