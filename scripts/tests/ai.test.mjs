// Driving controller and lap harness (plan 06 section 6.6, 07 slice 6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVehicleSpec, createRacerState, createInputState } from '../../src/contracts.js';
import { buildFrames } from '../../src/engine/spline.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { recipeV1 as getRecipe } from '../lib/synthTracks.mjs';
import { prepTrack } from '../../src/engine/carPhysics.js';
import { prepAi, aiDrive, rowSpeed } from '../../src/engine/ai.js';
import { createAux } from '../../src/engine/race.js';
import { runLap } from '../../src/engine/lapSim.js';
import { circle, toTrackDef } from '../lib/synthTracks.mjs';

const spec = createVehicleSpec();

/**
 * A flat circle 30 m wide whose stored curvature is exactly 1/R. buildFrames measures curvature by differences, and
 * near the start line of a synthetic circle that estimate wobbles by up to 0.6% at R 100, which is enough to put it
 * under DRIFT_K = 0.010 there; the prepAi anchors are about prepAi, so they use the ideal value.
 */
function idealCircle(R) {
  const track = toTrackDef(buildFrames(circle(R, Math.round((2 * Math.PI * R) / 10)), 0), { baseWidth: 30 });
  for (const f of track.frames) { f.curveLat = 1 / R; f.curveVert = 0; }
  return track;
}

test('prepAi at pace 0.78: speed profile, racing line and drift zone on R 300 and R 100', () => {
  const a = prepAi(prepTrack(idealCircle(300)), 0.78, spec);
  assert.ok(Math.abs(a.vs[0] - 84.27) <= 0.05, `vs[0] ${a.vs[0]}`);
  assert.ok(Math.abs(a.xl[0] - 3.0) <= 0.01, `xl[0] ${a.xl[0]}`);
  assert.equal(a.dz[0], 0);
  const b = prepAi(prepTrack(idealCircle(100)), 0.78, spec);
  assert.ok(Math.abs(b.vs[0] - 48.65) <= 0.05, `vs[0] ${b.vs[0]}`);
  assert.ok(Math.abs(b.xl[0] - 9.0) <= 0.01, `xl[0] ${b.xl[0]}`);
  assert.equal(b.dz[0], 1);
  assert.equal(b.aiBranch, 0); assert.equal(b.rowV, Infinity); assert.equal(b.pace, 0.78); assert.equal(b.branchPref, 1);
});

test('prepAi on catalog tracks: the speed profile is brakeable at 26 m/s², straights and boost pads look ahead', () => {
  for (const id of ['cyber_grid-pro-04', 'solar_ruins-master-02', 'arctic_overdrive-hyper-01']) {
    const track = buildTrack(getRecipe(id)), tk = prepTrack(track), a = prepAi(tk, 0.78, spec);
    const N = tk.N;
    for (let i = 0; i < N; i++) assert.ok(a.vs[i] ** 2 <= a.vs[(i + 1) % N] ** 2 + 2 * 26 * tk.ds + 1e-6, `${id} frame ${i}`);
    for (let i = 0; i < N; i++) if (track.frames[i].speedClass < 4) assert.equal(a.straightAhead[i], 0);
    const boosts = track.pads.map((p, k) => [p, k]).filter(([p]) => p.type === 'boost');
    for (let i = 0; i < N; i++) {
      if (!boosts.length) { assert.equal(a.nextBoost[i], -1); continue; }
      const k = a.nextBoost[i], start = Math.ceil(track.pads[k].tStart * N - 1e-9);
      assert.equal(track.pads[k].type, 'boost');
      const d = (start - i + N) % N;
      for (const [p] of boosts) assert.ok(d <= (Math.ceil(p.tStart * N - 1e-9) - i + N) % N, `${id} frame ${i}: a nearer boost pad exists`);
    }
  }
});

