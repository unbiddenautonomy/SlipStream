// Jets (Stage 4): contract set 5, the flight corridor, the jet solver, the barrel roll, rings and aerial hazards,
// weapons in a jet race, and the race rules for vehicle classes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTRACT_VERSION, RACE_EVENTS, JET_CHUNK_IDS, AERIAL_KINDS, JET_DIMENSIONS, DEFAULT_JET_SPEC, VEHICLE_CAPABILITIES, FIXED_DT,
  createJetSpec, createVehicleSpec, racerHeading, validateVehicleSpec, createInputState, createRacerState, createRaceConfig, validateTrackRecipe,
} from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { recipeV1 } from '../lib/synthTracks.mjs';
import { prepTrack, carSolver } from '../../src/engine/carPhysics.js';
import { createRace } from '../../src/engine/race.js';
import { deckHeight, canopy, prepJet, jetToWorld, jetSolver, brakeAhead } from '../../src/engine/jetPhysics.js';
import { JE, aerialBox, jetHazardHit, jetRowHit } from '../../src/engine/jetElements.js';
import { planJetElements, validateJetElements } from '../../src/engine/jetPacing.js';
import { GATE, initGate, nextGateOf, validateGates } from '../../src/engine/jetGates.js';
import { buildJetCatalog, buildJetCourse } from '../../src/tracks/jetCourses.js';
import { jetAim, seekerTarget, fire, step as combatStep } from '../../src/engine/combat.js';
import { TUNING } from '../../src/engine/tuning.js';
import { mulberry32 } from '../../src/engine/prng.js';
import { packFlags, flagsRoll, ghostRecord } from '../../src/engine/ghost.js';
import { recordKey, trackKey } from '../../src/tracks/catalog.js';
import { runRace } from '../lib/raceHarness.mjs';

const DT = FIXED_DT, J = TUNING.jet, DEG = Math.PI / 180;
const cache = new Map();
const catalogTrack = (id) => { if (!cache.has(id)) cache.set(id, buildTrack(recipeV1(id))); return cache.get(id); };
const novice = () => catalogTrack('cyber_grid-novice-01');
const jetRace = (track, cfg = {}, opts = {}) => createRace(track, createRaceConfig({ laps: 3, aiCount: 0, raceSeed: 1, ghostEnabled: false, playerSpec: createJetSpec(), ...cfg }), opts);
/** Step to GO, then `seconds` more with the input `fn(race, input)` writes; collects every event. */
function fly(race, seconds, fn, events = []) {
  const inp = createInputState();
  while (race.time < -1.5 * DT) race.step(null);
  const end = Math.max(race.time, 0) + seconds;
  while (race.time < end && !race.results) { Object.assign(inp, createInputState()); if (fn) fn(race, inp); race.step(inp); race.drainEvents((e) => events.push(e)); }
  return events;
}
const count = (events, type, detail) => events.filter((e) => e.type === type && (detail === undefined || e.detail === detail)).length;

// ------------------------------------------------------------------------------------------------ contract set 5
test('contract set 5: version 4, four appended events, the jet spec, jet chunks and aerial kinds', () => {
  assert.equal(CONTRACT_VERSION, 14);                                  // 7 since contract set 8 (car customization)
  assert.deepEqual(Object.values(RACE_EVENTS).slice(31, 35), ['barrel_roll', 'deflect', 'ring', 'boundary']);
  assert.deepEqual(JET_CHUNK_IDS, ['abyss_canyon_slalom', 'vertical_reactor_shaft', 'inverted_sky_rings', 'orbital_debris_field', 'twin_helix_weave', 'atmosphere_reentry_dive']);
  assert.deepEqual(AERIAL_KINDS, ['sky_net', 'drone_curtain', 'debris_block', 'shutter']);
  assert.equal(JET_DIMENSIONS.length, 5.4);
  assert.equal(DEFAULT_JET_SPEC.type, 'jet');
  assert.deepEqual(validateVehicleSpec(DEFAULT_JET_SPEC), []);
  assert.equal(DEFAULT_JET_SPEC.wallScrapeDrain, 18);
  assert.equal(createJetSpec({ topSpeed: 120 }).topSpeed, 120);
  assert.equal(VEHICLE_CAPABILITIES.car.barrelRoll, false);
  assert.equal(VEHICLE_CAPABILITIES.jet.barrelRoll, true);
  assert.equal(createInputState().roll, 0);
  const st = createRacerState(0);
  assert.deepEqual([st.barrelTimer, st.barrelCooldown, st.boundary, st.airBrakeOpen], [0, 0, 0, 0]);
  const base = { v: 1, id: 'x', name: 'x', themeId: 'cyber_grid', tier: 1, seed: 7, source: 'custom' };
  assert.deepEqual(validateTrackRecipe({ ...base, chunkSequence: ['twin_helix_weave'], vehicle: 'jet' }), []);
  assert.match(validateTrackRecipe({ ...base, chunkSequence: ['twin_helix_weave'] }).join(), /unknown chunk/);
  assert.match(validateTrackRecipe({ ...base, chunkSequence: null, vehicle: 'boat' }).join(), /vehicle/);
});

test('tuning: the numbers of the Stage 4 brief', () => {
  assert.deepEqual([J.Y_MIN, J.Y_MAX, J.X_RATIO, J.HARD_UP, J.HARD_DOWN], [1.5, 48, 0.85, 55, -5]);
  assert.ok(Math.abs(J.PITCH_MAX - 42 * DEG) < 1e-12 && Math.abs(J.BANK_MAX - 65 * DEG) < 1e-12);
  assert.deepEqual([J.ROLL_TIME, J.ROLL_COOLDOWN, J.ROLL_COST, J.VORTEX.power, J.VORTEX.time], [0.45, 1.8, 12, 0.22, 1.1]);
  assert.ok(Math.abs(J.SEEKER_CONE - 15 * DEG) < 1e-12); assert.equal(J.SEEKER_RANGE, 180);
  assert.deepEqual([JE.RING_Y[0], JE.RING_Y[1], JE.RING_CHARGE], [8, 38, 8]);
});

