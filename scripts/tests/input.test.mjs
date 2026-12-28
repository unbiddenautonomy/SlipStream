// Keyboard and gamepad input (plan 06 section 6.2 and its test vectors; 07 slice 8).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInputState, KEYMAP } from '../../src/contracts.js';
import { createInput, shape, trigger } from '../../src/ui/input.js';

/** A fake event target and a fake navigator with one settable list of pads. */
function rig() {
  const listeners = new Map();
  const target = {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn); },
  };
  const fire = (type, init = {}) => {
    const ev = { type, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, target: { tagName: 'CANVAS' }, prevented: false, preventDefault() { this.prevented = true; }, ...init };
    for (const fn of listeners.get(type) || []) fn(ev);
    return ev;
  };
  const nav = { pads: [], getGamepads() { return this.pads; } };
  const input = createInput(target, nav);
  const key = (code, down = true, init = {}) => fire(down ? 'keydown' : 'keyup', { code, ...init });
  const sample = () => input.sample(createInputState());
  return { input, nav, key, fire, sample, listeners };
}
/** A standard-mapping pad: 17 buttons, 4 axes. */
function pad(init = {}) {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
  const p = { id: 'Test Pad (standard)', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons, ...init };
  return p;
}
const press = (p, i, value = 1) => { p.buttons[i] = { pressed: value > 0.5, value }; };
const close = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('shape and trigger: the vectors of 06 section 6.2', () => {
  for (const a of [0, 0.1, 0.15]) assert.equal(shape(a), 0);
  assert.ok(close(shape(0.3625), 0.125));
  assert.ok(close(shape(0.575), 0.353553));
  assert.ok(close(shape(0.7875), 0.649519));
  assert.equal(shape(1), 1); assert.equal(shape(1.2), 1);
  assert.ok(close(shape(-0.575), -0.353553));
  assert.equal(trigger({ value: 0.04 }), 0); assert.equal(trigger({ value: 0.5 }), 0.5); assert.equal(trigger({ value: 1.3 }), 1);
});

test('merge: A held with the stick at 0.575 steers -0.646447; D held steers 1; triggers and keys take the max', () => {
  const r = rig(), p = pad();
  r.nav.pads = [p];
  p.axes[0] = 0.575;
  r.key('KeyA');
  r.input.pollGamepad();
  assert.ok(close(r.sample().steer, -0.646447));
  r.key('KeyA', false); r.key('KeyD');
  assert.equal(r.sample().steer, 1);
  press(p, 7, 0.4); r.input.pollGamepad();
  assert.equal(r.sample().throttle, 0.4);
  r.key('KeyW');
  let s = r.sample();
  assert.equal(s.throttle, 1); assert.equal(s.pitch, -1, 'W is nose down');
  r.key('KeyW', false); p.axes[1] = -1; r.input.pollGamepad();
  s = r.sample();
  assert.equal(s.pitch, -1, 'stick forward is nose down'); assert.equal(s.throttle, 0.4);
  press(p, 5); r.input.pollGamepad();
  assert.equal(r.sample().airBrake, true);
});

test('keyboard: bound keys are prevented, repeats ignored, Ctrl and Alt never bound, text fields left alone', () => {
  const r = rig();
  assert.equal(r.key('KeyF').prevented, true);
  assert.equal(r.key('KeyF', true, { repeat: true }).prevented, true);
  assert.equal(r.sample().fire, true);
  assert.equal(r.sample().fire, false, 'an edge is delivered to one step only');
  r.key('KeyF', false);
  assert.equal(r.key('KeyF', true, { ctrlKey: true }).prevented, false);
  assert.equal(r.sample().fire, false);
  assert.equal(r.key('KeyW', true, { target: { tagName: 'INPUT' } }).prevented, false);
  assert.equal(r.sample().throttle, 0);
  assert.equal(r.key('KeyQ').prevented, false, 'unbound keys pass through');
});

test('a key press and a pad press of the same action in one frame give one edge', () => {
  const r = rig(), p = pad();
  r.nav.pads = [p];
  r.key('KeyF'); press(p, 2); r.input.pollGamepad();
  assert.equal(r.sample().fire, true);
  assert.equal(r.sample().fire, false);
  r.key('KeyC'); press(p, 12); r.input.pollGamepad();
  assert.equal(r.input.consumeAction('camera'), true);
  assert.equal(r.input.consumeAction('camera'), false);
});

