// Flow, Capacitor, Overdrive, Limp Mode, pads, slipstream and the start launch (plan 05 section 5.4, 07 slice 7).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVehicleSpec, createRacerState, createRaceConfig, createInputState, FIXED_DT } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { prepTrack } from '../../src/engine/carPhysics.js';
import { createAux, createEnv } from '../../src/engine/race.js';
import { pre, post, slipstream, addFlow, resetFlow, launchRev, launchGrade, applyLaunch } from '../../src/engine/flowEnergy.js';

const DT = FIXED_DT;
let track = null;
const novice = () => (track ??= buildTrack(getRecipe('cyber_grid-novice-01')));

/** n racers on a real track; the solver never runs, so tests drive state by hand. specs[i] overrides fields of racer i's spec. */
function rig(n = 1, config = {}, specs = []) {
  const tr = novice(), tk = prepTrack(tr);
  const racers = [], aux = [], events = [];
  for (let i = 0; i < n; i++) { racers.push(createRacerState(i)); aux.push(createAux(createVehicleSpec(specs[i]))); }
  const env = createEnv(tr, tk, createRaceConfig(config), (type, racerId, value = 0, detail = '', otherId = -1) => events.push({ type, racerId, value, detail, otherId }), aux);
  // somewhere plain: mid-lap, no pad
  for (let i = 0; i < n; i++) aux[i].s = 200;
  return { tr, tk, racers, aux, env, events, of: (type) => events.filter((e) => e.type === type) };
}
/** pre, then `fn` in place of the solver (aux.out reset first, as the solver does), then post. */
const tick = (r, i, input, fn) => {
  const a = r.aux[i];
  pre(r.racers[i], a, input, r.env, DT);
  a.out.driftReleased = -1; a.out.landed = 0; a.out.wallImpact = 0; a.out.wrecked = false;
  if (fn) fn();
  post(r.racers[i], a, input, r.env, DT);
};

test('Overdrive from a full Capacitor empties it in 6.25 s; Limp Mode lasts 2.5 s and ends at 25', () => {
  const r = rig(), s = r.racers[0], inp = Object.assign(createInputState(), { overdrive: true });
  let n = 0;
  while (!s.isLimpMode && n < 2000) { tick(r, 0, inp); n++; }
  assert.ok(Math.abs(n * DT - 6.25) <= 0.05, `empty after ${n * DT} s`);
  assert.equal(r.of('overdrive_on').length, 1); assert.equal(r.of('overdrive_off').length, 1); assert.equal(r.of('limp_enter').length, 1);
  assert.equal(s.isOverdrive, false); assert.equal(s.capacitor, 0);
  let m = 0;
  while (s.isLimpMode && m < 2000) { tick(r, 0, inp); m++; }
  assert.ok(Math.abs(m * DT - 2.5) <= DT + 1e-9, `limp for ${m * DT} s`);
  assert.equal(r.of('limp_exit').length, 1);
  assert.ok(Math.abs(s.capacitor - 25 - 2.5 * DT) < 1e-9, `capacitor ${s.capacitor}`);   // raised to 25, then one step of recharge
  // the key is still held: Overdrive stays off until it is released and pressed again
  for (let k = 0; k < 120; k++) tick(r, 0, inp);
  assert.equal(s.isOverdrive, false);
  tick(r, 0, createInputState());
  tick(r, 0, inp);
  assert.equal(s.isOverdrive, true);
  assert.equal(r.of('overdrive_on').length, 2);
});

test('Overdrive needs 5 to start and stays off during an EMP', () => {
  const r = rig(), s = r.racers[0], inp = Object.assign(createInputState(), { overdrive: true });
  s.capacitor = 4.9; tick(r, 0, inp); assert.equal(s.isOverdrive, false);
  tick(r, 0, createInputState()); s.capacitor = 50; s.empTimer = 1; tick(r, 0, inp); assert.equal(s.isOverdrive, false);
});

