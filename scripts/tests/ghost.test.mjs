// ghost.js: the 20 Hz best-lap ghost (plan 06 section 6.7; tests of 07 slice 10).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRaceConfig, createRacerState, deltaT, racerHeading, wrap01, FIXED_DT, STORAGE_KEYS } from '../../src/contracts.js';
import { mulberry32 } from '../../src/engine/prng.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { createRace } from '../../src/engine/race.js';
import { createStorage } from '../../src/engine/storage.js';
import {
  GHOST_FIELDS, GHOST_ID, writeSample, readSample, encodeSamples, decodeSamples, createGhostPlayer, ghostRecord,
  storeGhostLap, loadGhost, isBetterLap,
} from '../../src/engine/ghost.js';

const DT = FIXED_DT;
let novice01 = null;
const novice = () => (novice01 ??= buildTrack(getRecipe('cyber_grid-novice-01')));

function memStorage() {
  const m = new Map();
  return createStorage({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) });
}

test('encode then decode 1200 samples: every field comes back within its quantisation step', () => {
  const rng = mulberry32(7), n = 1200, buf = new Uint16Array(n * GHOST_FIELDS), truth = [];
  const r = createRacerState(0);
  for (let k = 0; k < n; k++) {
    Object.assign(r, {
      t: rng(), x: (rng() - 0.5) * 60, y: rng() * 40 - 5, pitch: (rng() - 0.5) * 1.2, speed: rng() * 180, vx: 0, yawSlip: (rng() - 0.5) * 2 * 3.1,
      isAirborne: rng() < 0.5, driftDir: rng() < 0.5 ? 1 : 0, boostTimer: rng() < 0.5 ? 1 : 0, isOverdrive: rng() < 0.5,
      driftTier: Math.floor(rng() * 3), isLimpMode: rng() < 0.5, flowMultiplier: 1 + Math.floor(rng() * 5),
    });
    truth.push({ ...r, heading: racerHeading(r) });
    writeSample(buf, k, r);
  }
  const data = encodeSamples(buf, n);
  assert.equal(data.length, Math.ceil((n * 14) / 3) * 4, 'base64 of 14 bytes a sample');
  const back = decodeSamples(data);
  assert.equal(back.length, n * GHOST_FIELDS);
  const s = {};
  for (let k = 0; k < n; k++) {
    readSample(back, k, s);
    const q = truth[k];
    assert.ok(Math.abs(s.t - q.t) <= 1 / 65535, `t ${k}`);
    for (const f of ['x', 'y', 'speed']) assert.ok(Math.abs(s[f] - q[f]) <= 0.01, `${f} ${k}: ${s[f]} vs ${q[f]}`);
    for (const f of ['heading', 'pitch']) assert.ok(Math.abs(s[f] - q[f]) <= 1e-4, `${f} ${k}: ${s[f]} vs ${q[f]}`);
    assert.equal(s.flags & 1, q.isAirborne ? 1 : 0); assert.equal((s.flags >> 1) & 1, q.driftDir ? 1 : 0);
    assert.equal((s.flags >> 2) & 1, 1 * (q.boostTimer > 0)); assert.equal((s.flags >> 3) & 1, q.isOverdrive ? 1 : 0);
    assert.equal((s.flags >> 4) & 3, q.driftTier); assert.equal((s.flags >> 6) & 1, q.isLimpMode ? 1 : 0); assert.equal((s.flags >> 8) & 7, q.flowMultiplier);
  }
  assert.equal(decodeSamples('not base64 !!'), null);
  assert.equal(decodeSamples(btoa('abc')), null, 'not a whole number of samples');
});

