// The race behind the landing menu: which camera comes next, and that the cameras do their job on real tracks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PerspectiveCamera, Vector3 } from 'three';
import { createRaceConfig, createRacerState, createVehicleSpec } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { SHOTS, TILE_SHOTS, blocked, pickShot, roadHides } from '../../src/render/showCamera.js';
import { softness } from '../../src/render/filmPass.js';
import { newGuard, guardStep } from '../../src/render/cinema.js';
import { createWipe, WIPE } from '../../src/ui/wipe.js';
import { SHOW, calmTrack, createShowRace } from '../../src/render/showRace.js';
import { lerpPose, newPose } from '../../src/render/raceView.js';

const id = (p) => SHOTS[p.index].id, open = { others: [], roof: false, fork: false, gap: false, half: 9, x: 0 };

test('menu cameras: every shot has its turn on an open road', () => {
  const seen = []; let last = -1;
  for (let i = 0; i < SHOTS.length; i++) { const p = pickShot(open, last); seen.push(id(p)); last = p.index; }
  assert.deepEqual(seen, SHOTS.map((s) => s.id));
});

test('menu cameras: a shot that would show nothing is passed over', () => {
  for (let last = -1; last < SHOTS.length; last++) {
    assert.ok(!SHOTS[pickShot({ ...open, roof: true }, last).index].open, 'no camera above or beside the road under a roof');
    assert.ok(['chase', 'lead'].includes(id(pickShot({ ...open, fork: true }, last))), 'on a fork the camera stays with the car');
    assert.ok(!['lead', 'flank'].includes(id(pickShot({ ...open, gap: true }, last))), 'a gap in the road');
    assert.notEqual(id(pickShot({ ...open, post: false }, last)), 'roadside', 'no place beside the road that sees the car');
  }
  const flank = SHOTS.findIndex((s) => s.id === 'flank'), beside = { ...open, others: [{ s: 0, x: 4, v: 0 }] };
  const p = pickShot(beside, flank - 1); assert.equal(id(p), 'flank'); assert.equal(p.side, -1, 'from the side where no car is');
  const soon = pickShot({ ...open, others: [{ s: -14, x: 4, v: 5 }, { s: -14, x: -4, v: 5 }] }, flank - 1);
  assert.notEqual(id(soon), 'flank', 'two cars will be alongside in a moment');
  assert.ok(blocked(8, 3, [{ s: 5, x: 2 }])); assert.ok(!blocked(8, 3, [{ s: -12, x: 0 }]));
});

test('menu race: no light curtain, and the obstacles are numbered from 0', () => {
  const track = buildTrack(getRecipe('cyber_grid-master-02')), calm = calmTrack(track);
  assert.ok(track.obstacles.some((d) => d.kind === 'pulse_ring' || d.kind === 'laser_sweep'), 'the track has some');
  assert.ok(calm.obstacles.length && calm.obstacles.every((d, i) => d.id === i && !['pulse_ring', 'laser_sweep'].includes(d.kind)));
  assert.equal(track.obstacles[track.obstacles.length - 1].id, track.obstacles.length - 1, 'the track itself is as it was');
});