test('Flow: three unit-weight events raise the multiplier by one; caps at 5', () => {
  const r = rig(), s = r.racers[0], a = r.aux[0];
  addFlow(s, a, r.env, 1); addFlow(s, a, r.env, 1);
  assert.equal(s.flowMultiplier, 1);
  addFlow(s, a, r.env, 1);
  assert.equal(s.flowMultiplier, 2); assert.ok(Math.abs(s.flowProgress - 0.02) < 1e-12);
  assert.deepEqual(r.of('flow_up').map((e) => e.value), [2]);
  for (let k = 0; k < 40; k++) addFlow(s, a, r.env, 1);
  assert.equal(s.flowMultiplier, 5); assert.ok(s.flowProgress <= 1);
  resetFlow(s, r.env); assert.equal(s.flowMultiplier, 1); assert.equal(s.flowProgress, 0);
  resetFlow(s, r.env); assert.equal(r.of('flow_reset').length, 1);
});

test('Flow resets after 80 ms on a rail or a 4 m/s impact, not before', () => {
  const r = rig(), s = r.racers[0], a = r.aux[0], inp = createInputState();
  s.flowMultiplier = 3;
  for (let k = 0; k < 9; k++) tick(r, 0, inp, () => { s.isScraping = true; });
  assert.equal(s.flowMultiplier, 3, 'after 75 ms');
  tick(r, 0, inp, () => { s.isScraping = true; });
  assert.equal(s.flowMultiplier, 1, 'after 83 ms');
  s.flowMultiplier = 3;
  tick(r, 0, inp, () => { s.isScraping = false; a.out.wallImpact = 3.9; });
  assert.equal(s.flowMultiplier, 3);
  tick(r, 0, inp, () => { a.out.wallImpact = 4; });
  assert.equal(s.flowMultiplier, 1);
});

test('solver outcomes feed Flow and the Capacitor: drift releases, landings, hops', () => {
  const r = rig(), s = r.racers[0], a = r.aux[0], inp = createInputState();
  const gain = a.spec.flowComboGain;
  tick(r, 0, inp, () => { a.out.driftReleased = 2; });
  assert.ok(Math.abs(s.flowProgress - 1.6 * gain) < 1e-12 && s.flowMultiplier === 1);
  s.flowProgress = 0;
  tick(r, 0, inp, () => { a.out.driftReleased = 1; }); assert.ok(Math.abs(s.flowProgress - gain) < 1e-12);
  s.flowProgress = 0;
  tick(r, 0, inp, () => { a.out.landed = 2; }); assert.ok(Math.abs(s.flowProgress - 1.2 * gain) < 1e-12);
  s.flowProgress = 0;
  tick(r, 0, inp, () => { a.out.landed = 3; }); assert.ok(Math.abs(s.flowProgress - 1.6 * gain) < 1e-12);
  s.flowMultiplier = 1; s.flowProgress = 0;
  tick(r, 0, inp, () => { a.out.landed = 4; a.hopTime = 0.39; }); assert.equal(s.flowProgress, 0);
  tick(r, 0, inp, () => { a.out.landed = 4; a.hopTime = 0.4; }); assert.ok(Math.abs(s.flowProgress - 0.4 * gain) < 1e-12);
  s.capacitor = 50;
  tick(r, 0, inp, () => { a.out.landed = 1; }); assert.ok(Math.abs(s.capacitor - (44 + 2.5 * DT)) < 1e-9);
});

test('pads: a recharge pad adds 30 per second while on it, a weapon pad in Speed mode adds 12 once, a boost pad boosts once', () => {
  const r = rig(), s = r.racers[0], a = r.aux[0], inp = createInputState(), tr = r.tr, N = tr.frames.length;
  const place = (type) => {
    const p = tr.pads.find((q) => q.type === type);
    assert.ok(p, `the track has a ${type} pad`);
    a.s = Math.ceil(p.tStart * N - 1e-9) * r.tk.ds + 0.01; s.x = p.x; a.padId = -1;
    return p;
  };
  const steps = (k, fn) => { for (let i = 0; i < k; i++) tick(r, 0, inp, fn); };
  place('recharge'); s.capacitor = 10;
  steps(60);
  assert.ok(Math.abs(s.capacitor - (10 + 30 * 0.5 + 2.5 * 0.5)) < 1e-9, `capacitor ${s.capacitor}`);
  assert.equal(r.of('pad').filter((e) => e.detail === 'recharge').length, 1);
  place('weapon'); s.capacitor = 10;
  steps(10);
  assert.ok(Math.abs(s.capacitor - (10 + 12 + 2.5 * 10 * DT)) < 1e-9, `capacitor ${s.capacitor}`);
  assert.equal(r.of('pad').filter((e) => e.detail === 'weapon').length, 1);
  place('boost');
  steps(10);
  assert.equal(r.of('pad').filter((e) => e.detail === 'boost').length, 1);
  assert.deepEqual(r.of('boost').map((e) => [e.value, e.detail]), [[0.25, 'pad']]);
  // a car in a ramp jump takes no pad; a car in a crest hop does
  place('boost'); s.boostTimer = 0; s.boostPower = 0; s.isAirborne = true; a.hop = false;
  steps(1); assert.equal(r.of('pad').filter((e) => e.detail === 'boost').length, 1);
  a.hop = true; steps(1); assert.equal(r.of('pad').filter((e) => e.detail === 'boost').length, 2);
  // a finished racer takes none
  place('boost'); s.isAirborne = false; a.hop = false; s.finished = true; steps(1);
  assert.equal(r.of('pad').filter((e) => e.detail === 'boost').length, 2);
});