// ------------------------------------------------------------------------------------------------ decks, tubes, corridor
test('deckHeight: flat road, halfpipe wall, tunnel tube and the ramp of a vertical fork', () => {
  assert.equal(deckHeight('open', 30, 0, 9, 0), 0);
  assert.equal(deckHeight('halfpipe', 30, 1, 5, 0), 0);                       // the flat floor reaches 0.2 W
  const rb = (0.3 * 30) / (Math.PI / 2);
  assert.ok(Math.abs(deckHeight('halfpipe', 30, 1, 6 + rb, 0) - rb) < 1e-9);  // the wall stands vertical at its top
  assert.ok(Math.abs(deckHeight('halfpipe', 30, 1, 40, 0) - rb) < 1e-9);      // past the edge the edge height holds
  const R = 30 / (2 * 70 * DEG);
  assert.ok(Math.abs(deckHeight('tunnel', 30, 1, 4, 0) - (R - Math.sqrt(R * R - 16))) < 1e-9);
  assert.equal(deckHeight('split', 30, 1, 6, 7), -7);
  assert.equal(deckHeight('split', 30, 1, -6, 7), 7);
  assert.equal(deckHeight('split', 30, 1, 0, 7), 0);
  assert.equal(deckHeight('split', 30, 1, 9, 0), 0);
});

test('canopy: a 220 degree arc from road edge to road edge; at full blend its radius is the tube radius', () => {
  const R = 30 / (2 * 70 * DEG), c = canopy(30, 1, { rho: 0, cy: 0 });
  assert.ok(Math.abs(c.rho - R) < 1e-9 && Math.abs(c.cy - R) < 1e-9);
  const flat = canopy(30, 0, { rho: 0, cy: 0 });
  assert.ok(Math.abs(flat.rho * Math.sin(110 * DEG) - 15) < 1e-9);
});

test('prepJet: the corridor stays inside the brief, keeps the curvature rule and never steps', () => {
  for (const id of ['cyber_grid-novice-01', 'astral_vortex-master-07', 'solar_ruins-hyper-06']) {
    const tk = prepTrack(catalogTrack(id), 135), jt = prepJet(tk), n = tk.N;
    let tubes = 0;
    for (let i = 0; i < n; i++) {
      assert.ok(jt.xs[i] <= J.X_RATIO * tk.W[i] + 1e-9 && jt.yh[i] <= J.Y_MAX);
      assert.ok(jt.xs[i] > 4 && jt.yh[i] > 8, `${id} frame ${i}: ${jt.xs[i]} x ${jt.yh[i]}`);
      const den = 1 - Math.abs(tk.kL[i]) * jt.xs[i] - Math.max(0, tk.kV[i]) * jt.yh[i];
      assert.ok(den >= J.DEN_SOFT - 1e-9 || (jt.yh[i] <= J.CEIL_MIN + 1e-9 && jt.xs[i] <= J.XS_MIN + 1e-9), `${id} frame ${i}: den ${den}`);
      const p = (i + n - 1) % n;
      assert.ok(jt.xs[p] - jt.xs[i] <= J.FUNNEL_X * tk.ds + 1e-9 && jt.yh[p] - jt.yh[i] <= J.FUNNEL_Y * tk.ds + 1e-9);
      assert.ok(jt.xs[i] - jt.xs[p] <= J.FLARE_X * tk.ds + 1e-9 && jt.yh[i] - jt.yh[p] <= J.FLARE_Y * tk.ds + 1e-9);
      tubes += jt.tube[i];
    }
    assert.equal(tubes, catalogTrack(id).frames.filter((f) => f.profileType === 'tunnel').length);
  }
});

test('jetToWorld: P + x B + y N on every profile', () => {
  const tr = novice(), f = tr.getFrameAt(0.3), p = jetToWorld(tr, 0.3, 4, 9, f.position.clone().set(0, 0, 0));
  const want = f.position.clone().addScaledVector(f.binormal, 4).addScaledVector(f.normal, 9);
  assert.ok(p.distanceTo(want) < 1e-9);
});

// ------------------------------------------------------------------------------------------------ the solver
test('a jet with a centred stick holds its height and its line: there is no gravity in the track frame', () => {
  const race = jetRace(novice()), c = race.racers[0];
  fly(race, 4, null);
  assert.ok(Math.abs(c.y - J.GRID_Y) < 0.05 && c.isAirborne && c.speed > 60);
  assert.equal(c.isScraping, false);
});

test('pitch: the climb angle never passes 42 degrees, the bank never 65, and S is nose up', () => {
  const race = jetRace(novice(), { flightAssist: false });
  let gMax = 0, bMax = 0;
  fly(race, 1.2, (r, inp) => { inp.pitch = 1; inp.steer = 1; gMax = Math.max(gMax, r.aux[0].jet.gamma); bMax = Math.max(bMax, Math.abs(r.aux[0].jet.bank)); });
  assert.ok(gMax > 30 * DEG && gMax <= 42 * DEG + 1e-9, `gamma ${gMax / DEG}`);
  assert.ok(bMax <= 65 * DEG + 1e-9 && bMax > 60 * DEG);
  assert.ok(race.racers[0].y > J.GRID_Y + 10);
});