test('menu race: in every world the player\'s car stays in the picture and no car fills it', () => {
  const calls = new Set(), scene = { setObstacles: () => calls.add('obstacles'), setJetRace() {}, setFogScale() {}, onEvent() {}, update: () => calls.add('update') }, hooks = { theme: { update() {} } };
  const p = new Vector3(), q = new Vector3();
  for (const name of ['cyber_grid-pro-02', 'astral_vortex-hyper-02', 'solar_ruins-master-06', 'arctic_overdrive-master-03']) {
    const track = buildTrack(getRecipe(name)), camera = new PerspectiveCamera(50, 16 / 9, 0.1, 100);
    const config = createRaceConfig({ trackId: name, laps: 99, aiCount: 7, aiSkill: SHOW.skill, raceSeed: 5, playerSpec: createVehicleSpec() });
    const show = createShowRace({ scene, camera, track, hooks, config }); show.setFrame({ x: 0, y: 0, w: 1440, h: 560 }, 1440, 810);
    let frames = 0, lost = 0, crowded = 0, hidden = 0; const shots = new Set(); assert.equal(show.fade, 1);
    while (!show.over) {
      show.update(1 / 30); frames++; shots.add(show.shot); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
      const at = (r, out) => track.trackToWorld(r.t, r.x, r.y + 0.5, out), [me, ...rivals] = show.view.racers;
      at(me, p); assert.ok(camera.position.distanceTo(p) > 2.5, `${name}: ${show.shot} stands in the car`);
      if (rivals.some((r) => at(r, q).distanceTo(camera.position) < 2.2)) crowded++;
      if (show.shot === 'roadside' && roadHides(track, camera.position, me.t, me.x, me.y + 0.6)) hidden++;
      p.project(camera); if (!(Math.abs(p.x) < 0.95 && Math.abs(p.y) < 0.95 && p.z < 1)) lost++;
    }
    assert.ok(frames < 1000, 'the reel ends'); assert.equal(show.fade, 1);
    assert.ok(shots.size >= 3, `${name}: ${[...shots]}`);
    assert.ok(lost <= 0.02 * frames, `${name}: the car is out of the picture for ${lost} of ${frames} frames`);
    assert.ok(hidden <= 0.03 * frames, `${name}: the road hides the car for ${hidden} of ${frames} frames`);
    assert.ok(crowded <= 0.02 * frames, `${name}: a rival stands in the camera for ${crowded} of ${frames} frames`);
  }
  assert.deepEqual([...calls].sort(), ['obstacles', 'update']);
});

test('menu race: reduced motion shows one picture that does not move', () => {
  const scene = { setObstacles() {}, onEvent() {}, update() {} }, camera = new PerspectiveCamera(), track = buildTrack(getRecipe('solar_ruins-novice-01'));
  const show = createShowRace({ scene, camera, track, hooks: { theme: { update() {} } }, config: createRaceConfig({ trackId: 'x', laps: 99, aiCount: 7, raceSeed: 1, playerSpec: createVehicleSpec() }), still: true });
  show.update(1 / 60); const at = camera.position.clone(), time = show.race.time;
  for (let i = 0; i < 3000; i++) show.update(1 / 60);
  assert.equal(show.race.time, time); assert.ok(camera.position.distanceTo(at) < 1e-9); assert.equal(show.fade, 0); assert.equal(show.over, false);
});

test('a drawn pose lies between two steps, over the finish line and through a half turn too', () => {
  const before = { ...newPose(), t: 0.999, heading: 3.1, x: 1 }, r = Object.assign(createRacerState(0), { t: 0.001, x: 3, speed: 50, yawSlip: -3.1 }), out = lerpPose(before, r, 0.5, newPose());
  assert.ok(out.t < 1e-9 || out.t > 1 - 1e-9, `t ${out.t}`); assert.equal(out.x, 2);
  assert.ok(Math.abs(Math.abs(out.heading) - Math.PI) < 0.02, `heading ${out.heading}`);
});

