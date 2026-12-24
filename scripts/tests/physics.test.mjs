// Car solver (plan 05 section 5.3; anchors from 07 slice 6, measured with reference/physics.mjs and run-hops.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createVehicleSpec, createRacerState, createRaceConfig, createInputState, FIXED_DT, JET_SPEC_PLACEHOLDER,
} from '../../src/contracts.js';
import { buildFrames } from '../../src/engine/spline.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { recipeV1 as getRecipe } from '../lib/synthTracks.mjs';
import { carSolver, prepTrack, sample, frameIdx, giveBoost, specGrip } from '../../src/engine/carPhysics.js';
import { prepRows } from '../../src/engine/obstacles.js';
import { prepAi, aiDrive } from '../../src/engine/ai.js';
import { createAux, createEnv } from '../../src/engine/race.js';
import { TUNING } from '../../src/engine/tuning.js';
import { circle, toTrackDef } from '../lib/synthTracks.mjs';

const DT = FIXED_DT, DEG = Math.PI / 180;

/** One car on a track, stepped like the lap harness steps it (07 section 7.3). Events carry the step they came from. */
function rig(track, { spec = {}, config = {}, minSpacing } = {}) {
  const state = createRacerState(0), aux = createAux(createVehicleSpec(spec));
  const tk = minSpacing === undefined ? prepTrack(track) : prepTrack(track, minSpacing);
  const events = [];
  let n = 0;
  const env = createEnv(track, tk, createRaceConfig(config), (type, racerId, value = 0, detail = '', otherId = -1) => {
    events.push({ type, racerId, value, detail, otherId, step: n, frame: frameIdx(tk, aux.s), speed: state.speed });
  }, [aux]);
  const r = {
    state, aux, tk, env, events,
    get n() { return n; },
    step(input) {
      aux.accelMul = (1 + (state.boostTimer > 0 ? TUNING.car.BOOST_ACCEL_BONUS : 0)) * env.config.speedScale;
      env.time = (n + 1) * DT; carSolver.step(state, input, env, DT); n++;
    },
    of: (type, detail) => events.filter((e) => e.type === type && (detail === undefined || e.detail === detail)),
  };
  return r;
}
const drive = (init = {}) => Object.assign(createInputState(), { throttle: 1 }, init);

const cache = new Map();
const synth = (key, make) => { if (!cache.has(key)) cache.set(key, make()); return cache.get(key); };
const straight = (W = 400) => synth(`straight${W}`, () => toTrackDef(buildFrames(circle(20000, 256), 0), { baseWidth: W }));
const catalogTrack = (id) => synth(id, () => buildTrack(getRecipe(id)));

test('standing start on a near-straight: 90 m/s between 5.5 s and 5.9 s, never above 100.5 m/s', () => {
  const r = rig(straight());
  let t90 = null, vMax = 0;
  for (let i = 0; i < 30 * 120; i++) {
    r.step(drive());
    if (t90 === null && r.state.speed >= 90) t90 = r.n * DT;
    vMax = Math.max(vMax, r.state.speed);
  }
  assert.ok(t90 >= 5.5 && t90 <= 5.9, `90 m/s at ${t90} s (reference 5.66)`);
  assert.ok(vMax <= 100.5, `top speed ${vMax}`);
});

test('full lock at 100 m/s on a wide pad: aLat within 2% of aG = 30.35 after 2 s', () => {
  const r = rig(straight());
  r.state.speed = 100;
  for (let i = 0; i < 240; i++) r.step(drive({ steer: 1 }));
  assert.ok(Math.abs(r.aux.aG - 30.35) < 0.01, `aG ${r.aux.aG}`);
  assert.ok(Math.abs(r.aux.aLat - 30.35) <= 0.02 * 30.35, `aLat ${r.aux.aLat} (reference 30.27)`);
});

