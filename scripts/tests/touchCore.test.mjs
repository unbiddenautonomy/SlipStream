// The touch controls' rules (mobile plan sections 2, 5.2 and 9): the layout, the stick, the fingers, and the same race
// driven through GAS as through the throttle key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInputState, createRaceConfig } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { createRace } from '../../src/engine/race.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { TOUCH, axis, createTouchCore, fits, hitTest, layout, stickMove, throttleOf } from '../../src/ui/touchCore.js';

const HELD = () => ({ steer: 0, pitch: 0, throttle: 0, brake: 0, airBrake: false, overdrive: false });
const SCREENS = [
  { w: 640, h: 312 }, { w: 667, h: 331 }, { w: 750, h: 342 }, { w: 844, h: 390 }, { w: 932, h: 380 }, { w: 1180, h: 820 },
  { w: 852, h: 345, insets: { left: 59, right: 59, bottom: 21 } }, { w: 844, h: 390, insets: { left: 47, right: 47, bottom: 21 } },
];
/** Every variant a player can reach. */
function* variants() {
  for (const jet of [false, true]) for (const combat of [false, true]) for (const auto of [false, true]) for (const rev of [false, true]) {
    for (const swap of [false, true]) for (const arrows of [false, true]) for (const scale of [0.85, 1, 1.15, 1.3]) yield { jet, combat, auto, rev, swap, arrows, scale };
    for (const swap of [false, true]) for (const tiltGas of [false, true]) for (const scale of [0.85, 1, 1.15, 1.3]) yield { jet, combat, auto, rev, swap, tilt: true, tiltGas, scale };
  }
}
const at = (plan, id) => plan.buttons.find((b) => b.id === id);
const ids = (plan) => plan.buttons.map((b) => b.id).sort().join(' ');

test('layout: every variant fits every screen, clear of the readouts, and its small buttons stay a finger wide', () => {
  let n = 0;
  for (const s of SCREENS) for (const v of variants()) {
    const o = { ...s, ...v }, plan = layout(o), what = JSON.stringify(o);
    assert.ok(fits(plan, o), `fits: ${what}`);
    for (const b of plan.buttons) assert.ok(b.d >= 32, `${b.id} is ${b.d.toFixed(1)} px: ${what}`);
    if (v.scale === 1) for (const b of plan.buttons) assert.ok(b.d + 2 * TOUCH.SLOP >= 48, `${b.id}: ${what}`);
    if (plan.zone) {
      const { x0, x1, y0, y1 } = plan.zone, r = plan.rest;
      assert.ok(r.x > x0 && r.x < x1 && r.y > y0 && r.y < y1, `the stick rests in its zone: ${what}`);
      assert.ok(x0 >= TOUCH.EDGE && x1 <= s.w - TOUCH.EDGE, `edge swipes stay free: ${what}`);
    }
    n++;
  }
  assert.equal(n, SCREENS.length * 512);
});

test('layout: the buttons of a car, a jet, a combat race and auto-accelerate', () => {
  const s = SCREENS[2], top = ['camera', 'pause', 'reset'], set = (...x) => [...x, ...top].sort().join(' ');
  assert.equal(ids(layout(s)), set('gas', 'brake', 'drift', 'overdrive'));
  assert.equal(ids(layout({ ...s, combat: true })), set('gas', 'brake', 'drift', 'overdrive', 'fire', 'absorb'));
  assert.equal(ids(layout({ ...s, jet: true })), set('drift', 'roll', 'overdrive'));
  assert.equal(ids(layout({ ...s, jet: true, rev: true })), set('gas', 'roll', 'overdrive'), 'a jet revs the start too');
  assert.equal(ids(layout({ ...s, auto: true })), set('drift', 'brake', 'overdrive'));
  assert.ok(layout({ ...s, jet: true, arrows: true }).zone, 'a jet always has the stick: it needs the second axis');
  const a = layout(s), b = layout({ ...s, swap: true });
  for (const id of ['gas', 'brake', 'drift', 'overdrive']) assert.ok(Math.abs(at(a, id).x + at(b, id).x - s.w) < 1e-9, `${id} is mirrored`);
  const l = layout({ ...s, arrows: true }), m = layout({ ...s, arrows: true, swap: true });
  for (const p of [l, m]) assert.ok(at(p, 'steerLeft').x < at(p, 'steerRight').x, 'left is left on either side');
});