test('playback half-way between two samples interpolates t across the 1 -> 0 wrap without jumping', () => {
  const ts = [0.998, 0.9993, 0.0006, 0.0019, 0.0032], n = ts.length, buf = new Uint16Array(n * GHOST_FIELDS), r = createRacerState(0);
  ts.forEach((t, k) => { Object.assign(r, { t, x: k, speed: 50 }); writeSample(buf, k, r); });
  const player = createGhostPlayer(ghostRecord('k', { lapTime: 0.3, n, t0: 0.02, samples: buf }));
  const out = {};
  assert.equal(player.pose(0.02 + 1.5 / 20, out), true);
  const t1 = Math.round(0.9993 * 65535) / 65535, t2 = Math.round(0.0006 * 65535) / 65535;
  assert.ok(Math.abs(deltaT(t1, out.t) - deltaT(t1, t2) / 2) < 1e-9, `t ${out.t}`);
  assert.ok(Math.abs(out.x - 1.5) < 1e-9);
  // a fine sweep moves forward in small steps the whole way
  let prev = null;
  for (let tau = 0.02; tau < 0.02 + (n - 1) / 20; tau += 0.001) {
    assert.equal(player.pose(tau, out), true);
    if (prev !== null) { const d = deltaT(prev, out.t); assert.ok(d >= 0 && d < 1e-4, `step ${d} at ${tau}`); }
    prev = out.t;
  }
  // outside the recording: hidden
  assert.equal(player.pose(0.019, out), false);
  assert.equal(player.pose(0.02 + (n - 1) / 20, out), false);
});

test('a slower lap does not replace a stored ghost; a faster one does; a lap longer than 180 s is never stored', () => {
  const st = memStorage(), samples = new Uint16Array(4 * GHOST_FIELDS);
  const lap = (lapTime) => ({ lapTime, n: 4, t0: 0.01, samples });
  assert.equal(storeGhostLap(st, 'k', lap(62)), true);
  assert.equal(storeGhostLap(st, 'k', lap(63)), false);
  assert.equal(storeGhostLap(st, 'k', lap(62)), false, 'an equal lap keeps the stored one');
  assert.equal(loadGhost(st, 'k').lapTime, 62);
  assert.equal(storeGhostLap(st, 'k', lap(61.5)), true);
  assert.equal(loadGhost(st, 'k').lapTime, 61.5);
  assert.equal(isBetterLap(null, lap(180.01)), false);
  assert.equal(storeGhostLap(st, 'other', lap(180.5)), false);
  assert.equal(loadGhost(st, 'other'), null);
  // a stored ghost of the wrong shape is ignored
  st.set(STORAGE_KEYS.ghostPrefix + 'bad', { v: 1, key: 'bad', lapTime: 50, hz: 30, n: 4, t0: 0, data: '' });
  assert.equal(loadGhost(st, 'bad'), null);
  assert.equal(createGhostPlayer({ v: 1, key: 'x', lapTime: 50, hz: 20, n: 5, t0: 0, data: encodeSamples(samples, 4) }), null, 'n does not match the data');
});

// ------------------------------------------------------------------------------------------------ in a race
/** All racers move along the track at `speed`; nothing else happens. */
function stubRace(cfg, options, speed) {
  const tr = novice(), L = tr.length;
  const race = createRace(tr, createRaceConfig({ laps: 3, aiCount: 0, raceSeed: 1, ...cfg }), options);
  race.registerSolver({
    type: 'car',
    step(state, input, env, dt) {
      const a = env.aux[state.id];
      a.out.driftReleased = -1; a.out.landed = 0; a.out.wallImpact = 0; a.out.wrecked = false;
      state.speed = speed; state.capacitor = a.spec.capacitorMax;
      a.s += speed * dt; state.t = wrap01(a.s / L);
    },
  });
  return race;
}