test('envelope assist: a stick held up or down never leaves the soft corridor', () => {
  for (const pitch of [1, -1]) {
    const race = jetRace(catalogTrack('solar_ruins-hyper-06')), tk = race.tk, ev = [];     // tunnels, hairpins, a dive
    let worst = Infinity;
    fly(race, 60, (r, inp) => {                                // one lap and more; the test holds the jet on the centreline
      inp.pitch = pitch; r.racers[0].x = 0; r.aux[0].psiV = 0;
      const i = Math.floor((r.aux[0].s / tk.ds) % tk.N + tk.N) % tk.N;
      worst = Math.min(worst, pitch > 0 ? tk.jet.yh[i] - r.racers[0].y : r.racers[0].y - J.Y_MIN);
    }, ev);
    assert.equal(count(ev, 'boundary'), 0);
    assert.equal(count(ev, 'wreck'), 0);
    assert.ok(worst > -0.01, `pitch ${pitch}: ${worst}`);
  }
});

test('without the assist: the ceiling warns, drains 18 % a second and resets Flow; 7 m further up the drone takes over', () => {
  const race = jetRace(novice(), { flightAssist: false }), c = race.racers[0], ev = [];
  let first = null, capAt = 0, tAt = 0, drained = null;
  fly(race, 6, (r, inp) => {
    inp.pitch = count(ev, 'wreck') ? 0 : c.boundary > 0 ? 0.35 : 1;
    if (c.boundary > 0 && first === null) { first = r.time; capAt = c.capacitor; tAt = r.time; }
    if (first !== null && drained === null && r.time >= first + 0.25 && c.respawnTimer === 0) drained = (capAt - c.capacitor) / (r.time - tAt);
  }, ev);
  assert.ok(first !== null && count(ev, 'boundary') >= 1);
  assert.ok(Math.abs(drained - 18) < 1.5, `drain ${drained}`);
  assert.equal(count(ev, 'wreck', 'corridor'), 1);
  assert.equal(ev.find((e) => e.type === 'boundary').value, 1);
});

test('the deck is solid: a dive without the assist stops Y_MIN above it', () => {
  const race = jetRace(novice(), { flightAssist: false }), c = race.racers[0];
  let low = Infinity;
  fly(race, 5, (r, inp) => { inp.pitch = -1; low = Math.min(low, c.y); });
  assert.ok(Math.abs(low - J.Y_MIN) < 1e-9);
  assert.equal(c.respawnTimer, 0);
});

test('the lower deck of a vertical fork is a floor, not the corridor bottom: no drain and no wreck down there', () => {
  // the right branch of a vertical fork lies splitLift (up to 7 m) below the centre line; without the assist a jet may
  // fly down to it, and only over a gap does a jet below Y_MIN leave the corridor
  const tr = catalogTrack('cyber_grid-novice-02');
  let best = -1;
  tr.frames.forEach((f, i) => { if (f.profileType === 'split' && !f.isGap && (best < 0 || f.splitLift > tr.frames[best].splitLift)) best = i; });
  assert.ok(best >= 0 && tr.frames[best].splitLift > 6.5, 'a fork with a deep lower deck');
  const race = jetRace(tr, { flightAssist: false }), c = race.racers[0], a = race.aux[0];
  fly(race, 0.1, null);
  const lift = tr.frames[best].splitLift, floor = -lift + J.Y_MIN;
  a.s = (best / tr.frames.length) * race.tk.L; c.x = 8; c.y = floor + 0.2;
  const events = fly(race, 0.3, (r, inp) => { inp.pitch = -1; });
  assert.equal(count(events, RACE_EVENTS.WRECK), 0, 'no wreck over the lower deck');
  assert.equal(count(events, RACE_EVENTS.BOUNDARY), 0, 'no boundary crossing');
  assert.equal(c.respawnTimer, 0);
  assert.ok(c.y >= floor - 1e-9 && c.y < J.Y_MIN, `held on the lower deck's floor: y ${c.y}`);
});

test('the air-brake slows the jet and throttles the engines back', () => {
  const a = jetRace(novice()), b = jetRace(novice());
  fly(a, 4, null); fly(b, 4, (r, inp) => { inp.airBrake = r.time > 3; });
  assert.ok(a.racers[0].speed - b.racers[0].speed > 20);
  assert.ok(b.aux[0].jet.brake === 1 && b.racers[0].throttle === 0);
});

// ------------------------------------------------------------------------------------------------ barrel roll
test('barrel roll: 360 degrees in 0.45 s, 12 % of charge, 1.8 s cooldown, a Vortex burst on completion', () => {
  const race = jetRace(novice()), c = race.racers[0], ev = [];
  let cap0 = 0, cap1 = 0, x0 = 0, x1 = null, rollMax = 0;
  fly(race, 2.6, (r, inp) => {                                // all of it on the start straight
    if (r.time < 0.3) return;
    if (cap0 === 0) { cap0 = c.capacitor; x0 = c.x; }
    inp.roll = 1;                                             // held down: the cooldown decides
    rollMax = Math.max(rollMax, c.roll);
    if (count(ev, 'barrel_roll') === 2 && x1 === null) { x1 = c.x; cap1 = c.capacitor; }
  }, ev);
  const rolls = ev.filter((e) => e.type === 'barrel_roll');
  assert.deepEqual(rolls.slice(0, 3).map((e) => e.value), [1, 0, 1]);
  assert.ok(Math.abs(rolls[1].time - rolls[0].time - 0.45) < 1.5 * DT);
  assert.ok(Math.abs(rolls[2].time - rolls[0].time - 1.8) < 1.5 * DT);
  assert.ok(rollMax > 2 * Math.PI - 0.3 && rollMax <= 2 * Math.PI + 1e-9);
  const boost = ev.find((e) => e.type === 'boost' && e.detail === 'vortex');
  assert.ok(boost && Math.abs(boost.time - rolls[1].time) < 1e-9);
  assert.ok(Math.abs(x1 - x0 - J.ROLL_SIDE) < 0.3, `side-step ${x1 - x0}`);
  assert.ok(cap0 - cap1 > 10.5 && cap0 - cap1 <= 12, `cost ${cap0 - cap1}`);
});