test('one press of pad button 2 fires exactly once whether 0, 1 or 3 samples follow the poll', () => {
  for (const samplesPerFrame of [0, 1, 3]) {
    const r = rig(), p = pad();
    r.nav.pads = [p];
    let fires = 0;
    // frame 1: the button goes down; then it stays down for 4 more frames; then a frame with one step
    press(p, 2);
    for (let frame = 0; frame < 5; frame++) {
      r.input.pollGamepad();
      for (let k = 0; k < samplesPerFrame; k++) if (r.sample().fire) fires++;
    }
    press(p, 2, 0); r.input.pollGamepad();
    if (r.sample().fire) fires++;
    assert.equal(fires, 1, `${samplesPerFrame} samples per frame`);
  }
});

test('a pad whose mapping is not standard is ignored and the next standard one is used', () => {
  const r = rig();
  const odd = pad({ id: 'Odd Pad', mapping: '' }), std = pad({ id: 'Std Pad', index: 1 });
  press(odd, 7); odd.axes[0] = 1;
  r.nav.pads = [odd];
  r.input.pollGamepad();
  assert.equal(r.input.padId, null);
  assert.equal(r.sample().throttle, 0); assert.equal(r.sample().steer, 0);
  r.nav.pads = [odd, null, std];
  press(std, 7, 0.75);
  r.input.pollGamepad();
  assert.equal(r.input.padId, 'Std Pad');
  assert.equal(r.sample().throttle, 0.75);
  assert.equal(r.sample().steer, 0);
});

test('losing the pad clears every pad value and padId; a pad that appears later is picked up', () => {
  const r = rig(), p = pad();
  r.nav.pads = [p];
  p.axes[0] = 1; p.axes[1] = 1; press(p, 7); press(p, 6); press(p, 0); press(p, 1);
  r.input.pollGamepad();
  let s = r.sample();
  assert.equal(s.steer, 1); assert.equal(s.throttle, 1); assert.equal(s.airBrake, true); assert.equal(s.overdrive, true);
  r.nav.pads = [null];
  r.input.pollGamepad();
  assert.equal(r.input.padId, null);
  s = r.sample();
  assert.deepEqual([s.steer, s.pitch, s.throttle, s.brake, s.airBrake, s.overdrive], [0, 0, 0, 0, false, false]);
  r.nav.pads = [Object.assign(pad(), { connected: false })];
  r.input.pollGamepad();
  assert.equal(r.input.padId, null);
  r.nav.pads = [pad()];
  r.input.pollGamepad();
  assert.equal(r.input.padId, 'Test Pad (standard)');
});

test('holding a key through a window blur clears it', () => {
  const r = rig();
  r.key('KeyW'); r.key('KeyD'); r.key('KeyE');
  let s = r.sample();
  assert.equal(s.throttle, 1); assert.equal(s.steer, 1); assert.equal(s.overdrive, true);
  r.fire('blur');
  s = r.sample();
  assert.equal(s.throttle, 0); assert.equal(s.steer, 0); assert.equal(s.overdrive, false);
});

test('UI actions: every KEYMAP UI key sets its edge; menu keys and pad menu buttons set menu edges', () => {
  const r = rig(), p = pad();
  r.nav.pads = [p];
  for (const [code, name] of [['KeyC', 'camera'], ['Escape', 'pause'], ['KeyM', 'mute'], ['KeyN', 'musicToggle'], ['KeyG', 'ghostToggle'], ['Backquote', 'debugOverlay'], ['KeyB', 'garage'], ['KeyP', 'photoMode']]) {
    r.key(code);
    assert.equal(r.input.consumeAction(name), true, name);
    assert.equal(r.input.consumeAction(name), false, name);
  }
  r.key('Enter'); assert.equal(r.input.consumeAction('enter'), true);
  press(p, 0); r.input.pollGamepad(); assert.equal(r.input.consumeAction('menuOk'), true);
  press(p, 13); r.input.pollGamepad(); assert.equal(r.input.consumeAction('menuDown'), true);
  press(p, 9); r.input.pollGamepad(); assert.equal(r.input.consumeAction('pause'), true);
  assert.throws(() => r.input.consumeAction('fly'));
  r.input.dispose();
  assert.equal([...r.listeners.values()].reduce((n, s) => n + s.size, 0), 0, 'dispose removes the listeners');
});