test('slipstream: draft builds, trickles charge, siphons the leader down to 5 at most, slingshot on pulling out', () => {
  const r = rig(2), [c, o] = r.racers, [ca, oa] = r.aux;
  c.speed = 80; o.speed = 80; ca.s = 300; oa.s = 320; c.x = 0; o.x = 1;
  c.capacitor = 50; o.capacitor = 5.004;
  for (let k = 0; k < 120; k++) slipstream(r.racers, r.aux, r.env, DT);
  assert.equal(c.slipstream, 1); assert.equal(o.slipstream, 0);
  assert.ok(Math.abs(c.capacitor - 53) < 1e-9); assert.equal(o.capacitor, 5);
  assert.deepEqual(r.of('slipstream').map((e) => [e.racerId, e.value, e.otherId]), [[0, 1, 1]]);
  assert.equal(ca.slingshotArmed, true);
  c.x = 4;                                         // pull out of the tow
  slipstream(r.racers, r.aux, r.env, DT);
  assert.deepEqual(r.of('boost').map((e) => [e.racerId, e.value, e.detail]), [[0, 0.08, 'slingshot']]);
  assert.equal(ca.slingshotArmed, false);
  for (let k = 0; k < 60; k++) slipstream(r.racers, r.aux, r.env, DT);
  assert.equal(c.slipstream, 0);
  assert.deepEqual(r.of('slipstream').map((e) => e.value), [1, 0]);
  // too slow, or in a ramp jump: no draft
  c.x = 0; c.speed = 39; slipstream(r.racers, r.aux, r.env, DT); assert.equal(c.slipstream, 0);
  c.speed = 80; c.isAirborne = true; slipstream(r.racers, r.aux, r.env, DT); assert.equal(c.slipstream, 0);
  ca.hop = true; slipstream(r.racers, r.aux, r.env, DT); assert.ok(c.slipstream > 0, 'a crest hop keeps the tow');
});

test('slingshot: one for each pull out of the tow, and one at a time at its edge', () => {
  const r = rig(2), [c, o] = r.racers, [ca, oa] = r.aux;
  c.speed = 80; o.speed = 80; ca.s = 300; oa.s = 320; o.x = 0;
  // the solver counts the boost down (carPhysics.js); this rig has no solver
  const run = (steps, x) => { for (let k = 0; k < steps; k++) {
    c.x = x(k); slipstream(r.racers, r.aux, r.env, DT);
    if (c.boostTimer > 0) { c.boostTimer -= DT; if (c.boostTimer <= 0) { c.boostTimer = 0; c.boostPower = 0; } }
  } };
  run(120, () => 0); run(240, () => 3);
  assert.equal(c.slipstream, 0); assert.equal(r.of('boost').length, 1, 'what is left of the tow does not fire it again');
  run(120, () => 0); run(96, (k) => (k % 4 < 2 ? 3 : 0));              // in and out of the edge for 0.8 s
  assert.equal(r.of('boost').length, 2);
  run(60, () => 0); run(1, () => 3); assert.equal(r.of('boost').length, 3, 'a stay in the tow earns the next');
  // a stronger boost that is running does not stop the tow from arming it
  run(200, () => 0); c.boostPower = 0.25; c.boostTimer = 1.2; ca.slingshotArmed = false;
  run(1, () => 0); assert.equal(ca.slingshotArmed, true);
});