test('barrel roll: refused in Limp Mode and below 12 % of charge; a car never rolls', () => {
  const race = jetRace(novice()), c = race.racers[0], ev = [];
  fly(race, 3, (r, inp) => { if (r.time > 1) { c.capacitor = 11.9; inp.roll = -1; } }, ev);
  assert.equal(count(ev, 'barrel_roll'), 0);
  fly(race, 1, (r, inp) => { c.capacitor = 60; c.isLimpMode = true; c.limpTimer = 2; inp.roll = 1; }, ev);
  assert.equal(count(ev, 'barrel_roll'), 0);
  // a roll never empties the Capacitor (an empty Capacitor is Limp Mode): it needs more than its cost
  c.isLimpMode = false; c.limpTimer = 0; c.capacitor = J.ROLL_COST; c.barrelCooldown = 0;
  const one = createInputState(); one.roll = 1;
  jetSolver.step(c, one, race.env, DT);
  assert.equal(c.barrelTimer, 0);
  c.capacitor = J.ROLL_COST + 0.5;
  jetSolver.step(c, one, race.env, DT);
  assert.ok(c.barrelTimer > 0 && Math.abs(c.capacitor - 0.5) < 1e-9);
  const car = createRace(novice(), createRaceConfig({ laps: 3, aiCount: 0, raceSeed: 1, ghostEnabled: false }), {}), cev = [];
  fly(car, 4, (r, inp) => { inp.throttle = 1; inp.roll = 1; inp.steer = Math.sin(r.time * 3); }, cev);
  assert.equal(count(cev, 'barrel_roll'), 0);
  assert.ok(Math.abs(car.racers[0].roll) <= 0.21 + 1e-9 && car.racers[0].barrelTimer === 0);
  assert.throws(() => carSolver.step(race.racers[0], createInputState(), race.env, DT), /not a car|car/);
});

// ------------------------------------------------------------------------------------------------ elements
test('elements: a plan is deterministic, fair and inside the corridor on every sampled track', () => {
  for (const id of ['cyber_grid-novice-01', 'astral_vortex-pro-03', 'solar_ruins-master-05', 'arctic_overdrive-hyper-02']) {
    const tr = catalogTrack(id), sp = 1.35 * 110, tk = prepTrack(tr, sp), jt = prepJet(tk);
    const a = planJetElements(tr, tk.rows, jt, sp), b = planJetElements(tr, tk.rows, jt, sp);
    assert.deepEqual(JSON.parse(JSON.stringify(a.planes)), JSON.parse(JSON.stringify(b.planes)));
    assert.deepEqual(validateJetElements(tr, jt, a, sp), []);
    assert.ok(a.rings.length >= 6 && a.rings.every((r) => r.y >= 8 && r.y <= 38));
    for (let k = 1; k < a.planes.length; k++) assert.ok(a.planes[k].s >= a.planes[k - 1].s);
  }
});

test('aerial hazards: the four shapes, and a road row reaches a jet only up to its height', () => {
  const box = [0, 0, 0, 0];
  aerialBox({ kind: 'sky_net', y: 19 }, 20, 0, box); assert.deepEqual(box, [-Infinity, Infinity, 19, Infinity]);
  aerialBox({ kind: 'drone_curtain', lane: -1 }, 20, 0, box); assert.ok(Math.abs(box[0] + 18.4) < 1e-9 && Math.abs(box[1] + 6.4) < 1e-9 && box[2] === -Infinity);
  aerialBox({ kind: 'debris_block', lane: 1, y: 25 }, 20, 0, box); assert.ok(Math.abs(box[0] - 5.6) < 1e-9 && Math.abs(box[1] - 19.2) < 1e-9 && box[2] === 17 && box[3] === 33);
  aerialBox({ kind: 'shutter', frequency: 0.3, phaseOffset: 0.25 }, 20, 0, box); assert.ok(Math.abs(box[2] - 34.5) < 1e-9 && Math.abs(box[3] - 43.5) < 1e-9);
  const near = { d: 0, kind: '' };
  assert.equal(jetHazardHit({ kind: 'sky_net', y: 19 }, 20, 0, 0, 18.1, 1.5, 0.8, near), false);
  assert.equal(jetHazardHit({ kind: 'sky_net', y: 19 }, 20, 0, 0, 18.3, 1.5, 0.8, near), true);
  const row = { W: 30, byLane: [{ id: 0, kind: 'barrier_low', lane: 0, widthRatio: 0.3, frequency: 0, phaseOffset: 0 }] };
  assert.equal(jetRowHit(row, 0, 0, 3.9, 1.5, 0.8, near).kind, 'barrier_low');     // 3.9 - 0.8 < 3.2
  assert.equal(jetRowHit(row, 0, 0, 4.1, 1.5, 0.8, near), null);
  assert.equal(jetRowHit(row, 0, 6.1, 2, 1.5, 0.8, near), null);                    // beside it
});