test('the race records each lap at 20 Hz and plays the stored lap back as a ghost within 0.3 m of the same drive', () => {
  const race = stubRace({ laps: 2 }, {}, 50);
  const laps = [];
  let first = null;
  while (!race.results && race.time < 300) {
    race.step(null);
    race.drainEvents((e) => { if (e.type === 'lap' && e.racerId === 0) { laps.push(e.value); if (!first) first = race.ghost.lastLap; } });
  }
  assert.equal(laps.length, 2);
  assert.ok(first, 'the first lap was recorded');
  assert.equal(first.lapTime, laps[0]);
  assert.ok(first.t0 >= 0 && first.t0 < 6 * DT + 1e-9, `t0 ${first.t0}`);
  assert.ok(Math.abs(first.n - (first.lapTime - first.t0) * 20) <= 1, `${first.n} samples in ${first.lapTime} s`);
  assert.equal(race.ghost.state, null, 'no ghost to play');
  assert.equal(race.ghost.lastLap.lapTime, laps[1], 'the final lap is recorded too');

  const st = memStorage();
  assert.equal(storeGhostLap(st, 'novice', first), true);
  const stored = loadGhost(st, 'novice');
  // a new race against that ghost, driven the same way: the ghost sits on the car
  const again = stubRace({ laps: 2 }, { ghost: stored }, 50), L = again.track.length;
  assert.equal(again.ghost.state.isGhost, true); assert.equal(again.ghost.state.id, GHOST_ID);
  assert.ok(!again.racers.includes(again.ghost.state), 'not a racer');
  let shown = 0, worst = 0, hiddenBeforeLap = true;
  while (!again.results && again.time < 300) {
    again.step(null);
    again.drainEvents(() => {});
    const me = again.racers[0];
    if (me.lap < 1) { if (again.ghost.visible) hiddenBeforeLap = false; continue; }
    if (!again.ghost.visible) continue;
    shown++;
    const g = again.ghost.state;
    const d = Math.hypot(deltaT(me.t, g.t) * L, g.x - me.x);
    worst = Math.max(worst, d);
  }
  assert.ok(hiddenBeforeLap, 'hidden before the first crossing');
  assert.ok(shown > 2 * 0.95 * first.lapTime * 120, `shown on ${shown} steps`);
  assert.ok(worst < 0.3, `worst distance ${worst} m`);
  // the ghost is off when the race is not given one or ghosts are disabled
  assert.equal(stubRace({ ghostEnabled: false }, { ghost: stored }, 50).ghost.state, null);
});

test('a lap longer than 180 s is not recorded', () => {
  const race = stubRace({ laps: 1 }, {}, 22);                              // 4339 m at 22 m/s: 197 s
  let lapDone = false;
  while (!race.results && race.time < 260) { race.step(null); race.drainEvents((e) => { if (e.type === 'lap') lapDone = true; }); }
  assert.ok(lapDone);
  assert.equal(race.ghost.lastLap, null);
});

// ------------------------------------------------------------------------------------------------ contract set 4
test('the ghost carries the build of its lap: config.loadouts[0] goes into the record and comes back as race.ghost.loadout', () => {
  const mine = { parts: { chassis: 'basilisk_xp' }, liveryId: 'racing_red', glowId: 'ember' };
  const race = stubRace({ laps: 1, loadouts: [mine] }, {}, 50);
  let lap = null;
  while (!race.results && race.time < 300) { race.step(null); race.drainEvents((e) => { if (e.type === 'lap' && e.racerId === 0) lap = race.ghost.lastLap; }); }
  assert.equal(lap.loadout, mine);
  const st = memStorage();
  assert.equal(storeGhostLap(st, 'k', lap), true);
  assert.deepEqual(loadGhost(st, 'k').loadout, mine);
  assert.deepEqual(stubRace({ laps: 1 }, { ghost: loadGhost(st, 'k') }, 50).ghost.loadout, mine);
  // a lap driven without loadouts, and a ghost stored before contract set 4, carry none
  const plain = stubRace({ laps: 1 }, {}, 50);
  let plainLap = null;
  while (!plain.results && plain.time < 300) { plain.step(null); plain.drainEvents((e) => { if (e.type === 'lap' && e.racerId === 0) plainLap = plain.ghost.lastLap; }); }
  assert.equal(plainLap.loadout, null);
  assert.equal('loadout' in ghostRecord('k', plainLap), false);
  assert.equal(stubRace({ laps: 1 }, { ghost: ghostRecord('k', plainLap) }, 50).ghost.loadout, null);
  assert.equal(stubRace({ laps: 1 }, {}, 50).ghost.loadout, null);
});