test('gas by itself in Tilt mode: the big button revs until GO and is DRIFT from then on, in the same place', () => {
  const s = SCREENS[2], before = layout({ ...s, tilt: true, auto: true, rev: true }), after = layout({ ...s, tilt: true, auto: true });
  assert.ok(at(before, 'gas') && !at(before, 'drift')); assert.ok(at(after, 'drift') && !at(after, 'gas'));
  assert.deepEqual({ ...at(before, 'gas'), id: 0 }, { ...at(after, 'drift'), id: 0 });
  assert.equal(ids(layout({ ...s, tilt: true, auto: true, tiltGas: true, rev: true })), ids(layout({ ...s, tilt: true, tiltGas: true })), 'leaning is the gas: nothing to rev with a thumb');
  assert.equal(ids(layout({ ...s, tilt: true, jet: true, auto: true })), ids(layout({ ...s, tilt: true, jet: true })));
});

test('layout in Tilt mode: no stick, the brake under the other thumb, LEVEL beside it', () => {
  const s = { ...SCREENS[2], tilt: true }, top = ['camera', 'pause', 'reset'], set = (...x) => [...x, ...top].sort().join(' ');
  assert.equal(ids(layout(s)), set('gas', 'drift', 'overdrive', 'brake', 'level'));
  assert.equal(ids(layout({ ...s, combat: true })), set('gas', 'drift', 'overdrive', 'brake', 'level', 'fire', 'absorb'));
  assert.equal(ids(layout({ ...s, tiltGas: true })), set('drift', 'overdrive', 'brake', 'level'), 'leaning is the gas, and revs the start');
  assert.equal(ids(layout({ ...s, jet: true })), set('roll', 'overdrive', 'drift', 'level'));
  assert.equal(ids(layout({ ...s, jet: true, rev: true })), set('gas', 'overdrive', 'drift', 'level'));
  const p = layout(s); assert.equal(p.zone, null); assert.ok(at(p, 'brake').x < 100 && at(p, 'gas').x > 650);
});

test('Tilt mode merges the lean with the buttons: BRAKE cuts any gas, ROLL follows the tilt', () => {
  const { core, out, tick, down } = rig({ tilt: true }), tilt = { steer: -0.6, pitch: 0.2, throttle: 0, brake: 0 };
  down(1, 'gas'); tick({ tilt }); assert.deepEqual([out.steer, out.pitch, out.throttle], [-0.6, 0.2, 1]);
  down(2, 'brake'); tick({ tilt }); assert.deepEqual([out.throttle, out.brake], [0, 1]);
  core.up(1); core.up(2); tick({ tilt: { ...tilt, throttle: 0.7 } }); assert.deepEqual([out.throttle, out.brake], [0.7, 0]);
  tick({ tilt: { ...tilt, brake: 0.4 } }); assert.deepEqual([out.throttle, out.brake], [0, 0.4]);
  down(2, 'brake'); tick({ tilt: { ...tilt, throttle: 0.7 } }); assert.deepEqual([out.throttle, out.brake], [0, 1]);
  const j = rig({ tilt: true, jet: true }); j.down(1, 'roll'); assert.deepEqual(j.tick({ tilt }), ['rollLeft']);
  j.down(2, 'level'); assert.deepEqual(j.tick({ tilt }), ['level']);
});

test('hit test: the nearest button wins, a rim counts, the rest of the left side steers', () => {
  const plan = layout({ ...SCREENS[2], combat: true });
  for (const b of plan.buttons) assert.equal(hitTest(plan, b.x, b.y), b.id);
  const g = at(plan, 'gas'), z = plan.zone;
  assert.equal(hitTest(plan, g.x + g.d / 2 + 6, g.y), 'gas');
  assert.equal(hitTest(plan, g.x + g.d / 2 + 6, g.y, 0), null);
  assert.equal(hitTest(plan, z.x0 + 1, z.y1 - 1), 'stick');
  assert.equal(hitTest(plan, z.x0 - 5, z.y1 - 1), null, 'the edge belongs to the browser');
});