test('a ring gives charge, a boost and Flow; an aerial hazard is a heavy hit', () => {
  const race = jetRace(novice()), c = race.racers[0], el = race.jetElements, ev = [];
  const ring = el.planes.find((p) => p.ring), haz = el.planes.find((p) => p.hazard);
  let cap = 0;
  fly(race, 40, (r, inp) => {
    const a = r.aux[0];
    if (a.s < ring.s && ring.s - a.s < 30 && count(ev, 'ring') === 0) { c.x = ring.ring.x; c.y = ring.ring.y; c.capacitor = 50; cap = 50; a.psiV = 0; a.jet.gamma = 0; }
    if (a.s < haz.s && haz.s - a.s < 30 && count(ev, 'hit') === 0) { const b = [0, 0, 0, 0]; aerialBox(haz.hazard, r.tk.jet.xs[haz.i], r.time, b); c.x = Math.max(-5, Math.min(5, (Math.max(b[0], -20) + Math.min(b[1], 20)) / 2)); c.y = Math.max(b[2], 3) + 1; a.psiV = 0; a.jet.gamma = 0; c.invulnTimer = 0; }
  }, ev);
  const got = ev.find((e) => e.type === 'ring');
  assert.ok(got && got.value === ring.ring.id);
  assert.ok(ev.some((e) => e.type === 'boost' && e.detail === 'ring'));
  assert.ok(ev.some((e) => e.type === 'hit' && e.detail === haz.hazard.kind));
  assert.ok(cap === 50);
});

// ------------------------------------------------------------------------------------------------ weapons
test('seeker: locks inside 15 degrees and 180 m of the nose, not outside; homing in x and y; a roll deflects it', () => {
  const race = jetRace(novice(), { aiCount: 1, mode: 'combat' }), [p, o] = race.racers, [pa, oa] = race.aux;
  while (race.time < -1.5 * DT) race.step(null);
  race.step(createInputState());
  const place = (d, dx, dy) => { pa.s = 300; oa.s = 300 + d; p.x = 0; p.y = 10; o.x = dx; o.y = 10 + dy; pa.psiV = 0; pa.jet.gamma = 0; };
  place(100, 0, 0); assert.equal(seekerTarget(race, 0), 1);
  place(100, 100 * Math.tan(14 * DEG), 0); assert.equal(seekerTarget(race, 0), 1);
  place(100, 100 * Math.tan(16 * DEG), 0); assert.equal(seekerTarget(race, 0), -1);
  place(100, 0, 100 * Math.tan(16 * DEG)); assert.equal(seekerTarget(race, 0), -1);
  place(181, 0, 0); assert.equal(seekerTarget(race, 0), -1);
  assert.equal(jetAim(race, 0, 181, Math.cos(4 * DEG)), 1);
  // fire a seeker at a rival 60 m ahead, 6 m right and 5 m up; the rival rolls as it arrives
  place(60, 6, 5); p.heldWeapon = 'SEEKER_MISSILE'; o.speed = p.speed = 80;
  assert.equal(fire(race, p), true);
  const m = race.projectiles.find((q) => q.active);
  assert.ok(m.targetId === 1 && m.y === 10);
  const ev = []; const inputs = [createInputState(), createInputState()];
  for (let k = 0; k < 400 && m.active; k++) {
    race.env.time += DT; oa.s += 80 * DT;
    if (m.s > oa.s - 12) o.barrelTimer = 0.2;
    combatStep(race, inputs, DT); race.drainEvents((e) => ev.push(e));
  }
  assert.equal(count(ev, 'deflect', 'SEEKER_MISSILE'), 1);
  assert.equal(count(ev, 'hit'), 0);
  assert.ok(Math.abs(m.x - 6) < 0.5 && Math.abs(m.y - 15) < 0.5);
});

// ------------------------------------------------------------------------------------------------ races
test('a race has one vehicle class: rivals default to the player class, a mixed grid is refused', () => {
  const race = jetRace(novice(), { aiCount: 3 });
  assert.deepEqual(race.racers.map((r) => r.vehicleType), ['jet', 'jet', 'jet', 'jet']);
  assert.ok(race.jetRace && race.jetElements.rings.length > 0 && race.aux.every((a) => a.jet));
  assert.equal(race.designSpeed, 110);
  assert.throws(() => jetRace(novice(), { aiCount: 1, rivalSpecs: [createVehicleSpec()] }), /is a 'car' in a 'jet' race/);
  const car = createRace(novice(), createRaceConfig({ aiCount: 1, raceSeed: 1 }), {});
  assert.ok(!car.jetRace && car.jetElements === null && car.aux.every((a) => a.jet === null));
  assert.throws(() => createRace(novice(), createRaceConfig({ aiCount: 1, raceSeed: 1, rivalSpecs: [createJetSpec()] }), {}), /is a 'jet' in a 'car' race/);
});

test('eight jets on rivals finish a Speed and a Combat race with no rule violation, twice the same', () => {
  for (const mode of ['speed', 'combat']) {
    const a = runRace(catalogTrack('astral_vortex-pro-03'), { mode, playerSpec: createJetSpec(), raceSeed: 5 });
    const b = runRace(catalogTrack('astral_vortex-pro-03'), { mode, playerSpec: createJetSpec(), raceSeed: 5 });
    assert.deepEqual(a.violations, []);
    assert.equal(a.unfinished, 0);
    assert.equal(a.hash, b.hash);
    assert.ok((a.counts.ring || 0) > 20 && (a.counts.barrel_roll || 0) > 4);
    assert.equal(a.counts['wreck:corridor'] || 0, 0);
  }
});

