// The jet in view (Stage 4 prompt 8.2, 8.4 and 10.2): the pose basis, the roll interpolated the short way round, the
// chase camera kept inside the corridor's solids, and a camera bank that never passes 16 degrees in CHASE.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { createTrackFrame, createJetSpec, createRaceConfig, createInputState, FIXED_DT } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { buildCourse, getJetRecipe } from '../../src/tracks/jetCourses.js';
import { createRace } from '../../src/engine/race.js';
import { jetToWorld, deckHeight, canopy } from '../../src/engine/jetPhysics.js';
import { sample } from '../../src/engine/carPhysics.js';
import { TUNING } from '../../src/engine/tuning.js';
import { jetBasis, shortRoll } from '../../src/render/jetPose.js';
import { createCameraRig } from '../../src/render/cameraRig.js';

const J = TUNING.jet, JC = TUNING.camera.JET, DEG = Math.PI / 180;
const cache = new Map();
const course = (id) => { if (!cache.has(id)) cache.set(id, getJetRecipe(id) ? buildCourse(getJetRecipe(id)) : buildTrack(getRecipe(id))); return cache.get(id); };
const jetRace = (track) => createRace(track, createRaceConfig({ laps: 3, aiCount: 0, raceSeed: 1, ghostEnabled: false, playerSpec: createJetSpec() }));

test('pose: an orthonormal basis on every profile, placed at jetToWorld', () => {
  const fr = createTrackFrame(), P = new Vector3(), F = new Vector3(), U = new Vector3(), Q = new Vector3();
  const seen = new Set();
  for (const id of ['cyber_grid-pro-03', 'arctic_overdrive-hyper-01', 'jet-cyber_grid-pro-01', 'jet-solar_ruins-novice-01']) {
    const track = course(id), N = track.frames.length;
    for (let i = 0; i < N; i += 7) {
      seen.add(track.frames[i].profileType);
      const p = { t: i / N, x: ((i * 37) % 41) - 20, y: 1.5 + ((i * 13) % 46), heading: ((i % 9) - 4) * 0.1, pitch: ((i % 7) - 3) * 0.2, roll: ((i % 11) - 5) * 0.6 };
      jetBasis(track, p, P, F, U, fr);
      assert.ok(Math.abs(F.length() - 1) < 1e-9 && Math.abs(U.length() - 1) < 1e-9 && Math.abs(F.dot(U)) < 1e-9, `${id} frame ${i}`);
      jetToWorld(track, p.t, p.x, p.y, Q, createTrackFrame());
      assert.ok(P.distanceTo(Q) < 1e-9);
      // the roll turns the right wing down for a positive value
      const R = new Vector3().crossVectors(F, U), F0 = new Vector3(), U0 = new Vector3();
      jetBasis(track, { ...p, roll: 0 }, Q, F0, U0, fr);
      const R0 = new Vector3().crossVectors(F0, U0);
      assert.ok(Math.abs(R.dot(U0) - -Math.sin(p.roll)) < 1e-9, 'positive roll: right wing down');
      assert.ok(Math.abs(R.dot(R0) - Math.cos(p.roll)) < 1e-9);
    }
  }
  for (const k of ['open', 'halfpipe', 'tunnel', 'split']) assert.ok(seen.has(k), `profile ${k} sampled`);
});

test('roll: the end of a real barrel roll interpolates the short way, never more than the frame share of the arc', () => {
  const race = jetRace(course('cyber_grid-novice-01')), inp = createInputState(), me = race.racers[0];
  while (race.time < 2) { Object.assign(inp, createInputState()); race.step(inp); race.drainEvents(() => {}); }
  let prev = me.roll, rolled = false, maxStep = 0, wrapped = false;
  for (let k = 0; k < 120; k++) {
    Object.assign(inp, createInputState()); if (k === 0) inp.roll = 1;
    race.step(inp); race.drainEvents(() => {});
    if (me.barrelTimer > 0) rolled = true;
    const cur = me.roll; let arc = cur - prev; arc -= 2 * Math.PI * Math.round(arc / (2 * Math.PI));
    if (Math.abs(cur - prev) > Math.PI) wrapped = true;
    for (const a of [0.25, 0.5, 0.75, 1]) {
      const v = shortRoll(prev, cur, a), moved = v - prev;
      assert.ok(Math.abs(moved - a * arc) < 1e-12 && Math.abs(moved) <= Math.abs(arc) + 1e-12);
    }
    maxStep = Math.max(maxStep, Math.abs(arc));
    prev = cur;
  }
  assert.ok(rolled, 'the roll ran');
  assert.ok(wrapped, 'the state stepped by about 2π at the end of the roll');
  assert.ok(maxStep < 2 * Math.PI * FIXED_DT / J.ROLL_TIME * 1.6, `largest step ${maxStep}`);
});

