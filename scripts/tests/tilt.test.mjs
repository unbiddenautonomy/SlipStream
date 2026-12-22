// Tilt mode's rules (tiltCore.js): what the browser's angles mean with the phone in landscape, the level, the ranges.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TILT, createTiltCore, leanAngle, steerAngle, upOf } from '../../src/ui/tiltCore.js';
import { createTilt } from '../../src/ui/tilt.js';

const R = Math.PI / 180, D = 180 / Math.PI;
/**
 * The browser's beta and gamma for a phone in landscape (`angle` 90 or 270), turned `wheel` degrees like a wheel (right
 * side down) after its top edge was tipped `lean` degrees back from upright. Built from the pose, not from tiltCore.
 */
function held(wheel, lean, angle = 90) {
  // "up" in screen axes: upright and level it is +y; tipping back turns it toward the viewer (+z); the wheel turns it in the plane
  const y0 = Math.cos(lean * R), z = Math.sin(lean * R), sx = -Math.sin(wheel * R) * y0, sy = Math.cos(wheel * R) * y0;
  const s = angle === 90 ? 1 : -1, x = sy * s, y = -sx * s;                       // screen axes -> device axes
  const beta = Math.atan2(y, Math.hypot(x, z)) * D, gamma = Math.atan2(-x, z) * D;  // the spec's Z-X'-Y'' angles with cos(beta) > 0
  return [beta, gamma, angle];
}
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);
const rig = (lean = 40, angle = 90) => { const c = createTiltCore(); let t = 0; const hold = (w, l) => { for (let i = 0; i < 40; i++) c.feed(...held(w, l, angle), (t += 1 / 60)); return c; }; hold(0, lean); c.setLevel(); return { c, hold }; };

test('the angles: wheel and lean are read back in both landscapes, also through upright where the browser\'s angles jump', () => {
  for (const angle of [90, 270]) for (const lean of [-20, -1, 0, 1, 30, 60, 85]) {
    near(leanAngle(upOf(...held(0, lean, angle))), lean);
    for (const wheel of [-40, -10, 10, 40]) assert.equal(Math.sign(steerAngle(upOf(...held(wheel, lean, angle)))), Math.sign(wheel), `${angle} ${lean} ${wheel}`);
  }
  near(steerAngle(upOf(...held(25, 0))), 25);
});

test('a hard turn is no lean, and nothing jumps as the phone passes flat', () => {
  for (const lean of [0, 20, 45, 65]) for (const wheel of [-45, -20, 20, 45]) near(leanAngle(upOf(...held(wheel, lean))), lean, 1);
  let last = null;
  for (let l = 60; l <= 120; l += 0.5) { const a = leanAngle(upOf(...held(12, l))); if (last !== null) assert.ok(a - last > 0 && a - last < 1.5, `${l}: ${last} to ${a}`); last = a; }
});

test('steering: right side down turns right, symmetric, still in a resting hand, full at a comfortable angle', () => {
  for (const angle of [90, 270]) {
    const { c, hold } = rig(0, angle);
    hold(1.5, 0); assert.equal(c.read().steer, 0);
    hold(TILT.STEER_FULL + 1, 0); near(c.read().steer, 1, 1e-3);
    hold(12, 0); const r = c.read().steer; hold(-12, 0); near(c.read().steer, -r, 1e-3); assert.ok(r > 0.2 && r < 0.5);
  }
  const { c, hold } = rig(45); hold(45, 45); assert.ok(c.read().steer > 0.95, 'half flat, as on a sofa, it still reaches full steer');
});

test('lean: a jet dives forward and climbs back from however the player holds the phone; a car keeps still gas buttons', () => {
  for (const level of [10, 40, 75]) {
    const { c, hold } = rig(level);
    assert.deepEqual({ ...c.read({ jet: true }) }, { steer: 0, pitch: 0, throttle: 0, brake: 0 });
    hold(0, level + TILT.LEAN_FULL + 1); near(c.read({ jet: true }).pitch, -1, 1e-3);
    hold(0, level - TILT.LEAN_FULL - 1); near(c.read({ jet: true }).pitch, 1, 1e-3);
    assert.equal(c.read({ jet: true, gas: true }).throttle, 0, 'a jet has no gas to lean on');
  }
});

test('tilt gas: forward is gas, back is brake, never both, and level coasts', () => {
  const { c, hold } = rig(40), at = (l) => { hold(0, l); const r = c.read({ gas: true }); return [r.throttle, r.brake, r.pitch]; };
  assert.deepEqual(at(40), [0, 0, 0]);
  const full = at(50); near(full[0], 1, 1e-3); assert.deepEqual(full.slice(1), [0, 0]);
  assert.deepEqual(at(36), [0, 0, 0], 'easing off is not braking');
  const back = at(23); near(back[1], 1, 1e-3); assert.equal(back[0], 0);
  for (let l = 20; l <= 60; l++) { const [t, b] = at(l); assert.ok(t === 0 || b === 0); }
});