test('drift on a wide R 600 pad: tier 1 after 0.90 s, tier 2 after 2.00 s, release pays the tier-2 boost', () => {
  const track = synth('pad600', () => toTrackDef(buildFrames(circle(600, 188), 0), { baseWidth: 400 }));
  const r = rig(track);
  const dir = Math.sign(r.tk.kL[0]);
  r.state.speed = 70;
  let start = null;
  for (let i = 0; i < 600; i++) {
    const held = start === null || (r.n - start) * DT < 2.2 - 1e-9;
    r.step(drive({ steer: dir, airBrake: held }));
    if (start === null && r.of('drift_start').length) start = r.of('drift_start')[0].step;
    if (!held) break;
  }
  const tiers = r.of('drift_tier');
  assert.equal(tiers.length, 2);
  assert.deepEqual(tiers.map((e) => e.value), [1, 2]);
  assert.ok(Math.abs((tiers[0].step - start) * DT - 0.9) <= 0.02, `tier 1 at ${(tiers[0].step - start) * DT}`);
  assert.ok(Math.abs((tiers[1].step - start) * DT - 2.0) <= 0.02, `tier 2 at ${(tiers[1].step - start) * DT}`);
  const rel = r.of('drift_release');
  assert.equal(rel.length, 1); assert.equal(rel[0].value, 2);
  const boost = r.of('boost');
  assert.equal(boost.length, 1); assert.equal(boost[0].value, 0.2); assert.equal(boost[0].detail, 'drift');
  assert.ok(Math.abs(r.state.boostTimer - (1.5 - DT)) < 1e-9 && r.state.boostPower === 0.2);
  assert.equal(r.aux.out.driftReleased, 2);
  assert.equal(r.state.driftDir, 0);
});

/**
 * Drive the novice-01 jump from 120 m before the gap at 95 m/s; `trim` uses the controller's pitch output, otherwise
 * `pitch` is held while the car is in the air.
 */
function jump(trim, spec = {}, pitch = 0) {
  const track = catalogTrack('cyber_grid-novice-01');
  const r = rig(track, { spec });
  const gapS = track.gaps[0].tStart * track.length;
  assert.ok(Math.abs(gapS - 748.5) < 1, `gap at ${gapS}`);
  r.aux.s = gapS - 120; r.state.speed = 95;
  if (trim) r.aux.ai = prepAi(r.tk, 0.78, r.aux.spec);
  const ctl = createInputState();
  let lastPitch = 0;
  for (let i = 0; i < 600 && !r.of('jump_land').length; i++) {
    const inp = drive();
    if (trim) inp.pitch = aiDrive(r.state, r.aux, r.tk, r.n * DT, { drift: false, avoid: false, others: null, padTarget: null }, ctl).pitch;
    else if (r.state.isAirborne) inp.pitch = pitch;
    r.step(inp);
    if (r.state.isAirborne) lastPitch = r.state.pitch;
  }
  return { r, land: r.of('jump_land')[0], pitchDeg: Math.abs(lastPitch) / DEG };
}

test('jump at 95 m/s on cyber_grid-novice-01: hard landing at about 20° nose-up without input', () => {
  const { r, land, pitchDeg } = jump(false);
  assert.equal(r.of('jump_launch').length, 1);
  assert.equal(land.detail, 'hard');
  assert.ok(pitchDeg >= 19 && pitchDeg <= 21, `pitch at touchdown ${pitchDeg}° (reference 19.9)`);
  assert.equal(r.aux.out.landed, 1);
  assert.equal(r.of('boost').length, 0);
});

test('jump at 95 m/s with the controller pitch trim: perfect landing and a 0.14 boost', () => {
  const { r, land, pitchDeg } = jump(true);
  assert.equal(land.detail, 'perfect');
  assert.ok(pitchDeg < 3, `pitch at touchdown ${pitchDeg}° (reference 1.6)`);
  assert.equal(r.aux.out.landed, 3);
  const boost = r.of('boost');
  assert.equal(boost.length, 1); assert.equal(boost[0].detail, 'landing');
  assert.ok(Math.abs(boost[0].value - 0.14) < 1e-12);
});