test('a random stick against seven rivals never breaks the state; with the assist on the drone is never needed above or below', () => {
  for (const [k, id] of ['solar_ruins-master-04', 'arctic_overdrive-hyper-04'].entries()) {
    const race = jetRace(catalogTrack(id), { mode: 'combat', aiCount: 7, aiSkill: 0.6, raceSeed: 3 + k });
    const rng = mulberry32(99 + k), me = race.racers[0], tk = race.tk, ev = [];
    const pick = () => [-1, -1, 0, 1, 1, rng() * 2 - 1][Math.floor(rng() * 6)];
    let hold = 0, steer = 0, pitch = 0, brake = false, od = false, shoot = false, progress = me.progress;
    fly(race, 50, (r, inp) => {
      if (--hold <= 0) {
        hold = 5 + Math.floor(rng() * 90);
        steer = pick(); pitch = pick(); brake = rng() < 0.2; od = rng() < 0.5; shoot = rng() < 0.5;
        inp.roll = rng() < 0.5 ? (rng() < 0.5 ? -1 : 1) : 0;
      }
      inp.steer = steer; inp.pitch = pitch; inp.airBrake = brake; inp.overdrive = od; inp.fire = shoot;
      const i = Math.floor(me.t * tk.N) % tk.N;
      assert.ok([me.t, me.x, me.y, me.vx, me.vy, me.speed, me.capacitor, me.roll, me.pitch].every(Number.isFinite));
      assert.ok(me.y >= J.HARD_DOWN - 0.5 && me.y <= J.HARD_UP + 0.5 && Math.abs(me.x) <= tk.jet.xs[i] + J.SIDE_MARGIN + 1);
      assert.ok(me.capacitor >= 0 && me.capacitor <= 100 && me.progress >= progress);
      progress = me.progress;
    }, ev);
    const mine = ev.filter((e) => e.racerId === 0);
    assert.ok(count(mine, 'barrel_roll') > 10 && count(mine, 'boundary') > 2);
    assert.equal(count(mine, 'wreck', 'corridor') + count(mine, 'wreck', 'gap'), 0);
  }
});

test('ghost and helpers: a jet heading is psi in a climb, the roll rides in five flag bits, records are kept per class', () => {
  const st = createRacerState(0, { vehicleType: 'jet', speed: 100 });
  const g = 40 * DEG, psi = 0.4;
  st.vx = 100 * Math.cos(g) * Math.sin(psi); st.vy = 100 * Math.sin(g);
  assert.ok(Math.abs(racerHeading(st) - psi) < 1e-9);
  const car = createRacerState(1, { speed: 100, vx: 30, vy: 5 });
  assert.ok(Math.abs(racerHeading(car) - Math.atan2(30, Math.sqrt(100 * 100 - 30 * 30))) < 1e-12);
  for (const roll of [0, 0.5, -1.1, 3.0, -3.0, 2 * Math.PI + 0.3, 1.134]) {
    st.roll = roll;
    let d = flagsRoll(packFlags(st)) - roll; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
    assert.ok(Math.abs(d) <= Math.PI / 32 + 1e-9);
  }
  car.roll = 0.2;
  assert.equal(packFlags(car) >> 11, 0);
  const recipe = getRecipe('cyber_grid-novice-01');
  assert.equal(recordKey(recipe), trackKey(recipe));
  assert.equal(recordKey(recipe, 'jet'), trackKey(recipe) + '-jet3');
  // a recorded jet lap plays back with its roll
  const race = jetRace(novice(), { ghostEnabled: true }, { playerAutopilot: true });
  while (!race.ghost.lastLap && race.time < 120) { race.step(null); race.drainEvents(() => {}); }
  assert.ok(race.ghost.lastLap);
  const again = jetRace(novice(), { ghostEnabled: true }, { playerAutopilot: true, ghost: ghostRecord('k', race.ghost.lastLap) });
  assert.equal(again.ghost.state.vehicleType, 'jet');
  let rolled = 0;
  while (again.time < 40) { again.step(null); again.drainEvents(() => {}); if (again.ghost.visible) rolled = Math.max(rolled, Math.abs(again.ghost.state.roll)); }
  assert.ok(rolled > 0.3 && again.ghost.state.y >= J.Y_MIN - 0.01);
});

// ------------------------------------------------------------------------------------------------ the steering assist
/** A race without its gates: what the road alone asks of a jet. */
const noGates = (race) => { race.jetElements.gates.length = 0; for (const a of race.aux) { a.jet.nextGateK = -1; a.jet.nextGateS = Infinity; } return race; };

test('steering assist: a player who only slows for the bends stays on the road; the plain stick slides off it', () => {
  const flight = (steerAssist) => {
    const race = noGates(jetRace(catalogTrack('solar_ruins-hyper-06'), { laps: 9, steerAssist })), c = race.racers[0], a = race.aux[0], tk = race.tk;
    let out = 0, n = 0;
    fly(race, 60, (r, inp) => {                              // no steering at all: the air-brake ahead of a bend, and the height held
      let k = 0; for (let d = 0; d < 0.9 * c.speed; d += 10) k = Math.max(k, Math.abs(tk.kL[Math.floor((a.s + d) / tk.ds) % tk.N]));
      inp.airBrake = k * c.speed > 0.4; inp.pitch = Math.max(-1, Math.min(1, (8 - c.y) / 10));
      n++; if (a.s > 0 && Math.abs(c.x) > tk.W[Math.floor(a.s / tk.ds) % tk.N] / 2) out++;
    });
    return out / n;
  };
  const plain = flight(false), easy = flight(true);
  assert.ok(plain > 0.15, `plain ${plain}`);
  assert.ok(easy < 0.01, `easy ${easy}`);
});