test('time-to-row rule: the anchors of 06 section 6.6', () => {
  const v0 = rowSpeed(100, 6, 15, 0), v3 = rowSpeed(100, 6, 15, 3);
  assert.ok(Math.abs(100 / v0 - 1.2649) < 5e-5 && Math.abs(v0 - 79.06) < 5e-3, `${100 / v0} ${v0}`);
  assert.ok(Math.abs(100 / v3 - 1.0961) < 5e-5 && Math.abs(v3 - 91.23) < 5e-3, `${100 / v3} ${v3}`);
});

test('aiDrive writes only steer, throttle, brake, airBrake and pitch, and pitches the nose level in the air', () => {
  const track = buildTrack(getRecipe('cyber_grid-novice-01')), tk = prepTrack(track);
  const state = createRacerState(1), aux = createAux(spec);
  aux.ai = prepAi(tk, 0.78, spec); aux.s = 100; state.speed = 80;
  const out = Object.assign(createInputState(), { overdrive: true, fire: true, absorb: true, respawn: true, pitch: 0.7 });
  const ret = aiDrive(state, aux, tk, 0, { drift: true, avoid: true, others: null, padTarget: null }, out);
  assert.equal(ret, out);
  assert.deepEqual([out.overdrive, out.fire, out.absorb, out.respawn], [true, true, true, true]);
  assert.equal(out.pitch, 0);
  assert.ok(out.throttle === 1 || out.throttle === 0);
  state.isAirborne = true; state.pitch = 0.3;
  aiDrive(state, aux, tk, 0, { drift: true, avoid: true, others: null, padTarget: null }, out);
  assert.equal(out.pitch, -1);
});

test('aiDrive steers around a car that is alongside and follows a slower car it cannot pass', () => {
  const track = toTrackDef(buildFrames(circle(20000, 256), 0), { baseWidth: 30 }), tk = prepTrack(track);
  const me = createRacerState(1), other = createRacerState(2), mine = createAux(spec), theirs = createAux(spec);
  mine.ai = prepAi(tk, 0.78, spec);
  const others = { racers: [createRacerState(0), me, other], aux: [createAux(spec), mine, theirs] };
  others.racers[0].respawnTimer = 1;                        // out of play: ignored
  me.speed = 80; me.x = 0; mine.s = 1000;
  other.speed = 60; other.x = 0.5; theirs.s = 1010;         // 10 m ahead, slower, on our line
  const out = createInputState();
  aiDrive(me, mine, tk, 0, { drift: false, avoid: false, others, padTarget: null }, out);
  assert.ok(out.steer < 0, `passes on the side it is already on (left), steer ${out.steer}`);
  assert.equal(out.throttle, 0); assert.ok(out.brake > 0);
  other.x = 2; theirs.s = 1002;                             // alongside on the right
  aiDrive(me, mine, tk, 0, { drift: false, avoid: false, others, padTarget: null }, out);
  assert.ok(out.steer < 0, `keeps away from the car alongside, steer ${out.steer}`);
});

test('runLap on cyber_grid-novice-01 at pace 0.78 matches the reference lap', () => {
  const st = runLap(buildTrack(getRecipe('cyber_grid-novice-01')));
  assert.equal(st.finished, true);
  assert.equal(st.falls, 0); assert.equal(st.wall, 0); assert.equal(st.hits, 0);
  assert.ok(Math.abs(st.lapTime - 46.5917) <= 0.5, `lap ${st.lapTime} (reference 46.59)`);
  assert.equal(st.rows, 5); assert.equal(st.clean, 1); assert.equal(st.hard, 0);
});

test('runLap with crestHops off never hops', () => {
  const track = buildTrack(getRecipe('arctic_overdrive-hyper-01'));
  const on = runLap(track), off = runLap(track, { crestHops: false });
  assert.ok(on.hops > 0 && on.crestEvents > 0);
  assert.equal(off.crestEvents, 0); assert.equal(off.hops, 0);
  assert.equal(off.finished, true);
});