/** A view of a jet flying along one bound of the corridor, for the camera. */
function boundRun(track, which, steer = 0) {
  const race = jetRace(track), tk = race.tk, jt = tk.jet, cam = new PerspectiveCamera(70, 16 / 9, 0.3, 6000), rig = createCameraRig(cam);
  rig.setMode('CHASE');
  const player = { t: 0, x: 0, y: 0, heading: 0, pitch: 0, roll: 0, suspension: 0, speed: 110, vx: 0, vy: 0, yawSlip: 0, boostTimer: 0, steer, barrelTimer: 0, boundary: 0, jet: true };
  const view = { track, player, corridor: tk, speedScale: 1 };
  const P = new Vector3(), fr = createTrackFrame(), CAN = { rho: 0, cy: 0 };
  let worst = Infinity, bank = 0, n = 0;
  for (let k = 0; k < tk.N * 2; k++) {
    const i = k % tk.N, q = i, f = tk.track.frames[i], W = tk.W[i];
    const floor = f.isGap ? J.Y_MIN : deckHeight(f.profileType, W, tk.blend[i], 0, tk.lift[i]) + J.Y_MIN;
    player.t = i / tk.N;
    player.x = which === 'left' ? -jt.xs[i] : which === 'right' ? jt.xs[i] : 0;
    player.y = which === 'top' ? jt.yh[i] : which === 'bottom' ? Math.max(floor, f.isGap ? J.Y_MIN : deckHeight(f.profileType, W, tk.blend[i], player.x, tk.lift[i]) + J.Y_MIN) : 8;
    rig.update(view, 1 / 60); n++;
    bank = Math.max(bank, Math.abs(rig.jetBank));
    const c = rig.jetPoint, qc = c.s / tk.ds, ic = Math.min(tk.N - 1, Math.floor(qc)), fc = tk.track.frames[ic], Wc = sample(tk.W, qc), bc = sample(tk.blend, qc);
    // inside the walls, above the deck, inside a tube
    assert.ok(Math.abs(c.x) <= sample(jt.xs, qc) + J.SIDE_MARGIN - JC.SIDE_IN + 1e-9, `side at ${i}`);
    if (!fc.isGap) { const gap = c.y - deckHeight(fc.profileType, Wc, bc, c.x, sample(tk.lift, qc)); worst = Math.min(worst, gap); assert.ok(gap >= JC.DECK_CLEAR - 1e-9, `deck at ${i}: ${gap}`); }
    if (jt.tube[ic]) { canopy(Wc, bc, CAN); assert.ok(Math.hypot(c.x, c.y - CAN.cy) <= CAN.rho - JC.TUBE_CLEAR + 1e-9, `tube at ${i}`); }
    // and the camera is where that point is
    jetToWorld(track, c.s / tk.L, c.x, c.y, P, fr);
    assert.ok(cam.position.distanceTo(P) < 1e-6);
  }
  return { worst, bank, n };
}

test('chase camera: inside deck, tube and walls for a jet flown along every bound of a circuit and a jet course with a tunnel', () => {
  for (const id of ['cyber_grid-pro-03', 'jet-cyber_grid-pro-01']) {
    const track = course(id);
    if (id.startsWith('jet-')) { const race = jetRace(track); assert.ok(race.tk.jet.tube.some((v) => v === 1), 'the jet course has a tube'); }
    for (const which of ['left', 'right', 'top', 'bottom', 'centre']) boundRun(track, which);
  }
});

test('chase camera: its bank follows a quarter of the jet bank and never passes 16 degrees with the steady roll camera', () => {
  const r = boundRun(course('cyber_grid-novice-01'), 'centre', 1);
  assert.ok(r.bank <= 16 * DEG + 1e-12, `bank ${r.bank / DEG}`);
  assert.ok(r.bank > 15.5 * DEG, 'a full stick reaches the limit');
});
