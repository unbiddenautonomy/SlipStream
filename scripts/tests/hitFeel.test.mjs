// scripts/tests/hitFeel.test.mjs — how a contact looks, sounds and shakes (engine/hitFeel.js): one scale of force for the
// camera, the sparks and smoke, the sound and the buzz; and that no contact is shown twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Color, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { RACE_EVENTS as EV, OBSTACLE_KINDS, WEAPONS, createRaceEvent, createTrackFrame } from '../../src/contracts.js';
import { TUNING } from '../../src/engine/tuning.js';
import { createFeel, felt, forceOf, hitFeel } from '../../src/engine/hitFeel.js';
import { markContact } from '../../src/engine/impact.js';
import { createCameraRig } from '../../src/render/cameraRig.js';
import { createContactFx, CONTACT_FX } from '../../src/render/contactFx.js';
import { createSmoke, smokeLight, SMOKE } from '../../src/render/smoke.js';
import { BLOOM_GUARD_CAP, luminance } from '../../src/render/glow.js';
import { prepFrames } from '../../src/render/roadProfile.js';
import { hapticForContact } from '../../src/ui/haptics.js';
import { createAudio } from '../../src/engine/audio.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { fakeAudioContextClass } from '../lib/fakeAudio.mjs';
import { crash as crashRun, meet, rigBase, SITE_S, pairRig } from '../lib/impactChecks.mjs';

const K = TUNING.contact, KI = TUNING.camera.KICK;
const rec = (kind, strength, o = {}) => ({ time: 1, kind, s: 0, x: 0, ns: 0, nx: 0, strength, ...o });
const feel = (kind, strength, o) => hitFeel(rec(kind, strength, o), 0, createFeel());

test('hitFeel: the force grows with the strength, from 0 to 1, and the kind follows it', () => {
  let last = -1;
  for (let v = 0; v <= 120; v += 1) { const f = forceOf(v); assert.ok(f >= last && f >= 0 && f <= 1); last = f; }
  assert.equal(forceOf(90), 1); assert.ok(forceOf(1) < 0.1 && forceOf(10) > 0.25 && forceOf(10) < 0.4);
  for (const kind of ['rail', 'car', 'pylon', 'crusher', 'barrier_low']) {
    assert.equal(feel(kind, K.KNOCK_V - 0.1).kind, 'scrape'); assert.equal(feel(kind, K.KNOCK_V).kind, 'knock'); assert.equal(feel(kind, K.CRASH_V).kind, 'crunch');
  }
  assert.equal(feel('smash', 1).kind, 'smash'); assert.ok(feel('smash', 1).force >= 0.3, 'a clipped barricade still crashes down');
  assert.equal(feel('laser_sweep', 40).kind, 'zap'); assert.equal(feel('pulse_ring', 5).kind, 'zap');
});

test('a contact record keeps the hardest of the contacts of one moment', () => {
  const r = rec('', 0, { time: -Infinity });
  markContact(r, 2, 'pylon', 5, 1, -1, 0, 60); markContact(r, 2, 'rail', 5, 2, 0, -1, 4); markContact(r, 2.02, 'car', 5, 2, 0, -1, 9);
  assert.deepEqual([r.kind, r.strength, r.time], ['pylon', 60, 2]);
  markContact(r, 2.02, 'car', 6, 2, 0, 1, 70); assert.deepEqual([r.kind, r.time], ['car', 2.02]);
  markContact(r, 2.5, 'rail', 9, 3, 0, -1, 2); assert.deepEqual([r.kind, r.strength, r.nx], ['rail', 2, -1]);
});

