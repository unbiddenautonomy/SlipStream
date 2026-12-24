// scripts/tests/carContact.test.mjs — cars against cars (engine/carContact.js): what a rub, a slam, a tap on the tail and a
// ramming do, that the answer is mirrored and does not depend on who is who, that energy only goes down, that nobody ends a
// step inside another car, and the spin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXED_DT, createInputState, createRaceConfig } from '../../src/contracts.js';
import { TUNING } from '../../src/engine/tuning.js';
import { createRace } from '../../src/engine/race.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { createBody, createTouch, touch } from '../../src/engine/contact.js';
import { mulberry32 } from '../../src/engine/prng.js';
import { recipeV1 } from '../lib/synthTracks.mjs';
import { pairRig, meet, SITE_S, RIG_SITE } from '../lib/impactChecks.mjs';

const K = TUNING.contact, I = TUNING.impact, DT = FIXED_DT, G2 = K.GYRATION ** 2;
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const vel = (race, id) => { const c = race.racers[id], a = race.aux[id]; return [c.speed * Math.cos(a.psiV) + a.kickS, c.speed * Math.sin(a.psiV) + a.kickX]; };
const energy = (race) => race.racers.slice(0, 2).reduce((e, c) => { const [s, x] = vel(race, c.id); return e + 0.5 * race.aux[c.id].spec.mass * (s * s + x * x + G2 * race.aux[c.id].spinVel ** 2); }, 0);
const has = (r, what) => r.events.some((e) => e.type === what);

test('a rub: a little sideways, a little speed, nothing else', () => {
  const r = meet({ dx: 2.2, psiA: 0.03 });
  assert.ok(r.bump.detail === 'rub' && r.bump.value < K.KNOCK_V && !has(r, 'spin') && !has(r, 'hit'));
  assert.ok(r.a.lost < 1 && r.b.lost < 1 && r.a.yaw < 0.05 && r.b.yaw < 0.05 && r.b.pushed > 0.02 && r.b.pushed < 1.2, JSON.stringify(r.b));
  assert.equal(r.b.damage, 0);
});

test('a slam: the other car is pushed off its line, the heavier one less', () => {
  const r = meet({ dx: 2.4, psiA: 0.15 }), heavy = meet({ dx: 2.4, psiA: 0.15, massB: 3200 }), soft = meet({ dx: 2.4, psiA: 0.075 });
  assert.ok(r.bump.detail === 'knock' && r.b.pushed > 1.2 && !has(r, 'spin'), JSON.stringify(r.b));
  assert.ok(heavy.b.pushed < 0.75 * r.b.pushed && soft.b.pushed < 0.75 * r.b.pushed, `${r.b.pushed} ${heavy.b.pushed} ${soft.b.pushed}`);
  assert.ok(r.b.damage > 0 && r.b.damage < 0.2);
});

test('a nose on a rear corner: lightly the tail swings, hard the car spins once and faces forward again', () => {
  const tap = meet({ vA: 84, dx: 2.2, ds: 3.2, psiA: 0.07 }), pit = meet({ vA: 84, dx: 2.4, ds: 3.4, psiA: 0.17, secs: 4 });
  assert.ok(!has(tap, 'spin') && tap.b.yaw > 0.04 && tap.b.yaw < 0.4, JSON.stringify(tap.b));
  const spin = pit.events.filter((e) => e.type === 'spin');
  assert.ok(spin.length === 1 && spin[0].racerId === 1 && spin[0].value === -1, 'pushed right at the tail, it turns left');
  assert.ok(near(pit.b.yaw, Math.PI, 0.15) && pit.race.racers[1].spinTimer === 0 && Math.abs(pit.race.racers[1].yawSlip) < 0.02);
  assert.ok(!has(pit, 'wreck'));
});

test('a rear-end: the front car is shoved on, the rear one slows and dips its nose', () => {
  const r = meet({ vA: 85, vB: 70, ds: 6 }), v = r.bump.value;
  assert.ok(v > 8 && v < 16 && r.bump.detail === 'knock');
  assert.ok(near(r.a.after[0] - r.b.after[0], -K.E_LONG * v, 0.3), `${r.a.after} ${r.b.after}`);
  assert.ok(near(r.a.after[0] + r.b.after[0], r.a.before[0] + r.b.before[0], 0.5), 'equal masses: momentum kept');
  assert.ok(r.a.dip < -0.02 && r.a.dip < r.b.dip, `${r.a.dip} ${r.b.dip}`);
});