test('rail at 10°: one scrape of 6 to 10 m/s, speed loss 0.6 x impact, then the car steers away', () => {
  const r = rig(straight(30));
  r.state.speed = 80; r.state.x = 10; r.aux.psiV = 10 * DEG;
  const rail = 30 / 2 - TUNING.car.CAR_HALF;
  let before = null, after = null;
  for (let i = 0; i < 120; i++) {
    const v0 = r.state.speed, k = r.of('wall_scrape').length;
    r.step(drive());
    if (r.of('wall_scrape').length > k && before === null) { before = v0; after = r.state.speed; }
  }
  const scrapes = r.of('wall_scrape');
  assert.equal(scrapes.length, 1);
  const impact = scrapes[0].value;
  assert.ok(impact >= 6 && impact <= 10, `impact ${impact} (reference 7.8)`);
  assert.ok(Math.abs(after - (before - 0.6 * impact)) <= 1, `speed ${before} -> ${after}`);
  for (let i = 0; i < 180; i++) r.step(drive({ steer: -1 }));
  assert.ok(rail - r.state.x > 5, `x ${r.state.x} is ${rail - r.state.x} m from the rail`);
});

// ------------------------------------------------------------------------------------------------ crest hops (run-hops.mjs)
const hyper = () => catalogTrack('arctic_overdrive-hyper-01');
function hops(chunkId, before, v0, seconds, { config = {}, spec = {}, onStep } = {}) {
  const track = hyper(), c = track.chunks.find((k) => k.chunkId === chunkId && !k.isReturn);
  const r = rig(track, { config, spec });
  r.aux.s = c.tStart * track.length - before; r.state.speed = v0; r.state.x = 0;
  const out = []; let cur = null, launches = 0;
  for (let i = 0; i < Math.round(seconds * 120); i++) {
    const k = r.events.length;
    r.step(onStep ? onStep(r) : drive());
    for (const e of r.events.slice(k)) {
      if (e.type === 'jump_launch') { launches++; if (e.detail === 'crest') { assert.equal(cur, null, 'two launches without a landing'); cur = { tOff: e.step * DT, frame: e.frame, vOff: e.speed, apex: 0, value: e.value }; } }
      if (e.type === 'jump_land' && e.detail === 'hop' && cur) {
        out.push({ ...cur, air: (e.step + 1) * DT - cur.tOff, impact: e.value, landed: r.aux.out.landed });
        cur = null;
      }
    }
    if (cur) cur.apex = Math.max(cur.apex, r.state.y);
  }
  return { r, hops: out, launches, lands: r.of('jump_land').length };
}
const near = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} vs ${b}`);

test('crest hop over the dive at 95 m/s: one hop, the reference lift-off, flight and landing', () => {
  const { r, hops: h } = hops('vertical_dive_drop', 100, 95, 4);
  assert.equal(h.length, 1);
  assert.equal(h[0].value, 0); assert.equal(h[0].frame, 453);
  near(h[0].tOff, 0.975, 0.02, 'lift-off time'); near(h[0].vOff, 96.97, 0.3, 'lift-off speed');
  near(h[0].air, 0.833, 0.02, 'air time'); near(h[0].impact, 7.50, 0.3, 'impact'); near(h[0].apex, 1.298, 0.03, 'apex');
  assert.equal(h[0].landed, 4);
  assert.equal(r.of('boost').length, 0);
});

test('crest hop over the dive from 40 m/s, with crestHops off, and with magDownforce 80', () => {
  const slow = hops('vertical_dive_drop', 100, 40, 5).hops;
  assert.equal(slow.length, 1); assert.equal(slow[0].frame, 454);
  near(slow[0].vOff, 71.18, 0.3, 'lift-off speed'); near(slow[0].air, 0.817, 0.02, 'air'); near(slow[0].apex, 1.205, 0.03, 'apex');
  const off = hops('vertical_dive_drop', 100, 95, 4, { config: { crestHops: false } });
  assert.equal(off.launches, 0); assert.equal(off.lands, 0);
  const mag = hops('vertical_dive_drop', 100, 95, 4, { spec: { magDownforce: 80 } }).hops;
  assert.equal(mag.length, 1); assert.equal(mag[0].frame, 454);
  near(mag[0].air, 0.850, 0.02, 'air'); near(mag[0].apex, 1.376, 0.03, 'apex');
});

test('crest hops over the wave: two at 95 m/s, one (the second crest) at 70 m/s', () => {
  const fast = hops('wave_undulation', 50, 95, 5).hops;
  assert.deepEqual(fast.map((x) => x.frame), [187, 205]);
  for (const [x, apex, impact] of [[fast[0], 0.822, 5.99], [fast[1], 0.831, 5.98]]) {
    near(x.air, 0.700, 0.02, 'air'); near(x.apex, apex, 0.03, 'apex'); near(x.impact, impact, 0.3, 'impact');
  }
  const slow = hops('wave_undulation', 50, 70, 5).hops;
  assert.equal(slow.length, 1); assert.equal(slow[0].frame, 205);
  near(slow[0].vOff, 94.14, 0.3, 'lift-off speed'); near(slow[0].air, 0.667, 0.02, 'air'); near(slow[0].apex, 0.727, 0.03, 'apex');
});

test('hopOk: 655 frames at the default spacing, 647 at 202.5 m', () => {
  const count = (tk) => tk.hopOk.reduce((a, b) => a + b, 0);
  assert.equal(count(prepTrack(hyper())), 655);
  assert.equal(count(prepTrack(hyper(), 202.5)), 647);
});

test('a drift active at a crest lift-off is paid out in the same step', () => {
  const { r } = hops('vertical_dive_drop', 100, 95, 1.2, {
    onStep: (rr) => {
      if (rr.n === 90) { rr.state.driftDir = 1; rr.state.driftCharge = 0.95; rr.state.driftTier = 1; }
      return drive({ steer: -1, airBrake: rr.n >= 90 });
    },
  });
  const launch = r.of('jump_launch', 'crest');
  assert.equal(launch.length, 1);
  const rel = r.of('drift_release').filter((e) => e.step === launch[0].step);
  assert.equal(rel.length, 1); assert.equal(rel[0].value, 1);
  const boost = r.of('boost').filter((e) => e.step === launch[0].step);
  assert.equal(boost.length, 1); assert.equal(boost[0].value, 0.12); assert.equal(boost[0].detail, 'drift');
});

// ------------------------------------------------------------------------------------------------ plumbing
test('prepTrack: gapOf and padOf agree with the frames on the tour tracks', () => {
  for (const id of ['cyber_grid-novice-01', 'cyber_grid-pro-04', 'arctic_overdrive-hyper-01']) {
    const track = catalogTrack(id), tk = prepTrack(track);
    for (let i = 0; i < tk.N; i++) {
      assert.equal(tk.gapOf[i] >= 0, track.frames[i].isGap, `${id} gap frame ${i}`);
      assert.equal(tk.padOf[i] >= 0, track.frames[i].padType !== 'none', `${id} pad frame ${i}`);
      if (tk.padOf[i] >= 0) assert.equal(track.pads[tk.padOf[i]].type, track.frames[i].padType);
    }
    assert.equal(tk.rows.length, prepRows(track).length);       // every planned row the race rules pass
    assert.ok(tk.rows.length <= new Set(track.obstacles.map((o) => o.t)).size);
  }
});

test('sample interpolates and wraps in both directions', () => {
  const a = new Float64Array([0, 10, 20, 30]);
  assert.equal(sample(a, 1.5), 15);
  assert.equal(sample(a, 3.5), 15);    // between 30 and 0
  assert.equal(sample(a, -0.5), 15);   // between 30 and 0
  assert.equal(sample(a, 5), 10);
});

test('giveBoost: timed boosts never add up, the larger remaining impulse wins', () => {
  const ev = []; const env = { emit: (...a) => ev.push(a) };
  const s = createRacerState(3);
  giveBoost(s, env, 0.2, 1.5, 'drift');
  giveBoost(s, env, 0.25, 1.2, 'pad');            // 0.30 equals 0.30: no replacement
  assert.equal(s.boostPower, 0.2);
  s.boostTimer = 0.5;
  giveBoost(s, env, 0.14, 0.8, 'landing');        // 0.112 > 0.1
  assert.equal(s.boostPower, 0.14); assert.equal(s.boostTimer, 0.8);
  assert.deepEqual(ev, [['boost', 3, 0.2, 'drift', -1], ['boost', 3, 0.14, 'landing', -1]]);
});

test('the car solver throws for a jet spec', () => {
  const track = straight();
  const tk = prepTrack(track), aux = createAux(createVehicleSpec(JET_SPEC_PLACEHOLDER));
  const env = createEnv(track, tk, createRaceConfig(), () => {}, [aux]);
  assert.throws(() => carSolver.step(createRacerState(0), createInputState(), env, DT), /not a car/);
  assert.equal(carSolver.type, 'car');
});

test('aux.out is reset at the top of every step and the public state is written', () => {
  const r = rig(straight());
  r.aux.out.landed = 3; r.aux.out.wrecked = true; r.aux.out.wallImpact = 5; r.aux.out.driftReleased = 2;
  r.state.speed = 50;
  r.step(drive({ steer: 0.5 }));
  assert.deepEqual(r.aux.out, { driftReleased: -1, landed: 0, wallImpact: 0, wrecked: false });
  assert.ok(r.state.t > 0 && r.state.t < 1e-3);
  assert.equal(r.state.throttle, 1);
  assert.ok(r.state.steer > 0 && r.state.steer <= 12 * DT);
  assert.equal(r.state.vx, r.state.speed * Math.sin(r.aux.psiV));
  assert.equal(r.state.yawSlip, r.aux.beta + r.aux.driftVis);
  assert.equal(r.aux.lastGroundS, r.aux.s);
});

// ------------------------------------------------------------------------------------------------ contract set 4
test('specGrip: exactly 1 for neutral fields; highSpeedGrip fades in from 60 to 100 m/s, bankedGrip with 1 - nY', () => {
  const sp = (init) => createVehicleSpec(init);
  for (const v of [0, 59, 60, 80, 100, 140]) for (const nY of [1, 0.7, 0, -1]) assert.equal(specGrip(sp(), v, nY), 1);
  const hs = sp({ highSpeedGrip: 0.9 });
  assert.equal(specGrip(hs, 60, 1), 1);
  assert.ok(Math.abs(specGrip(hs, 80, 1) - 0.95) < 1e-12);
  assert.ok(Math.abs(specGrip(hs, 100, 1) - 0.9) < 1e-12);
  assert.ok(Math.abs(specGrip(hs, 150, 1) - 0.9) < 1e-12, 'no further change above 100 m/s');
  const bk = sp({ bankedGrip: 1.28 });
  assert.equal(specGrip(bk, 100, 1), 1);
  assert.ok(Math.abs(specGrip(bk, 100, 0.5) - 1.14) < 1e-12);
  assert.ok(Math.abs(specGrip(bk, 100, 0) - 1.28) < 1e-12);
  assert.ok(Math.abs(specGrip(bk, 100, -1) - 1.28) < 1e-12, 'a ceiling counts as a wall');
  assert.ok(Math.abs(specGrip(sp({ highSpeedGrip: 0.9, bankedGrip: 1.28 }), 100, 0) - 0.9 * 1.28) < 1e-12);
});

test('highSpeedGrip scales the available grip of the solver, by speed at speedScale 1', () => {
  const at = (speed, spec, config) => { const r = rig(straight(), { spec, config }); r.state.speed = speed; r.step(drive({ steer: 1 })); return r.aux.aG; };
  assert.ok(Math.abs(at(100, { highSpeedGrip: 0.9 }) / at(100, {}) - 0.9) < 1e-12);
  assert.equal(at(60, { highSpeedGrip: 0.9 }), at(60, {}));
  assert.ok(Math.abs(at(80, { highSpeedGrip: 0.9 }) / at(80, {}) - 0.95) < 1e-12);
  // at speedScale 1.25 the fade runs from 75 to 125 m/s
  assert.equal(at(75, { highSpeedGrip: 0.9 }, { speedScale: 1.25 }), at(75, {}, { speedScale: 1.25 }));
  assert.ok(Math.abs(at(125, { highSpeedGrip: 0.9 }, { speedScale: 1.25 }) / at(125, {}, { speedScale: 1.25 }) - 0.9) < 1e-12);
});

test('driftScrub scales the speed a drift scrubs off', () => {
  const track = synth('pad600', () => toTrackDef(buildFrames(circle(600, 188), 0), { baseWidth: 400 }));
  const lost = (driftScrub) => {
    const r = rig(track, { spec: { driftScrub } }), dir = Math.sign(r.tk.kL[0]);
    r.state.speed = 70;
    for (let i = 0; i < 240; i++) r.step(drive({ steer: dir, airBrake: true, throttle: 0 }));
    assert.equal(r.of('drift_start').length, 1);
    return 70 - r.state.speed;
  };
  const base = lost(1), less = lost(0.8), more = lost(1.2);
  assert.ok(less < base && base < more, `${less} < ${base} < ${more}`);
  assert.ok(base - less > 0.5 && more - base > 0.5, `2 s of drift lose ${less.toFixed(2)}, ${base.toFixed(2)}, ${more.toFixed(2)} m/s`);
});

test('landingStability scales both landing windows', () => {
  // no input lands 19.9 degrees nose-up: hard for the default car, clean inside a window of 18 x 1.15 = 20.7 degrees
  const { r, land } = jump(false, { landingStability: 1.15 });
  assert.equal(land.detail, 'clean');
  assert.equal(r.aux.out.landed, 2);
  const boost = r.of('boost');
  assert.equal(boost.length, 1); assert.equal(boost[0].detail, 'landing');
  assert.ok(boost[0].value >= 0.07 && boost[0].value < 0.08, `boost ${boost[0].value} (the weak end of the clean window)`);
  assert.equal(jump(false, { landingStability: 0.9 }).land.detail, 'hard');
  // a steady nose-down input of 0.33 lands at about 8.7 degrees: clean for the default car, perfect once the perfect
  // window is 12 degrees, and at the weak end of clean when the windows are 3 and 9 degrees
  const mid = (landingStability) => jump(false, { landingStability }, -0.33);
  const std = mid(1), wide = mid(2), narrow = mid(0.5);
  assert.equal(std.land.detail, 'clean');
  assert.ok(std.pitchDeg > 7 && std.pitchDeg < 10, `pitch at touchdown ${std.pitchDeg} (reference 8.6)`);
  assert.equal(wide.land.detail, 'perfect');
  assert.ok(Math.abs(wide.r.of('boost')[0].value - 0.14) < 1e-12);
  assert.equal(narrow.land.detail, 'clean');
  assert.ok(narrow.r.of('boost')[0].value < 0.08 && narrow.r.of('boost')[0].value < std.r.of('boost')[0].value);
});

test('landingBoost scales the boost of a clean or perfect landing', () => {
  const boost = jump(true, { landingBoost: 1.4 }).r.of('boost');
  assert.equal(boost.length, 1);
  assert.ok(Math.abs(boost[0].value - 0.14 * 1.4) < 1e-12, `boost ${boost[0].value}`);
  assert.equal(jump(false, { landingBoost: 1.4 }).r.of('boost').length, 0, 'a hard landing still gives none');
});

test('a spec without the optional fields drives exactly like the default car', () => {
  const old = {}; for (const k of Object.keys(createVehicleSpec())) if (!['highSpeedGrip', 'bankedGrip', 'landingStability', 'landingBoost', 'driftScrub', 'siphonGain', 'padRecharge'].includes(k)) old[k] = createVehicleSpec()[k];
  const run = (spec) => {
    const track = catalogTrack('cyber_grid-novice-01');
    const state = createRacerState(0), aux = createAux(spec), tk = prepTrack(track);
    const env = createEnv(track, tk, createRaceConfig(), () => {}, [aux]);
    aux.ai = prepAi(tk, 0.78, spec);
    aux.s = 0; state.speed = 60;
    const ctl = createInputState(), trace = [];
    for (let i = 0; i < 2400; i++) {
      aiDrive(state, aux, tk, i * DT, { drift: true, avoid: false, others: null, padTarget: null }, ctl);
      aux.accelMul = 1; env.time = (i + 1) * DT; carSolver.step(state, ctl, env, DT);
      if (i % 120 === 0) trace.push(state.t, state.x, state.speed, state.pitch);
    }
    return trace;
  };
  assert.deepEqual(run(old), run(createVehicleSpec()));
});