test('steering assist: the stick is a sideways speed, letting go flies straight on, and a held stick stays in the corridor', () => {
  const race = jetRace(novice(), { steerAssist: true }), c = race.racers[0], a = race.aux[0], ev = [];
  let top = 0, bank = 0;
  fly(race, 1.5, null, ev);
  const x0 = c.x, t0 = race.time;
  fly(race, 1, (r, inp) => { inp.steer = 1; top = Math.max(top, c.vx); bank = Math.max(bank, Math.abs(c.roll)); }, ev);
  assert.ok(c.x - x0 > 5 && top <= J.EASY.SIDE_V + 1, `moved ${c.x - x0} m, ${top} m/s`);
  assert.ok(bank > 20 * DEG && bank < 45 * DEG, `drawn at ${bank / DEG} degrees`);
  fly(race, 1.2, null, ev);
  assert.ok(Math.abs(a.psiV) < 1 * DEG && race.time > t0, `heading ${a.psiV / DEG} after letting go`);
  const straight = jetRace(novice(), { steerAssist: true }), s = straight.racers[0], sev = [];
  fly(straight, 3.5, (r, inp) => { inp.steer = 1; }, sev);
  assert.equal(count(sev, 'boundary'), 0);
  assert.ok(s.x > 15, `${s.x}`);
});

test('steering assist: the player only, never an autopilot or a rival, and a race without it is the race it was', () => {
  const cfg = { aiCount: 3, steerAssist: true };
  assert.deepEqual(jetRace(novice(), cfg).aux.map((a) => a.jet.easy), [true, false, false, false]);
  assert.deepEqual(jetRace(novice(), cfg, { playerAutopilot: true }).aux.map((a) => a.jet.easy), [false, false, false, false]);
  assert.equal(jetRace(novice(), {}).aux[0].jet.easy, false);
});

// ------------------------------------------------------------------------------------------------ the throttle and the brake marker
test('throttle: W flies the race of the automatic thrust, letting go coasts with the brake shut, S is the air-brake', () => {
  const after = (cfg, fn) => { const race = jetRace(novice(), { steerAssist: true, ...cfg }); fly(race, 4, fn); return race.racers[0]; };
  const auto = after({}, null), full = after({ manualThrust: true }, (r, inp) => { inp.throttle = 1; });
  assert.deepEqual([full.t, full.x, full.y, full.speed], [auto.t, auto.x, auto.y, auto.speed]);
  const idle = after({ manualThrust: true }, null);
  assert.equal(idle.speed, 0, 'nobody touches the throttle: it stands on the grid');
  const at3 = (then) => after({ manualThrust: true }, (r, inp) => { inp.throttle = 1; if (r.time > 3) then(inp); });
  const coast = at3((inp) => { inp.throttle = 0; }), brake = at3((inp) => { inp.brake = 1; }), shift = at3((inp) => { inp.airBrake = true; });
  assert.ok(coast.speed < full.speed - 5 && brake.speed < coast.speed - 10, `full ${full.speed}, coasting ${coast.speed}, braking ${brake.speed}`);
  assert.deepEqual([coast.throttle, coast.airBrakeOpen, brake.throttle, brake.airBrakeOpen], [0, 0, 0, 1]);
  assert.equal(brake.speed, shift.speed, 'S does what Shift does');
  const pedal = after({}, (r, inp) => { inp.brake = 1; });
  assert.equal(pedal.speed, auto.speed, 'without a throttle the brake pedal is not read');
});

test('throttle: the player only, never an autopilot or a rival', () => {
  const cfg = { aiCount: 3, manualThrust: true };
  assert.deepEqual(jetRace(novice(), cfg).aux.map((a) => a.jet.manual), [true, false, false, false]);
  assert.deepEqual(jetRace(novice(), cfg, { playerAutopilot: true }).aux.map((a) => a.jet.manual), [false, false, false, false]);
  assert.equal(jetRace(novice(), {}).aux[0].jet.manual, false);
});

test('brake marker: it warns of every bend that throws a jet at full thrust off the road, and a player who follows it stays on', () => {
  const flight = (follow) => {
    const race = noGates(jetRace(catalogTrack('solar_ruins-hyper-06'), { laps: 9, steerAssist: true, manualThrust: true })), c = race.racers[0], a = race.aux[0], tk = race.tk, seen = [];
    let wide = 0, warned = 0, was = false, last = -9, on = 0, n = 0;
    fly(race, 60, (r, inp) => {
      const side = brakeAhead(c, a, tk), out = a.s > 0 && Math.abs(c.x) > tk.W[Math.floor(a.s / tk.ds) % tk.N] / 2;
      if (side) { last = r.time; on++; } n++;
      if (out && !was) { wide++; if (r.time - last < 3) warned++; } was = out;
      seen.push(side); inp.throttle = 1; inp.pitch = Math.max(-1, Math.min(1, (16 - c.y) / 10));
      inp.brake = follow && seen[seen.length - 1 - Math.round(0.3 / DT)] ? 1 : 0;       // seen 0.3 s ago
    });
    return { wide, warned, on: on / n };
  };
  const never = flight(false), good = flight(true);
  assert.ok(never.wide >= 3 && never.warned === never.wide, JSON.stringify(never));
  assert.ok(good.wide === 0 && good.on < 0.4, JSON.stringify(good));
});

test('brake marker: the side of the bend, dark on a straight, at a standstill and once the speed fits', () => {
  const tk = prepTrack(novice(), 40), aux = { s: 0, spec: createJetSpec(), gripMul: 1, jet: { nextGateS: Infinity } }, me = createRacerState(0); prepJet(tk);
  let k = 0; for (let i = 0; i < tk.N; i++) if (Math.abs(tk.kL[i]) > Math.abs(tk.kL[k])) k = i;
  aux.s = ((k * tk.ds - 60 + tk.L) % tk.L); me.speed = 140;
  assert.equal(brakeAhead(me, aux, tk), Math.sign(tk.kL[k]));
  me.speed = 0; assert.equal(brakeAhead(me, aux, tk), 0);
  me.speed = 30; assert.equal(brakeAhead(me, aux, tk), 0);
});