test('stick: dead zones, symmetry, full at the radius, and a centre that trails the thumb', () => {
  const R = 56, s = { cx: 100, cy: 200 };
  const read = (dx, dy) => { const q = { ...s }; stickMove(q, 100 + dx, 200 + dy, R); return [q.steer, q.pitch]; };
  assert.deepEqual(read(0, 0), [0, 0]);
  assert.deepEqual(read(5, 0), [0, 0]);
  assert.equal(read(R, 0)[0], 1); assert.equal(read(-R, 0)[0], -1);
  assert.equal(read(30, 0)[0], -read(-30, 0)[0]);
  assert.equal(read(40, 15)[1], 0, 'steering with a slightly slanted thumb never tilts the car');
  assert.equal(read(0, R)[1], 1, 'thumb down: nose up, as on a pad'); assert.equal(read(0, -R)[1], -1);
  let last = 0; for (let dx = 6; dx <= R; dx++) { const v = read(dx, 0)[0]; assert.ok(v > last); last = v; }
  assert.equal(axis(2, 0.1), 1);
  const q = { ...s }; stickMove(q, 260, 200, R);
  assert.equal(q.cx, 260 - R, 'the centre trailed');
  stickMove(q, 260 - R - 20, 200, R); assert.ok(q.steer < 0, 'so turning back is immediate');
});

function rig(o = {}) {
  const core = createTouchCore(), plan = layout({ ...SCREENS[2], combat: true, ...o }), out = HELD();
  core.setPlan(plan);
  const tick = (s = {}) => core.tick(out, { phase: 'racing', isOverdrive: false, dt: 1 / 60, ...s });
  const to = (fn) => (pid, id) => { const b = at(plan, id); return core[fn](pid, b.x, b.y); };
  return { core, plan, out, tick, down: to('down'), slide: to('move') };
}

test('GAS is the throttle key: nothing accelerates by itself, on the grid or in the race', () => {
  const { core, out, tick, down } = rig();
  for (const phase of ['grid', 'countdown', 'racing']) { tick({ phase }); assert.equal(out.throttle, 0, phase); }
  down(1, 'gas');
  for (const phase of ['countdown', 'racing']) { tick({ phase }); assert.equal(out.throttle, 1, phase); }
  assert.equal(out.pitch, 0, 'the throttle never pitches the car');
  core.up(1); tick(); assert.equal(out.throttle, 0);
});

test('one thumb: sliding off GAS keeps the gas, onto DRIFT it drifts, onto BRAKE it brakes instead', () => {
  const { core, out, tick, down, slide } = rig();
  down(1, 'gas'); slide(1, 'drift'); tick();
  assert.deepEqual([out.throttle, out.airBrake], [1, true]);
  slide(1, 'gas'); tick(); assert.deepEqual([out.throttle, out.airBrake], [1, false], 'back on GAS the drift is released');
  slide(1, 'brake'); tick(); assert.deepEqual([out.throttle, out.brake], [0, 1]);
  assert.equal(core.isLit('gas'), false);
  slide(1, 'absorb'); assert.deepEqual(tick(), ['absorb']); assert.deepEqual([out.throttle, out.brake], [1, 0], 'past BRAKE the gas is back');
  slide(1, 'fire'); assert.deepEqual(tick(), ['fire']); assert.deepEqual(tick(), [], 'one press per entry');
  assert.equal(out.throttle, 1);
  core.move(1, 400, 200); tick(); assert.equal(out.throttle, 1, 'off every button the thumb still holds the gas');
  core.up(1); tick(); assert.deepEqual([out.throttle, out.brake, out.airBrake], [0, 0, false]);
});

test('two fingers: DRIFT alone is the air-brake key alone; BRAKE beats GAS', () => {
  const { core, out, tick, down } = rig();
  down(2, 'drift'); tick(); assert.deepEqual([out.throttle, out.airBrake], [0, true]);
  down(1, 'gas'); tick(); assert.deepEqual([out.throttle, out.airBrake], [1, true]);
  core.up(2); down(3, 'brake'); tick(); assert.deepEqual([out.throttle, out.brake], [0, 1]);
  core.up(3); tick(); assert.equal(out.throttle, 1);
});

test('the stick takes one finger; a second one on the left side does nothing', () => {
  const { core, out, tick } = rig();
  assert.equal(core.down(1, 120, 250), 'stick'); core.move(1, 176, 250); tick(); assert.equal(out.steer, 1);
  assert.equal(core.down(2, 200, 200), null); core.up(2); tick(); assert.equal(out.steer, 1);
  core.up(1); tick(); assert.equal(out.steer, 0);
});

test('OVERDRIVE is a switch that falls back when the engine ends or refuses it', () => {
  const { core, out, tick, down } = rig();
  const press = () => { down(1, 'overdrive'); core.up(1); };
  press(); assert.deepEqual(tick(), [], 'no edge: the engine reads the held value'); assert.equal(out.overdrive, true);
  tick({ isOverdrive: true }); tick({ isOverdrive: true }); assert.equal(out.overdrive, true);
  tick(); assert.equal(out.overdrive, false, 'forced off at low charge: the next tap is a fresh press');
  press(); for (let i = 0; i < 14; i++) tick(); assert.equal(out.overdrive, true);
  for (let i = 0; i < 4; i++) tick(); assert.equal(out.overdrive, false, 'not accepted in time');
  press(); tick({ isOverdrive: true }); press(); tick({ isOverdrive: true }); assert.equal(out.overdrive, false, 'a second tap switches it off');
});