test('every body contact of a car leaves a record, and its events are not shown a second time', () => {
  const ev = (type, detail = '') => createRaceEvent(type, 0, 1, 1, detail);
  for (const type of [EV.WALL_SCRAPE, EV.BUMP, EV.IMPACT]) { assert.ok(felt(ev(type), false)); assert.ok(!felt(ev(type), true), 'a jet race keeps its events'); }
  for (const kind of [...OBSTACLE_KINDS, 'car']) assert.ok(felt(ev(EV.HIT, kind), false), kind);
  for (const w of WEAPONS) assert.ok(!felt(ev(EV.HIT, w), false), `${w} keeps its flash and ring`);
  for (const type of [EV.WRECK, EV.SPIN, EV.OBSTACLE_BREAK, EV.SHIELD_BLOCK, EV.JUMP_LAND]) assert.ok(!felt(ev(type), false), type);
  // from real contacts
  const kinds = {}, slam = meet({ dx: 2.4, psiA: 0.15 }).race.contact[1]; kinds.car = slam;
  for (const kind of ['pylon', 'crusher', 'barrier_low', 'laser_sweep']) kinds[kind] = crashRun({ kind, square: 1 }).race.contact[0];
  assert.deepEqual(Object.values(kinds).map((r) => r.kind), ['car', 'pylon', 'crusher', 'smash', 'laser_sweep']);
  assert.ok(slam.nx > 0.9, 'pushed to the right'); assert.ok(kinds.pylon.ns < -0.9 && kinds.pylon.strength > 60);
  // a rail
  const race = pairRig(), c = race.racers[0], a = race.aux[0], W = race.track.getFrameAt(SITE_S(race) / race.track.length, createTrackFrame()).width;
  a.s = SITE_S(race); c.x = W / 2 - 1.2; c.speed = 80; a.psiV = 0.12; race.place(0);
  for (let k = 0; k < 30; k++) race.step(null);
  const r = race.contact[0]; assert.deepEqual([r.kind, r.ns, r.nx], ['rail', 0, -1]); assert.ok(r.strength > 5 && r.strength < 15 && Math.abs(r.x - W / 2) < 0.1);
});

/** The chase camera on the flat straight of the rig, after a contact: how far it is thrown, along and across the road. */
function thrown(f, { reduced = false, mode = 'CHASE' } = {}) {
  const track = rigBase(), cam = new PerspectiveCamera(70, 16 / 9, 0.3, 6000), rig = createCameraRig(cam), t = SITE_S({ track }) / track.length;
  const player = { t, x: 0, y: 0, heading: 0, pitch: 0, roll: 0, suspension: 0, speed: 60, vx: 0, vy: 0, yawSlip: 0, boostTimer: 0, steer: 0, barrelTimer: 0, boundary: 0, spinTimer: 0, jet: false };
  const view = { track, player };
  rig.setMode(mode); rig.setReducedMotion(reduced); rig.snap(view);
  if (f) rig.onContact(f);
  let s = 0, x = 0, trauma = 0;
  for (let k = 0; k < 180; k++) { rig.update(view, 1 / 60); const d = rig.debug; trauma = Math.max(trauma, d.trauma); if (Math.abs(d.kickS) > Math.abs(s)) s = d.kickS; if (Math.abs(d.kickX) > Math.abs(x)) x = d.kickX; }
  const d = rig.debug; assert.ok(Math.abs(d.kickS) < 1e-3 && Math.abs(d.kickX) < 1e-3, 'it comes to rest');
  assert.ok(Number.isFinite(cam.position.x + cam.quaternion.w));
  return { s, x, trauma };
}

test('camera: thrown on toward what was hit, by the force; little with reduced motion, none for a rival', () => {
  const wall = thrown(feel('pylon', 90, { ns: -1 })), left = thrown(feel('car', 10, { nx: 1 })), right = thrown(feel('car', 10, { nx: -1 })), rub = thrown(feel('car', 1, { nx: 1 }));
  assert.ok(wall.s > 0.6 && wall.s <= KI.MAX && Math.abs(wall.x) < 1e-6, `forward ${wall.s}`);
  assert.ok(left.x < -0.1 && Math.abs(left.x + right.x) < 1e-9 && Math.abs(rub.x) < 0.3 * Math.abs(left.x), `${left.x} ${rub.x}`);
  assert.ok(wall.trauma > 0.6 && rub.trauma < 0.06);
  const calm = thrown(feel('pylon', 90, { ns: -1 }), { reduced: true }); assert.ok(calm.s < 0.4 * wall.s && calm.s > 0);
  const other = thrown({ ...feel('pylon', 90, { ns: -1 }), id: 3 }); assert.deepEqual([other.s, other.x, other.trauma], [0, 0, 0]);
});

