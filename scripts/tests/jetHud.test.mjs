// The jet's HUD texts (Stage 4 prompt 8.7): the one toast a jet keeps, and a controls card
// whose keys are the keys the input map reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { KEYMAP } from '../../src/contracts.js';
import { toastFor, JET_KEYS } from '../../src/ui/hud.js';

const ev = (type, o = {}) => ({ type, racerId: 0, time: 1, value: 0, detail: '', otherId: -1, ...o });

test('hud: of a jet only leaving the corridor gets a toast', () => {
  assert.equal(toastFor(ev('wreck', { detail: 'corridor' })), 'OUT OF BOUNDS');
  for (const e of [ev('ring', { value: 4 }), ev('deflect', { detail: 'SEEKER_MISSILE', otherId: 3 }), ev('wreck', { detail: 'gap' })]) assert.equal(toastFor(e), null, e.type);
});

test('hud: the jet controls card names keys of the input map', () => {
  const code = { A: 'KeyA', D: 'KeyD', S: 'KeyS', W: 'KeyW', Z: 'KeyZ', X: 'KeyX', E: 'KeyE', F: 'KeyF', R: 'KeyR', C: 'KeyC', Shift: 'ShiftLeft', Space: 'Space', Down: 'ArrowDown', Up: 'ArrowUp' };
  const all = new Set(Object.values(KEYMAP).flat());
  for (const [keys] of JET_KEYS) for (const k of keys.match(/\b(Shift|Space|Down|Up|[A-Z])\b/g)) assert.ok(all.has(code[k]), `${k} is in KEYMAP`);
  const keysFor = (what) => JET_KEYS.find((r) => r[1].startsWith(what))[0];
  assert.equal(keysFor('speed up / brake'), 'W / S or Shift'); assert.deepEqual([KEYMAP.jetThrottle, KEYMAP.jetBrake], [['KeyW'], ['KeyS']]);
  assert.equal(keysFor('climb / dive'), 'Down / Up arrow'); assert.deepEqual([KEYMAP.jetClimb, KEYMAP.jetDive], [['ArrowDown'], ['ArrowUp']]);
  assert.ok(KEYMAP.rollLeft.includes('KeyZ') && KEYMAP.rollRight.includes('KeyX'));
});