test('Stage 5: KEYMAP.photoMode is P, the same key as the deprecated reservedPhotoMode', () => {
  assert.deepEqual([...KEYMAP.photoMode], ['KeyP']);
  assert.deepEqual([...KEYMAP.reservedPhotoMode], [...KEYMAP.photoMode]);
});

test('look keys: 1 to 4 pick a theme, 0 resets, V cycles quality; a digit typed into a text field changes no look', () => {
  const r = rig();
  for (const [code, name] of [['Digit1', 'theme1'], ['Digit2', 'theme2'], ['Digit3', 'theme3'], ['Digit4', 'theme4'], ['Digit0', 'themeReset'], ['KeyV', 'qualityCycle']]) {
    r.key(code);
    assert.equal(r.input.consumeAction(name), true, name);
    assert.equal(r.input.consumeAction(name), false, name);
  }
  r.key('Digit2', true, { target: { tagName: 'INPUT' } });
  assert.equal(r.input.consumeAction('theme2'), false, 'typed into the seed field');
  r.key('Digit3', true, { target: { tagName: 'DIV', closest: (sel) => (sel === '[data-own-keys]' ? {} : null) } });
  assert.equal(r.input.consumeAction('theme3'), false, 'inside the Studio panel');
});

test('no navigator or no getGamepads: polling does nothing', () => {
  const a = createInput(null, undefined), b = createInput(null, {});
  a.pollGamepad(); b.pollGamepad();
  assert.equal(a.padId, null); assert.equal(b.padId, null);
  assert.equal(a.sample(createInputState()).throttle, 0);
});

test('Stage 4 roll: the roll keys, a double tap of one steer key, pad stick presses; one step each, never from a held turn', () => {
  const r = rig();
  r.key('KeyX'); assert.equal(r.sample().roll, 1); assert.equal(r.sample().roll, 0);
  r.key('KeyX', false); r.key('KeyZ'); assert.equal(r.sample().roll, -1); r.key('KeyZ', false);
  // two short presses of the same key inside DOUBLE_TAP
  r.key('KeyA', true, { timeStamp: 1000 }); r.key('KeyA', false, { timeStamp: 1080 });
  assert.equal(r.sample().roll, 0);
  r.key('KeyA', true, { timeStamp: 1200 });
  const s = r.sample(); assert.equal(s.roll, -1); assert.equal(s.steer, -1);
  assert.equal(r.sample().roll, 0);
  r.key('KeyA', false, { timeStamp: 1300 });
  // too slow, two different keys, a key repeat, and a held turn tapped again: no roll
  r.key('KeyD', true, { timeStamp: 2000 }); r.key('KeyD', false, { timeStamp: 2080 }); r.key('KeyD', true, { timeStamp: 2300 }); assert.equal(r.sample().roll, 0); r.key('KeyD', false, { timeStamp: 2400 });
  r.key('KeyD', true, { timeStamp: 3000 }); r.key('KeyD', false, { timeStamp: 3050 }); r.key('ArrowRight', true, { timeStamp: 3100 }); assert.equal(r.sample().roll, 0); r.key('ArrowRight', false, { timeStamp: 3900 });
  r.key('KeyD', true, { timeStamp: 5000 }); r.key('KeyD', true, { timeStamp: 5100, repeat: true }); assert.equal(r.sample().roll, 0);
  r.key('KeyD', false, { timeStamp: 5600 }); r.key('KeyD', true, { timeStamp: 5700 }); assert.equal(r.sample().roll, 0); r.key('KeyD', false, { timeStamp: 5750 });
  // the next short pair still works, and the setting turns the double tap off but not the roll keys
  r.key('ArrowRight', true, { timeStamp: 7000 }); r.key('ArrowRight', false, { timeStamp: 7060 }); r.key('ArrowRight', true, { timeStamp: 7150 }); assert.equal(r.sample().roll, 1); r.key('ArrowRight', false, { timeStamp: 7200 });
  r.input.setDoubleTap(false);
  r.key('KeyA', true, { timeStamp: 8000 }); r.key('KeyA', false, { timeStamp: 8060 }); r.key('KeyA', true, { timeStamp: 8150 }); assert.equal(r.sample().roll, 0); r.key('KeyA', false, { timeStamp: 8200 });
  r.key('KeyZ'); assert.equal(r.sample().roll, -1); r.key('KeyZ', false);
  // pad: stick presses, edge only
  const p = pad(); r.nav.pads = [p];
  press(p, 11); r.input.pollGamepad(); assert.equal(r.sample().roll, 1);
  r.input.pollGamepad(); assert.equal(r.sample().roll, 0);
  press(p, 11, 0); press(p, 10); r.input.pollGamepad(); assert.equal(r.sample().roll, -1);
});