// ------------------------------------------------------------------------------------------------ the gates
test('gates: the same twice, fair, one about every 500 m where there is room, and on all of the jet courses', () => {
  for (const tr of [novice(), catalogTrack('solar_ruins-hyper-06'), ...buildJetCatalog().filter((_, k) => k % 6 === 0).map((r) => buildJetCourse(r))]) {
    const tk = prepTrack(tr, 148.5), jt = prepJet(tk), el = planJetElements(tr, tk.rows, jt, 148.5), again = planJetElements(tr, tk.rows, jt, 148.5);
    assert.deepEqual(el.gates, again.gates);
    assert.deepEqual(validateGates(tr, jt, el.rows, el.hazards, 148.5, el.gates), []);
    assert.ok(el.gates.length >= tr.length / 1000, `${el.gates.length} gates on ${tr.length} m`);
    assert.ok(new Set(el.gates.map((g) => Math.round(g.y))).size >= 2, 'more than one height');
    for (const g of el.gates) assert.ok(tr.frames[g.i].profileType === 'open' && !jt.tube[g.i] && g.r === GATE.RADIUS_BY_TIER[tr.recipe.tier] && Math.abs(g.x) + g.r <= jt.xs[g.i]);
    // a gate moved out of reach, or out of the corridor, is found
    const far = el.gates.map((g) => ({ ...g })); far[1].x = jt.xs[far[1].i];
    assert.ok(validateGates(tr, jt, el.rows, el.hazards, 148.5, far).length > 0);
  }
});

test('gates: through one builds Flow; past one resets it and halves the top speed for a moment; a respawn starts at the next', () => {
  const at = (dx) => {
    const race = jetRace(novice(), { steerAssist: true }), c = race.racers[0], a = race.aux[0], g = race.jetElements.gates[0], ev = [];
    while (race.time < 0) race.step(null);
    a.s = g.s - 0.5; c.x = g.x + dx; c.y = g.y; c.speed = 100; c.flowProgress = 0.3; race.drainEvents(() => {});
    a.jet.nextGateK = 0; a.jet.nextGateS = g.s;
    race.step(null); race.drainEvents((e) => ev.push(e));
    return { race, c, a, g, ev };
  };
  const R = GATE.RADIUS_BY_TIER[0] + GATE.PASS, hit = at(R - 1), miss = at(-R - 1);
  assert.deepEqual([hit.ev.filter((e) => e.type === 'gate').map((e) => e.value), count(hit.ev, 'gate_miss')], [[0], 0]);
  assert.ok(hit.c.flowProgress > 0.3 || hit.c.flowMultiplier > 1);
  assert.deepEqual([miss.ev.filter((e) => e.type === 'gate_miss').map((e) => e.value), count(miss.ev, 'gate')], [[0], 0]);
  assert.ok(miss.c.flowProgress === 0 && miss.c.flowMultiplier === 1);
  assert.equal(nextGateOf(miss.race, 0).gate.id, 1);
  const top = (r) => { let v = Infinity; for (let k = 0; k < J.MISS.TIME / DT; k++) { r.race.step(null); v = Math.min(v, r.c.speed); } return v; };
  assert.ok(top(miss) < 0.7 * top(hit), 'the engines cut out');
  assert.ok(miss.a.jet.missT < 1e-9);
  miss.a.s = miss.race.jetElements.gates[2].s + 5; initGate(miss.race, 0);
  assert.equal(nextGateOf(miss.race, 0).gate.id, 3 % miss.race.jetElements.gates.length);
});

test('gates: a player with two keys and a 0.25 s reaction who obeys the brake marker makes them, and flies faster than one who ignores them', () => {
  const flight = (tr, aim) => {
    const race = jetRace(tr, { laps: 9, steerAssist: true, manualThrust: true }), c = race.racers[0], a = race.aux[0], ev = [], q = [];
    fly(race, 60, (r, inp) => {
      const g = aim ? nextGateOf(r, 0) : null, near = g && g.d < 350, tx = near ? g.gate.x : 0, ty = near ? g.gate.y : 14;
      const ex = c.x - tx + 0.35 * c.speed * Math.sin(a.psiV), ey = c.y + 0.35 * c.vy - ty;
      q.push([ex > 3 ? -1 : ex < -3 ? 1 : 0, ey > 3 ? -1 : ey < -3 ? 1 : 0, brakeAhead(c, a, r.tk) ? 1 : 0]);
      const now = q.length > 0.25 / DT ? q.shift() : [0, 0, 0];
      inp.throttle = 1; inp.steer = now[0]; inp.pitch = now[1]; inp.brake = aim ? now[2] : 0;
    }, ev);
    return { made: count(ev, 'gate'), missed: count(ev, 'gate_miss'), way: a.s };
  };
  const sum = { made: 0, missed: 0, aimed: 0, blind: 0 };
  for (const r of buildJetCatalog().filter((_, k) => k % 5 === 0)) {
    const tr = buildJetCourse(r), good = flight(tr, true), blind = flight(tr, false);
    sum.made += good.made; sum.missed += good.missed; sum.aimed += good.way; sum.blind += blind.way;
  }
  assert.ok(sum.missed <= 0.1 * (sum.made + sum.missed), JSON.stringify(sum));
  assert.ok(sum.aimed > 1.03 * sum.blind, JSON.stringify(sum));
});

test('gates: the rivals fly them', () => {
  const race = jetRace(buildJetCourse(buildJetCatalog()[0]), { laps: 1, aiCount: 7, aiSkill: 0.6 }, { playerAutopilot: true }), ev = [];
  while (!race.results && race.time < 150) { race.step(null); race.drainEvents((e) => ev.push(e)); }
  assert.ok(count(ev, 'gate_miss') <= 0.12 * (count(ev, 'gate') + count(ev, 'gate_miss')), `${count(ev, 'gate')} made, ${count(ev, 'gate_miss')} missed`);
});
