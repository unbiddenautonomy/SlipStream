// The phone's UI rules that need no browser (mobile plan sections 4 to 7): which screens get the phone layout, menu labels
// without keys, and a phone stylesheet that a computer never sees.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isCompact, needsTurn } from '../../src/ui/device.js';
import { createStorage, loadSettings, saveSettings } from '../../src/engine/storage.js';
import { RESULT_ITEMS, resultItems, touchLabel, pauseItems, JET_KEYS, JET_TILT, JET_TOUCH } from '../../src/ui/hud.js';

test('the phone layout: small touch screens only; a computer window of any size keeps the desktop layout', () => {
  for (const [w, h] of [[640, 312], [844, 390], [932, 430], [390, 844], [744, 1133]]) assert.equal(isCompact({ touch: true, w, h }), true, `${w} x ${h}`);
  for (const [w, h] of [[1180, 820], [1024, 768]]) assert.equal(isCompact({ touch: true, w, h }), false, `tablet ${w} x ${h}`);
  for (const [w, h] of [[640, 312], [390, 844], [1920, 1080]]) assert.equal(isCompact({ touch: false, w, h }), false, `computer ${w} x ${h}`);
  assert.equal(needsTurn({ touch: true, w: 390, h: 844 }), true);
  assert.equal(needsTurn({ touch: true, w: 844, h: 390 }), false);
  assert.equal(needsTurn({ touch: true, w: 820, h: 1180 }), true);
  assert.equal(needsTurn({ touch: false, w: 390, h: 844 }), false);
});

test('menu labels name no key on touch, and the jet card names the on-screen controls', () => {
  const all = [...RESULT_ITEMS, ...resultItems({ cup: { done: true } }), ...resultItems({ cup: { done: false } })].map((x) => touchLabel(x[0]));
  assert.deepEqual(all, ['Restart', 'Studio', 'Share', 'Cups', 'Studio', 'Share', 'Next race', 'Cups', 'Share']);
  assert.equal(touchLabel('Flight assist: ON (next race)'), 'Flight assist: ON (next race)');
  const says = (card) => card.map((r) => r.join(' ')).join(' ').toLowerCase();
  for (const word of ['bank', 'climb', 'roll', 'overdrive', 'fire', 'absorb', 'brake']) for (const card of [JET_KEYS, JET_TOUCH, JET_TILT]) assert.ok(says(card).includes(word), word);
});

test('pause menu on touch: the controls and, in Tilt, the gas switch; a computer never sees them', () => {
  const keys = (jet, s, touch) => pauseItems(jet, s, touch).slice(3).map((x) => x[1]).join(' '), tilt = { controlMode: 'tilt' };
  assert.equal(keys(false, tilt, false), '');
  assert.equal(keys(false, {}, true), 'controlMode'); assert.equal(keys(false, tilt, true), 'controlMode tiltGas');
  assert.equal(keys(true, tilt, true), 'controlMode flightAssist invertPitch rollCamera');
  assert.deepEqual(pauseItems(false, { controlMode: 'tilt', tiltGas: true }, true).slice(3).map((x) => x[0]), ['Controls: TILT', 'Tilt gas: ON']);
});

test('settings: old saves get Touch, a bad value falls back, a choice is kept', () => {
  const st = createStorage(null), read = () => { const s = loadSettings(st); return [s.controlMode, s.tiltGas]; };
  assert.deepEqual(read(), ['touch', false]);
  saveSettings({ ...loadSettings(st), controlMode: 'tilt', tiltGas: true }, st); assert.deepEqual(read(), ['tilt', true]);
  saveSettings({ ...loadSettings(st), controlMode: 'mind', tiltGas: 'yes' }, st); assert.deepEqual(read(), ['touch', false]);
});

test('mobile.css: every rule is scoped to .touch or .compact, or styles a node only the phone shows', () => {
  const css = fs.readFileSync(new URL('../../src/ui/mobile.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1].trim());
  assert.ok(selectors.length > 60);
  // a comma inside :is() does not separate selectors
  const own = /^(:root$|\.(touch-layer|tc|tc-[a-z]+|rotate-[a-z]+)\b)/, scoped = /^(:is\(\.touch, \.compact\)|\.compact\b|\.touch )/;
  for (const list of selectors) for (const s of list.split(/,(?![^(]*\))/).map((x) => x.trim())) assert.ok(own.test(s) || scoped.test(s), s);
});