test('camera: it does not turn with a car that spins', () => {
  const track = rigBase(), cam = new PerspectiveCamera(70, 16 / 9, 0.3, 6000), rig = createCameraRig(cam), t = SITE_S({ track }) / track.length;
  const player = { t, x: 0, y: 0, heading: 0, pitch: 0, roll: 0, suspension: 0, speed: 60, vx: 0, vy: 0, yawSlip: 0, boostTimer: 0, steer: 0, barrelTimer: 0, boundary: 0, spinTimer: 1, jet: false };
  rig.setMode('CHASE'); rig.snap({ track, player }); rig.update({ track, player }, 1 / 60);
  const q = cam.quaternion.clone();
  for (let k = 0; k < 60; k++) { player.yawSlip = Math.PI * Math.sin(k / 9); rig.update({ track, player }, 1 / 60); assert.ok(cam.quaternion.angleTo(q) < 1e-3); }
});

test('sound: the four contacts sound different, louder with the force; only the player\'s, and not while the clock stands', () => {
  const made = (f, state) => {
    const Ctor = fakeAudioContextClass(state ? { state } : undefined), audio = createAudio({ AudioContext: Ctor });
    audio.unlock(); const ctx = Ctor.instances[0], n0 = ctx.nodes.length, e0 = ctx.log.length;
    audio.onContact(f);
    const nodes = ctx.nodes.slice(n0), peak = ctx.log.slice(e0).filter((e) => e.kind === 'linear').reduce((m, e) => Math.max(m, e.v), 0);
    return { sources: nodes.filter((n) => n.started).length, kinds: nodes.map((n) => n.kind + (n.type || '')).join(), peak };
  };
  const four = [feel('rail', 2), feel('car', 12), feel('pylon', 60), feel('smash', 45)].map((f) => made(f));
  assert.equal(new Set(four.map((m) => m.kinds)).size, 4, 'four different sounds');
  for (const m of four) assert.ok(m.sources > 0 && m.peak > 0 && m.peak <= 0.75, `${m.peak}`);
  assert.ok(four[2].sources > 6 && four[3].sources > 6, 'a crash has pieces that tear and fall');
  for (const kind of ['car', 'smash']) assert.ok(made(feel(kind, 20)).peak > made(feel(kind, 5)).peak);
  assert.equal(made({ ...feel('pylon', 60), id: 2 }).sources, 0);
});

test('buzz: longer with the force, none for a touch or a rival', () => {
  const total = (p) => [].concat(p).reduce((a, b) => a + b, 0);
  assert.equal(hapticForContact(feel('car', 1)), null); assert.equal(hapticForContact({ ...feel('pylon', 90), id: 1 }), null);
  assert.ok(hapticForContact(feel('car', 20)) > hapticForContact(feel('car', 5)));
  for (const f of [feel('pylon', 90), feel('smash', 50), feel('car', 80)]) assert.ok(total(hapticForContact(f)) <= 200 && total(hapticForContact(f)) > 60);
});

// ------------------------------------------------------------------------------------------------ sparks and smoke
function fx(quality = 'HIGH') {
  const track = rigBase(), def = Object.values(THEME_DEFS)[0], sparks = [], M = new Matrix4(), f = createTrackFrame(), t = SITE_S({ track }) / track.length;
  track.getFrameAt(t, f);
  M.set(f.binormal.x, f.normal.x, -f.tangent.x, f.position.x, f.binormal.y, f.normal.y, -f.tangent.y, f.position.y, f.binormal.z, f.normal.z, -f.tangent.z, f.position.z, 0, 0, 0, 1);
  const car = (o = {}) => ({ t, x: 0, y: 0, speed: 60, damage: 0, spinTimer: 0, isAirborne: false, respawnTimer: 0, ...o });
  const race = { time: 1, racers: [car(), car()], rub: [0, 1].map(() => ({ time: -Infinity, s: 0, x: 0, nx: 0, speed: 0 })), jetRace: false };
  const kit = createContactFx({ track, prep: prepFrames(track), def, ships: { getMatrix: () => M }, spray: (p, d, up, v, count, hex, size) => sparks.push({ p: p.clone(), d: d.clone(), count, size }), quality: { id: quality } });
  return { kit, race, sparks, f, s: t * track.length, run: (n, view = {}) => { for (let k = 0; k < n; k++) { race.time += 1 / 60; kit.update(race, view, 1 / 60); } } };
}