test('a jet has its own keys for speed and height: W and S never tip the nose, Up and Down never touch the speed', () => {
  const r = rig(), p = pad(), jet = () => { const s = r.input.sample(createInputState(), true); return [s.throttle, s.brake, s.pitch]; };
  const held = (code, read) => { r.key(code); const v = read(); r.key(code, false); return v; };
  const car = () => { const s = r.sample(); return [s.throttle, s.brake, s.pitch]; };
  assert.deepEqual(held('KeyW', jet), [1, 0, 0]); assert.deepEqual(held('KeyS', jet), [0, 1, 0]);
  assert.deepEqual(held('ArrowUp', jet), [0, 0, -1]); assert.deepEqual(held('ArrowDown', jet), [0, 0, 1]);
  for (const code of ['KeyW', 'ArrowUp']) assert.deepEqual(held(code, car), [1, 0, -1], 'a car keeps both');
  for (const code of ['KeyS', 'ArrowDown']) assert.deepEqual(held(code, car), [0, 1, 1]);
  r.nav.pads = [p]; press(p, 7, 0.6); p.axes[1] = 1; r.input.pollGamepad();
  assert.deepEqual(jet(), [0.6, 0, 1], 'a pad: the triggers are the speed, the stick is the height');
});

// ------------------------------------------------------------------------------------------------ touch (mobile plan 5.1)
test('touch: at rest it changes nothing; its values merge with the keys and the pad; edges arrive once', () => {
  const { input, nav, key, sample } = rig();
  assert.deepEqual(sample(), createInputState());
  Object.assign(input.touch, { steer: -0.5, pitch: 0.4, throttle: 1, airBrake: true, overdrive: true });
  assert.deepEqual(sample(), { ...createInputState(), steer: -0.5, pitch: 0.4, throttle: 1, airBrake: true, overdrive: true });
  key(KEYMAP.steerRight[0]);                                        // a key takes over and lets the touch values go
  assert.equal(input.lastDevice, 'keys');
  input.useDevice('touch'); input.touch.steer = -0.25;
  assert.equal(sample().steer, 0.75);
  key(KEYMAP.steerRight[0], false);
  input.press('fire'); input.press('rollLeft'); input.press('pause');
  const a = sample(); assert.deepEqual([a.fire, a.roll], [true, -1]);
  const b = sample(); assert.deepEqual([b.fire, b.roll], [false, 0]);
  assert.equal(input.consumeAction('pause'), true); assert.equal(input.consumeAction('pause'), false);
  assert.throws(() => input.press('throttle'));
  assert.equal(nav.pads.length, 0);
});

test('touch: the device used last wins, and losing the touch lets go of its values', () => {
  const { input, nav, key, sample } = rig();
  input.useDevice('touch'); input.touch.throttle = 1; input.touch.overdrive = true;
  nav.pads = [pad()]; input.pollGamepad();
  assert.equal(input.lastDevice, 'touch', 'a pad that only lies there takes nothing');
  assert.equal(sample().throttle, 1);
  nav.pads = [pad({ axes: [0.9, 0, 0, 0] })]; input.pollGamepad();
  assert.equal(input.lastDevice, 'pad');
  assert.deepEqual([sample().throttle, sample().overdrive], [0, false]);
  nav.pads = [pad()]; input.pollGamepad();
  input.useDevice('touch'); input.touch.brake = 1;
  key('KeyQ'); assert.equal(input.lastDevice, 'touch', 'an unbound key is no driving');
  key('KeyW', true, { target: { tagName: 'INPUT' } }); assert.equal(input.lastDevice, 'touch', 'nor is typing');
  key('KeyW'); assert.equal(input.lastDevice, 'keys'); assert.equal(sample().brake, 0);
});