test('ramming a car that stands: a crash for both, and no second one while they are protected', () => {
  const r = meet({ vA: 90, vB: 5, ds: 12, secs: 0.6 }), hits = r.events.filter((e) => e.type === 'hit');
  assert.deepEqual(hits.map((e) => [e.racerId, e.detail, e.value]), [[0, 'car', 15], [1, 'car', 15]]);
  assert.ok(r.bump.detail === 'crash' && r.a.after[0] < 50 && r.b.after[0] > 25);
  // a third car into them at once: they move, but lose no more energy
  const race = r.race, cap = race.racers[0].capacitor;
  assert.ok(race.racers[0].invulnTimer > 0);
  race.aux[1].s = race.aux[0].s - 8; race.racers[1].x = race.racers[0].x; race.racers[1].speed = race.racers[0].speed + 60; race.racers[1].spinTimer = 0; race.racers[1].yawSlip = 0; race.aux[1].psiV = 0; race.place(1);
  const v0 = race.racers[0].speed, ev = [];
  for (let k = 0; k < 0.2 / DT; k++) { race.step(createInputState()); race.drainEvents((e) => ev.push(e)); }
  assert.ok(ev.some((e) => e.type === 'bump' && e.detail === 'crash') && !ev.some((e) => e.type === 'hit'));
  assert.ok(race.racers[0].speed > v0 + 10 && race.racers[0].capacitor >= cap - 1);
});

test('left and right mirror, and it does not matter which of the two is the player', () => {
  const rng = mulberry32(11), u = (lo, hi) => lo + (hi - lo) * rng();
  let met = 0;
  for (let k = 0; k < 1200; k++) {
    // A comes from a random side and was just clear of B a step ago
    const from = u(0, 2 * Math.PI), A = { s: 0, x: 0, v: u(20, 100), psi: u(-0.3, 0.3), slip: u(-0.5, 0.5) }, B = { s: 0, x: 0, v: u(20, 100), psi: u(-0.3, 0.3), slip: u(-0.5, 0.5) };
    const was = (q, s, x) => Object.assign(createBody(), { s, x, s0: s, x0: x, cos: Math.cos(q.psi + q.slip), sin: Math.sin(q.psi + q.slip), cos0: Math.cos(q.psi + q.slip), sin0: Math.sin(q.psi + q.slip), hl: 2.1, hw: 0.9 });
    let r0 = 0, r1 = 6; for (let q = 0; q < 40; q++) { const r = (r0 + r1) / 2; if (touch(was(A, r * Math.cos(from), r * Math.sin(from)), was(B, 0, 0), createTouch())) r0 = r; else r1 = r; }
    A.s = (r1 + 0.02) * Math.cos(from) + (A.v * Math.cos(A.psi) - B.v * Math.cos(B.psi)) * DT; A.x = (r1 + 0.02) * Math.sin(from) + (A.v * Math.sin(A.psi) - B.v * Math.sin(B.psi)) * DT;
    const flip = (q) => ({ ...q, x: -q.x, psi: -q.psi, slip: -q.slip });
    const once = (p, q, swap = false) => {
      const race = pairRig(); race.time = 1 + k * 10; race.env.time = race.time;
      const put = (id, o) => { const c = race.racers[id], a = race.aux[id]; a.s = SITE_S(race) + o.s; c.x = o.x; c.speed = o.v; a.psiV = o.psi; c.yawSlip = o.slip; race.place(id); const b = race.bodies[id]; b.s0 -= o.v * Math.cos(o.psi) * DT; b.x0 -= o.v * Math.sin(o.psi) * DT; };
      put(swap ? 1 : 0, p); put(swap ? 0 : 1, q);
      const e0 = energy(race);
      race.contacts.step(DT);
      return { race, e0, e1: energy(race), out: (swap ? [1, 0] : [0, 1]).map((id) => { const c = race.racers[id], a = race.aux[id]; return [...vel(race, id), a.s, c.x, a.spinVel, c.spinTimer * a.spinDir]; }) };
    };
    const o = once(A, B), m = once(flip(A), flip(B)), w = once(A, B, true);
    if (race0(o)) met++;
    for (const i of [0, 1]) for (let f = 0; f < 6; f++) {
      const sign = f === 0 || f === 2 ? 1 : -1;
      assert.ok(near(o.out[i][f], sign * m.out[i][f], 1e-9), `case ${k}, mirrored, car ${i} field ${f}: ${o.out[i][f]} ${m.out[i][f]}`);
      assert.ok(near(o.out[i][f], w.out[i][f], 1e-9), `case ${k}, swapped, car ${i} field ${f}: ${o.out[i][f]} ${w.out[i][f]}`);
    }
    assert.ok(o.e1 <= o.e0 * 1.0005 + 1, `case ${k}: energy ${o.e0} to ${o.e1}`);
    assert.ok(o.race.contacts.overlap(0, 1) < 1e-6, `case ${k}: ${o.race.contacts.overlap(0, 1)} m left`);
  }
  assert.ok(met > 200, `${met}`);
});
const race0 = (o) => o.race.contact[0].time === o.race.time;