test('reset is held, fires once, and sliding off it cancels; pause and camera are single taps', () => {
  const { core, tick, down } = rig();
  down(1, 'reset'); let n = 0;
  for (let i = 0; i < 90; i++) n += tick().filter((x) => x === 'respawn').length;
  assert.equal(n, 1);
  core.up(1); down(1, 'reset'); for (let i = 0; i < 12; i++) tick();
  core.move(1, 375, 200); for (let i = 0; i < 60; i++) assert.deepEqual(tick(), []);
  core.up(1);
  down(2, 'pause'); assert.deepEqual(tick(), ['pause']); core.up(2);
  down(2, 'gas'); core.move(2, at(core.plan, 'pause').x, at(core.plan, 'pause').y); assert.deepEqual(tick(), [], 'a slide never pauses');
});

test('ROLL goes the way the thumb steers, or the last way it steered', () => {
  const { core, tick, down } = rig({ jet: true });
  core.down(9, 120, 250); core.move(9, 70, 250); down(1, 'roll'); assert.deepEqual(tick(), ['rollLeft']); core.up(1);
  core.up(9); down(1, 'roll'); assert.deepEqual(tick(), ['rollLeft']); core.up(1);
  core.down(9, 120, 250); core.move(9, 170, 250); down(1, 'roll'); assert.deepEqual(tick(), ['rollRight']);
});

test('a jet at GO: the REV finger never becomes the air-brake, and the steering thumb is not dropped', () => {
  const { core, out, tick, down } = rig({ jet: true, rev: true });
  core.down(9, 120, 250); core.move(9, 176, 250); down(1, 'gas'); tick({ phase: 'countdown' });
  assert.deepEqual([out.throttle, out.steer], [1, 1]);
  core.setPlan(layout({ ...SCREENS[2], combat: true, jet: true }), true); tick();
  assert.deepEqual([out.throttle, out.airBrake, out.steer], [0, false, 1]);
});

test('release lets go of everything', () => {
  const { core, out, tick, down } = rig();
  core.down(9, 120, 250); core.move(9, 176, 250); down(1, 'gas'); down(2, 'overdrive'); down(3, 'drift'); tick();
  core.release();
  assert.deepEqual(tick(), []); assert.deepEqual(out, HELD());
  core.move(1, 400, 200); core.up(1); tick(); assert.deepEqual(out, HELD());
});

test('auto-accelerate, if the player turns it on, starts at GO: a throttle held through the countdown stalls the start', () => {
  assert.equal(throttleOf({ gas: false, brake: false, auto: true, phase: 'countdown' }), 0);
  assert.equal(throttleOf({ gas: true, brake: false, auto: true, phase: 'countdown' }), 1);
  assert.equal(throttleOf({ gas: false, brake: false, auto: true, phase: 'racing' }), 1);
  assert.equal(throttleOf({ gas: true, brake: true, auto: true, phase: 'racing' }), 0);
});

test('a race on GAS is the race on the throttle key, step for step, the start boost included', () => {
  const track = buildTrack(getRecipe('cyber_grid-novice-01'));
  const run = (drive) => {
    const race = createRace(track, createRaceConfig({ laps: 1, aiCount: 3, raceSeed: 5 })), log = [];
    for (let k = 0; k < 120 * 12; k++) { race.step(drive(race)); race.drainEvents((e) => { if (e.type === 'launch_result' && e.racerId === 0) log.push(e.detail); }); }
    const me = race.racers[0]; return [log, me.t, me.x, me.speed, me.capacitor];
  };
  const want = (race) => race.time > -0.8;                    // rev for the last 0.8 s, then hold
  const byKey = run((race) => { const i = createInputState(); i.throttle = want(race) ? 1 : 0; return i; });
  const { core, down, tick, out } = rig({ combat: false }); let on = false;
  const byTouch = run((race) => {
    if (want(race) && !on) { on = true; down(1, 'gas'); }
    tick({ phase: race.phase, dt: 1 / 120 });
    return Object.assign(createInputState(), out);
  });
  assert.deepEqual(byKey[0], ['perfect']);
  assert.deepEqual(byTouch, byKey);
  core.release();
});