test('level: a race takes the lean only, the button takes both; the first reading levels by itself', () => {
  const { c, hold } = rig(40);
  hold(10, 60); c.setLevel(); assert.equal(c.read({ jet: true }).pitch, 0); assert.ok(c.read().steer > 0, 'steering stays with the horizon');
  c.setLevel(true); assert.equal(c.read().steer, 0);
  const d = createTiltCore(); assert.equal(d.ready, false); assert.equal(d.read().steer, 0);
  assert.equal(d.feed(null, null, 90, 0), false); assert.equal(d.ready, false, 'a computer sends one empty reading');
  d.feed(...held(0, 55), 0); assert.equal(d.read({ jet: true }).pitch, 0);
});

test('a phone that reports the other landscape is noticed at the level, and steers the right way', () => {
  const c = createTiltCore(), [b, g] = held(0, 20, 90); let t = 0;
  for (let i = 0; i < 40; i++) c.feed(b, g, 270, (t += 1 / 60));
  c.setLevel(); assert.equal(c.read({ jet: true }).pitch, 0);
  const [b2, g2] = held(20, 20, 90); for (let i = 0; i < 40; i++) c.feed(b2, g2, 270, (t += 1 / 60));
  assert.ok(c.read().steer > 0.3);
});

test('smoothing: noise is damped, a flick arrives within a tenth of a second', () => {
  const { c } = rig(40); let t = 10; c.feed(...held(0, 40), t);
  c.feed(...held(6, 40), t + 1 / 60); assert.ok(c.read().steer < 0.06);
  for (let i = 2; i <= 7; i++) c.feed(...held(30, 40), t + i / 60);
  const now = c.read().steer; for (let i = 8; i < 60; i++) c.feed(...held(30, 40), t + i / 60);
  assert.ok(now > 0.8 * c.read().steer);
});

// ---- the sensor (tilt.js), with a stand-in window --------------------------------------------------------------
/** A window with a sensor of the given kind; `say` answers iOS's question, `read` sends one reading. */
function phone(t, { ask = false, secure = true, sensor = true } = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const w = new EventTarget(), asked = [];
  w.isSecureContext = secure;
  if (sensor) w.DeviceOrientationEvent = ask ? { requestPermission: () => new Promise((ok, no) => asked.push({ ok, no })) } : {};
  const old = [globalThis.window, globalThis.document, globalThis.screen];
  Object.assign(globalThis, { window: w, document: { hidden: false }, screen: { orientation: { angle: 90 } } });
  t.after(() => { [globalThis.window, globalThis.document, globalThis.screen] = old; });
  const failed = [], tilt = createTilt({ onFail: (why) => failed.push(why) });
  const read = (wheel = 0, at = 1000) => { const e = new Event('deviceorientation'), [beta, gamma] = held(wheel, 40); Object.defineProperties(e, { beta: { value: beta }, gamma: { value: gamma }, timeStamp: { value: at } }); w.dispatchEvent(e); };
  return { tilt, failed, asked, read, wait: (ms) => t.mock.timers.tick(ms), settle: () => new Promise((r) => { setImmediate(r); }) };
}

test('sensor: it reads at once where nothing is asked, and stop() ends it', (t) => {
  const { tilt, failed, read, wait } = phone(t);
  tilt.start(); assert.equal(tilt.ready, false); read(0); assert.equal(tilt.ready, true);
  tilt.setLevel(); read(20, 2000); assert.ok(tilt.read().steer > 0.5);
  wait(5000); assert.deepEqual(failed, []);
  tilt.stop(); assert.equal(tilt.ready, false); read(20, 3000); assert.equal(tilt.ready, false);
});

test('sensor: iOS turns a question outside a tap down unseen, and the next tap asks; a no is reported, and choosing Tilt again asks again', async (t) => {
  const { tilt, failed, asked, read, settle } = phone(t, { ask: true });
  tilt.start(); asked[0].no(new Error('NotAllowedError')); await settle(); assert.deepEqual(failed, []);
  tilt.start(); tilt.start(); assert.equal(asked.length, 2, 'one question at a time');
  asked[1].ok('denied'); await settle(); assert.deepEqual(failed, ['refused']);
  tilt.start(); assert.equal(asked.length, 3); asked[2].ok('granted'); await settle(); read(); assert.equal(tilt.ready, true);
  tilt.stop(); tilt.start(); tilt.stop(); asked[3].ok('granted'); await settle(); read(); assert.equal(tilt.ready, false, 'Touch was chosen while the question stood');
});

test('sensor: no HTTPS, no sensor and a silent one are all "missing", each time Tilt is chosen', (t) => {
  for (const o of [{ secure: false }, { sensor: false }]) { const { tilt, failed } = phone(t, o); tilt.start(); tilt.start(); assert.deepEqual(failed, ['missing', 'missing']); t.mock.timers.reset(); }
  const { tilt, failed, wait } = phone(t);
  tilt.start(); document.hidden = true; wait(10000); assert.deepEqual(failed, [], 'a page in the background gets no readings');
  document.hidden = false; wait(1000); assert.deepEqual(failed, []); wait(1000); assert.deepEqual(failed, ['missing']);
  wait(5000); assert.equal(failed.length, 1); tilt.start(); wait(2000); assert.equal(failed.length, 2);
});