test('menu cameras: a chosen tile has its own shots, and the camera glides to them past the car without touching it', () => {
  for (const [tile, only] of Object.entries(TILE_SHOTS)) for (let last = -1; last < SHOTS.length; last++) assert.ok(only.includes(id(pickShot(open, last, only))), tile);
  assert.ok(!SHOTS[pickShot({ ...open, roof: true }, 0, ['crane', 'roadside']).index].open, 'none of them works: any other');
  const track = buildTrack(getRecipe('solar_ruins-novice-02')), camera = new PerspectiveCamera(50, 16 / 9, 0.1, 100), p = new Vector3(), q = new Vector3();
  const config = createRaceConfig({ trackId: 'x', laps: 99, aiCount: 0, aiSkill: SHOW.skill, raceSeed: 5, playerSpec: createVehicleSpec() });
  const scene = { setObstacles() {}, setJetRace() {}, setFogScale() {}, onEvent() {}, update() {} }, show = createShowRace({ scene, camera, track, hooks: { theme: { update() {} } }, config, length: 60 });
  show.setFrame({ x: 0, y: 0, w: 1440, h: 560 }, 1440, 810);
  const car = () => track.trackToWorld(show.view.racers[0].t, show.view.racers[0].x, 0.5, p), step = (n) => { let far = 0; for (let i = 0; i < n; i++) { q.copy(camera.position).sub(car()); show.update(1 / 60); assert.ok(camera.position.distanceTo(car()) > 2.8); if (!show.cut) far = Math.max(far, q.distanceTo(camera.position.clone().sub(p))); } return far; };
  step(30); show.favour('garage'); step(120); assert.equal(show.shot, 'orbit'); assert.ok(show.focus > 3 && show.focus < 14);
  assert.ok(step(60) < 0.6, 'seen from the car the camera moves smoothly'); show.favour('garage'); assert.ok(!show.cut);
  show.favour('cups'); step(8); assert.equal(show.shot, 'orbit', 'a glance along the row moves nothing'); step(40); assert.ok(TILE_SHOTS.cups.includes(show.shot));
  show.favour(null); step(60 * 12);
});

test('film look: how soft the distance is, and when it is given up', () => {
  assert.ok(softness(33, 8, 1080) > 3 && softness(33, 8, 1080) < 0.013 * 1080 + 1e-9); assert.ok(softness(33, 30, 1080) < softness(33, 8, 1080), 'less for a car far off');
  assert.ok(softness(20, 20, 1080) > softness(45, 20, 1080), 'more for a long lens');
  const run = (g, fps, s) => { for (let t = 0; t < s; t += 1 / 30) guardStep(g, typeof fps === 'function' ? fps(g.level) : fps, 1 / 30); return g.level; };
  assert.equal(run(newGuard(), 60, 60), 2); assert.equal(run(newGuard(), 47, 60), 2);
  const weak = newGuard(); assert.equal(run(weak, 30, 5), 2, 'not at once'); assert.equal(run(weak, 30, 3), 1);
  assert.equal(run(newGuard(), (level) => [58, 34, 24][level], 60), 0, 'it helps: it stays off');
  assert.equal(run(newGuard(), (level) => [58, 52, 24][level], 60), 1, 'one step is enough');
  assert.equal(run(newGuard(), 30, 60), 2, 'a display that shows 30 a second is no slower for it');
});

test('wipe: the work is done once, under cover; with reduced motion at once', async () => {
  const made = []; const el = () => ({ className: '', setAttribute() {}, appendChild() {} }); globalThis.document = { createElement: () => { const e = el(); made.push(e); return e; } }; globalThis.requestAnimationFrame = (f) => setTimeout(f, 1);
  try {
    let n = 0; const still = createWipe(el(), { still: () => true }); still.run(() => n++); assert.equal(n, 1); assert.equal(still.busy, false);
    const w = createWipe(el()); w.run(() => { n++; assert.equal(made[2].className, 'wipe full'); }); w.run(() => { n += 10; }); assert.ok(w.busy); assert.equal(n, 1);
    await new Promise((go) => setTimeout(go, 1000 * WIPE.cover + 60)); assert.equal(n, 2); assert.equal(w.busy, false);
    await new Promise((go) => setTimeout(go, 1000 * WIPE.leave + 120)); assert.equal(made[2].className, 'wipe hidden');
  } finally { delete globalThis.document; delete globalThis.requestAnimationFrame; }
});

test('the film look stays in the menu: every way out of it takes the film pass out', () => {
  const main = fs.readFileSync('src/main.js', 'utf8'), body = (name) => { const at = main.indexOf(`\nfunction ${name}(`); assert.ok(at > 0, name); return main.slice(at, main.indexOf('\n}', at)); };
  assert.match(body('endShow'), /cinema\.off\(\)/); assert.match(body('openGarage'), /cinema\.off\(\)/, 'the garage keeps the show, but not its film pass');
  assert.match(body('toStudio'), /endShow\(\)/);
});