test('start launch: 0.80 s of throttle before GO is perfect, 0.60 s good, the whole countdown stalls, none is none', () => {
  const rev = (secs) => {
    const s = createRacerState(0), on = Object.assign(createInputState(), { throttle: 1 }), off = createInputState();
    const total = 360, held = Math.round(secs * 120);
    for (let k = 0; k < total; k++) launchRev(s, k >= total - held ? on : off, DT);
    return s.launchRev;
  };
  assert.ok(Math.abs(rev(0.8) - 0.72) < 1e-9); assert.equal(launchGrade(rev(0.8)), 'perfect');
  assert.ok(Math.abs(rev(0.6) - 0.54) < 1e-9); assert.equal(launchGrade(rev(0.6)), 'good');
  assert.equal(rev(3), 1.3); assert.equal(launchGrade(rev(3)), 'stall');
  assert.equal(rev(0), 0); assert.equal(launchGrade(0), 'none');
  assert.equal(launchGrade(0.9), 'good');
  // effects
  const r = rig(), s = r.racers[0], a = r.aux[0];
  applyLaunch(s, a, r.env, 'perfect');
  assert.equal(s.boostPower, 0.22); assert.equal(s.boostTimer, 1.6); assert.ok(s.flowProgress > 0);
  applyLaunch(s, a, r.env, 'stall');
  assert.equal(a.stallTimer, 0.6);
  pre(s, a, Object.assign(createInputState(), { throttle: 1 }), r.env, DT);
  assert.equal(a.throttleLock, true);
  assert.deepEqual(r.of('launch_result').map((e) => [e.value, e.detail]), [[0.22, 'perfect'], [0, 'stall']]);
  assert.equal(s.launchRev, 0);
});

test('pre computes the solver modifiers', () => {
  const r = rig(1, { speedScale: 1.25 }), s = r.racers[0], a = r.aux[0];
  s.flowMultiplier = 5; s.slipstream = 0.5; s.boostTimer = 1; s.stunTimer = 1; s.isLimpMode = true; s.limpTimer = 2;
  pre(s, a, createInputState(), r.env, DT);
  assert.ok(Math.abs(a.speedBonus - (0.1 + 0.03)) < 1e-12);
  assert.equal(a.accelMul, 1.6 * 1.25); assert.equal(a.gripMul, 0.7); assert.equal(a.steerMul, 0.4); assert.equal(a.throttleLock, false);
});

// ------------------------------------------------------------------------------------------------ contract set 4
test('padRecharge scales the charge of a recharge pad and of a weapon pad in Speed mode', () => {
  const r = rig(1, {}, [{ padRecharge: 1.2 }]), s = r.racers[0], a = r.aux[0], inp = createInputState(), tr = r.tr, N = tr.frames.length;
  const place = (type) => { const p = tr.pads.find((q) => q.type === type); a.s = Math.ceil(p.tStart * N - 1e-9) * r.tk.ds + 0.01; s.x = p.x; a.padId = -1; };
  place('recharge'); s.capacitor = 10;
  for (let i = 0; i < 60; i++) tick(r, 0, inp);
  assert.ok(Math.abs(s.capacitor - (10 + 30 * 1.2 * 0.5 + 2.5 * 0.5)) < 1e-9, `capacitor ${s.capacitor}`);
  place('weapon'); s.capacitor = 10;
  for (let i = 0; i < 10; i++) tick(r, 0, inp);
  assert.ok(Math.abs(s.capacitor - (10 + 12 * 1.2 + 2.5 * 10 * DT)) < 1e-9, `capacitor ${s.capacitor}`);
});

test('siphonGain scales what the drafting car gains; the leader loses what it always lost', () => {
  const run = (siphonGain) => {
    const r = rig(2, {}, [{ siphonGain }]), [c, o] = r.racers, [ca, oa] = r.aux;
    c.speed = 80; o.speed = 80; ca.s = 300; oa.s = 320; c.x = 0; o.x = 1;
    c.capacitor = 50; o.capacitor = 60;
    for (let k = 0; k < 120; k++) slipstream(r.racers, r.aux, r.env, DT);
    return [c.capacitor, o.capacitor];
  };
  const [gain, lead] = run(2.2), [gain1, lead1] = run(1), [gain0] = run(0);
  assert.ok(Math.abs(gain - (50 + 3 * 2.2)) < 1e-9, `drafting car ${gain}`);
  assert.ok(Math.abs(gain1 - 53) < 1e-9);
  assert.equal(gain0, 50);
  assert.equal(lead, lead1);
  assert.ok(Math.abs(lead - 59) < 1e-9, `leader ${lead}`);
});