test('sparks fly from the point of the contact, away from what was hit, more of them with the force; a crash and a smash raise a cloud', () => {
  const shown = (kind, strength, o = {}) => { const g = fx(); g.run(1); g.kit.onContact(feel(kind, strength, { s: g.s, x: 1, ...o })); g.run(1); const r = { ...g, n: g.sparks.reduce((a, q) => a + q.count, 0), puffs: g.kit.stats.puffs }; g.kit.dispose(); return r; };
  const knock = shown('car', 5, { nx: -1 }), crash = shown('pylon', 80, { ns: -1 }), smash = shown('smash', 45, { ns: -1 });
  for (const q of knock.sparks) { const rel = new Vector3().subVectors(q.p, knock.f.position); assert.ok(Math.abs(rel.dot(knock.f.binormal) - 1) < 0.3 && Math.abs(rel.dot(knock.f.tangent)) < 0.7); assert.ok(q.d.dot(knock.f.binormal) < -0.5); }
  assert.ok(crash.sparks.every((q) => q.d.dot(crash.f.tangent) < -0.5), 'back from the wall');
  assert.ok(crash.n > 2 * knock.n && crash.n <= CONTACT_FX.sparks.crunch[1] + 4); assert.ok(smash.n < crash.n);
  assert.ok(knock.puffs === 0 && crash.puffs >= 4 && smash.puffs >= 4);
});

test('two cars that rub throw sparks for as long as they do; a spin smokes, a damaged car trails smoke, not into its driver\'s eyes', () => {
  const g = fx(), rub = g.race.rub[1]; g.run(1);
  for (let k = 0; k < 30; k++) { Object.assign(rub, { time: g.race.time + 1 / 60, s: g.s, x: 0.9, nx: 1, speed: 8 }); g.run(1); }
  const during = g.sparks.length; assert.ok(during >= 10 && during <= 14, `${during} bursts in half a second`);
  g.run(30); assert.ok(g.sparks.length <= during + 2, 'they stop with it');
  g.run(60); assert.equal(g.kit.stats.puffs, 0);
  g.race.racers[1].spinTimer = 1; g.run(20); assert.ok(g.kit.stats.puffs > 8); g.race.racers[1].spinTimer = 0; g.run(80); assert.equal(g.kit.stats.puffs, 0);
  g.race.racers[0].damage = 0.25; g.run(30); assert.equal(g.kit.stats.puffs, 0, 'a scratch does not smoke');
  g.race.racers[0].damage = 0.9; g.run(30, { hidePlayer: true }); assert.equal(g.kit.stats.puffs, 0, 'first person');
  const before = g.sparks.length; g.run(60); assert.ok(g.kit.stats.puffs > 5 && g.sparks.length > before);
  g.run(1); g.kit.update(null, null, 1 / 60); assert.equal(g.kit.stats.puffs, 0, 'the next race starts clean');
  g.kit.dispose();
});

test('smoke: a fixed pool, gone after its life, never bright enough to bloom', () => {
  const defs = Object.values(THEME_DEFS); assert.equal(defs.length, 4);
  for (const def of defs) { const l = luminance(smokeLight(def, new Color())); assert.ok(l >= SMOKE.light[0] - 1e-6 && 1.15 * l < BLOOM_GUARD_CAP, `${def.id} ${l}`); }
  const parent = { add() {} }, s = createSmoke({ parent, def: defs[0], count: 10 }), P = new Vector3(), look = { size: [1, 2], life: 0.5, alpha: 1, shade: 1 };
  for (let k = 0; k < 25; k++) s.puff(P, P, P, look);
  s.update(0.1); assert.equal(s.active, 10);
  s.update(0.5); assert.equal(s.active, 0);
});