test('against the rail and three abreast: nobody ends a step in another car, in an obstacle or past the rail', () => {
  const race = pairRig({ aiCount: 3 }), hi = 15 - TUNING.car.CAR_HALF, rng = mulberry32(3);
  for (let round = 0; round < 60; round++) {
    for (let id = 0; id < 4; id++) {
      const c = race.racers[id], a = race.aux[id];
      a.s = SITE_S(race) - 20 + rng() * 6; c.x = hi - id * 2.4; c.speed = 60 + 20 * rng(); a.psiV = 0.12 * rng(); a.beta = 0; a.kickX = 0; a.kickS = 0; a.spinVis = a.spinVel = 0; c.spinTimer = 0; a.spinSafe = 0; c.yawSlip = 0; c.capacitor = 100; race.place(id);
    }
    for (let k = 0; k < 30; k++) {
      race.step(createInputState());
      for (let i = 0; i < 4; i++) { assert.ok(race.racers[i].x <= hi + 0.01, `round ${round} step ${k}: car ${i} at ${race.racers[i].x}, rail ${hi}, s ${race.aux[i].s - SITE_S(race)}`); for (let j = i + 1; j < 4; j++) assert.ok(race.contacts.overlap(i, j) < 0.05, `round ${round} step ${k}: ${i} and ${j} ${race.contacts.overlap(i, j)} m`); }
    }
  }
  race.drainEvents(() => {});
});

test('heights: a car in the air passes over another; one that lands on it slides off, not through', () => {
  const race = pairRig(), [a, b] = race.racers, A = race.aux[0], Bx = race.aux[1];
  const put = (y) => { A.s = Bx.s = SITE_S(race); a.x = 0.3; b.x = 0; a.speed = b.speed = 60; A.psiV = Bx.psiV = 0; a.isAirborne = y > 0; a.y = y; a.vy = 0; A.hop = false; race.place(0); race.place(1); };
  put(2.5); race.contacts.step(DT); assert.ok(a.x === 0.3 && b.x === 0);
  put(1); const x0 = b.x - a.x; race.contacts.step(DT);
  assert.ok(Math.abs(b.x - a.x - x0) <= K.SINK_V * DT + 1e-9 && a.x > b.x);
  for (let k = 0; k < 60; k++) race.step(createInputState());
  assert.ok(race.contacts.overlap(0, 1) < 0.05);
});

test('on a road without rails a rub does not push a car off, a slam may', () => {
  const race = pairRig(), frames = race.track.frames, i0 = RIG_SITE.frame;
  const open = frames.slice(i0 - 2, i0 + 3), was = open.map((f) => f.hasRails);
  open.forEach((f) => { f.hasRails = false; });
  try {
    const kick = (psi) => { for (const [id, x, p] of [[0, 8, psi], [1, 9.85, 0]]) { const c = race.racers[id], a = race.aux[id]; a.s = SITE_S(race); c.x = x; c.speed = 80; a.psiV = p; a.kickX = 0; c.yawSlip = 0; race.place(id); } race.racers[0].x += 0.2; race.contacts.step(DT); return race.aux[1].kickX; };
    const soft = kick(0.06), hard = kick(0.15);
    assert.ok(soft > 0 && soft < 1.2 && hard > 4, `${soft} ${hard}`);
  } finally { open.forEach((f, k) => { f.hasRails = was[k]; }); }
});

test('a spin takes SPIN_TIME, nobody drives meanwhile, and the car cannot be spun again at once', () => {
  const r = meet({ vA: 84, dx: 2.4, ds: 3.4, psiA: 0.17, secs: 0.3 }), race = r.race, c = race.racers[1];
  assert.ok(c.spinTimer > 0.8 && c.throttle === 0);
  let turned = 0, prev = c.yawSlip, t = 0; const v0 = c.speed;
  race.aux[0].s -= 300; race.place(0);                                // the other car is gone
  while (c.spinTimer > 0) { race.step(createInputState()); let d = c.yawSlip - prev; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI)); turned += d; prev = c.yawSlip; t += DT; assert.ok(Math.abs(c.roll) <= 0.2101 && Math.abs(d) < 0.12); }
  assert.ok(turned < -2 && t < I.SPIN_TIME && race.aux[1].spinSafe > I.SPIN_SAFE - 0.1, `${turned} ${t}`);
  assert.ok(v0 - c.speed > 12 && v0 - c.speed < 40, `it lost ${v0 - c.speed} m/s`);
  for (let k = 0; k < 10; k++) race.step(createInputState());
  assert.ok(c.throttle > 0, 'it drives on');
});

test('all-AI races: no car is ever inside another, every race finishes, spins stay rare', () => {
  let spins = 0, bumps = 0;
  for (const [id, seed] of [['arctic_overdrive-pro-04', 3], ['cyber_grid-pro-03', 8]]) {
    const track = buildTrack(recipeV1(id)), race = createRace(track, createRaceConfig({ laps: 2, aiCount: 7, raceSeed: seed, ghostEnabled: false }), { playerAutopilot: true });
    let deep = 0;
    while (!race.results && race.time < 400) {
      race.step(null);
      race.drainEvents((e) => { if (e.type === 'spin') spins++; if (e.type === 'bump') bumps++; });
      for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) deep = Math.max(deep, race.contacts.overlap(i, j));
    }
    assert.ok(race.results && race.racers.every((c) => c.finished) && deep < 0.05, `${id}: ${deep} m`);
  }
  assert.ok(bumps > 0 && spins <= 8, `${bumps} ${spins}`);
});
