// The phone's vibration (src/ui/haptics.js): which race events buzz, and that nothing breaks where there is none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RACE_EVENTS as E } from '../../src/contracts.js';
import { HAPTIC, hapticFor, createHaptics } from '../../src/ui/haptics.js';
import { DEFAULT_SETTINGS } from '../../src/engine/storage.js';

const ev = (type, racerId = 0, value = 0, detail = '') => ({ type, racerId, time: 1, value, detail, otherId: -1 });

test('haptics: only what happens to the player buzzes, and a wreck is the strongest', () => {
  assert.equal(hapticFor(ev(E.GO, -1)), HAPTIC.go);
  assert.equal(hapticFor(ev(E.WRECK)), HAPTIC.wreck); assert.equal(hapticFor(ev(E.HIT)), HAPTIC.hit); assert.equal(hapticFor(ev(E.BUMP)), HAPTIC.hit);
  assert.equal(hapticFor(ev(E.JUMP_LAND, 0, 9, 'hard')), HAPTIC.land); assert.equal(hapticFor(ev(E.JUMP_LAND, 0, 1, 'hop')), null);
  assert.equal(hapticFor(ev(E.DRIFT_RELEASE, 0, 2)), HAPTIC.turbo); assert.equal(hapticFor(ev(E.DRIFT_RELEASE, 0, 0)), null, 'no turbo, no buzz');
  for (const type of Object.values(E)) if (type !== E.GO) assert.equal(hapticFor(ev(type, 3, 2, 'hard')), null, `a rival's ${type}`);
  for (const type of [E.LAP, E.WALL_SCRAPE, E.SLIPSTREAM, E.NEAR_MISS, E.FLOW_UP]) assert.equal(hapticFor(ev(type)), null, `${type} happens too often to buzz`);
  const total = (p) => [].concat(p).reduce((a, b) => a + b, 0);
  for (const [k, p] of Object.entries(HAPTIC)) { assert.ok(total(p) > 0 && total(p) <= 200, k); assert.ok(total(HAPTIC.wreck) >= total(p)); }
});

test('haptics: off by the setting, silent where the browser has no vibration, and a refusal is swallowed', () => {
  const calls = [], nav = { vibrate: (p) => { calls.push(p); return true; } }, settings = { ...DEFAULT_SETTINGS };
  assert.equal(settings.haptics, true);
  const h = createHaptics(settings, nav); assert.equal(h.can, true);
  h.pulse(HAPTIC.tap); h.pulse(null); assert.deepEqual(calls, [HAPTIC.tap]);
  settings.haptics = false; h.pulse(HAPTIC.hit); assert.equal(calls.length, 1);
  const none = createHaptics({ haptics: true }, {}); assert.equal(none.can, false); none.pulse(HAPTIC.hit);
  createHaptics({ haptics: true }, { vibrate() { throw new Error('NotAllowedError'); } }).pulse(HAPTIC.hit);
});
