// storage.js: versioned JSON over localStorage with an in-memory fallback (plan 04 section 4.3; 01 item D5; tests of
// 07 slice 10).
import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEYS } from '../../src/contracts.js';
import { trackKey, makeRandomRecipe } from '../../src/tracks/catalog.js';
import {
  createStorage, DEFAULT_SETTINGS, loadSettings, saveSettings, addCustomTrack, loadCustomTracks, loadBest, recordBest,
} from '../../src/engine/storage.js';
import { storeGhostLap, loadGhost, GHOST_FIELDS } from '../../src/engine/ghost.js';

/** A localStorage stand-in. `failAfter` writes succeed, then every setItem throws (the probe counts as one). */
function fakeLocalStorage({ failAfter = Infinity } = {}) {
  const m = new Map();
  let writes = 0;
  return {
    map: m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (++writes > failAfter) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; } m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

test('get returns the fallback for a missing key, unparsable text and a value whose v is not 1', () => {
  const ls = fakeLocalStorage(), st = createStorage(ls), fb = { fallback: true };
  assert.equal(st.get('nothing', fb), fb);
  ls.map.set('bad', '{not json');
  assert.equal(st.get('bad', fb), fb);
  for (const text of ['{"v":2,"a":1}', '{"a":1}', '"v"', '1', 'null', '[1]']) { ls.map.set('old', text); assert.equal(st.get('old', fb), fb, text); }
  ls.map.set('ok', '{"v":1,"a":1}');
  assert.deepEqual(st.get('ok', fb), { v: 1, a: 1 });
  assert.equal(st.set('k', { v: 1, x: [1, 2] }), true);
  assert.deepEqual(st.get('k', null), { v: 1, x: [1, 2] });
  assert.equal(st.isPersistent(), true);
  st.remove('k'); assert.equal(st.get('k', null), null);
  assert.equal(ls.map.has('slipstream.v1.probe'), false, 'the probe cleans up');
});

test('with a localStorage whose setItem throws, set returns false, get still returns the value, isPersistent() is false', () => {
  const st = createStorage(fakeLocalStorage({ failAfter: 0 }));
  assert.equal(st.set('k', { v: 1, a: 1 }), false);
  assert.deepEqual(st.get('k', null), { v: 1, a: 1 });
  assert.equal(st.isPersistent(), false);
  st.remove('k'); assert.equal(st.get('k', null), null);
  assert.doesNotThrow(() => st.remove('never'));
  // no localStorage at all: the same in-memory behaviour
  const none = createStorage(undefined);
  assert.equal(none.set('k', { v: 1 }), false); assert.deepEqual(none.get('k', null), { v: 1 }); assert.equal(none.isPersistent(), false);
});

test('a write that fails later (quota) keeps that value in memory and reports it until a write succeeds', () => {
  const ls = fakeLocalStorage({ failAfter: 2 });                  // the probe and one more write succeed
  const st = createStorage(ls);
  assert.equal(st.set('a', { v: 1, n: 1 }), true);
  assert.equal(st.set('b', { v: 1, n: 2 }), false);
  assert.equal(st.isPersistent(), false);
  assert.deepEqual(st.get('b', null), { v: 1, n: 2 }); assert.deepEqual(st.get('a', null), { v: 1, n: 1 });
  st.remove('b');
  assert.equal(st.isPersistent(), true);
  // a getItem that throws reads as missing
  const broken = createStorage({ ...fakeLocalStorage(), getItem: () => { throw new Error('denied'); } });
  assert.equal(broken.get('x', 7), 7);
  // values JSON cannot hold are refused, not thrown
  const cyclic = { v: 1 }; cyclic.self = cyclic;
  assert.equal(st.set('c', cyclic), false);
});

test('settings: missing or mistyped fields take their defaults', () => {
  const st = createStorage(fakeLocalStorage());
  assert.deepEqual(loadSettings(st), DEFAULT_SETTINGS);
  st.set(STORAGE_KEYS.settings, { v: 1, cameraMode: 'FIRST_PERSON', laps: 'five', muted: true, unknown: 3 });
  const s = loadSettings(st);
  assert.equal(s.cameraMode, 'FIRST_PERSON'); assert.equal(s.muted, true); assert.equal(s.laps, 3); assert.equal('unknown' in s, false);
  assert.equal(saveSettings({ ...s, raceCounter: 4 }, st), true);
  assert.equal(loadSettings(st).raceCounter, 4);
});

test('settings: the five jet settings load with typed defaults (Stage 4)', () => {
  const st = createStorage(fakeLocalStorage());
  const d = loadSettings(st);
  assert.deepEqual([d.vehicle, d.flightAssist, d.invertPitch, d.doubleTapRoll, d.rollCamera, d.levelCamera], ['car', true, false, true, 'steady', true]);
  st.set(STORAGE_KEYS.settings, { v: 1, vehicle: 'jet', flightAssist: false, invertPitch: true, doubleTapRoll: false, rollCamera: 'spin' });
  const s = loadSettings(st);
  assert.deepEqual([s.vehicle, s.flightAssist, s.invertPitch, s.doubleTapRoll, s.rollCamera], ['jet', false, true, false, 'spin']);
  st.set(STORAGE_KEYS.settings, { v: 1, vehicle: 'boat', flightAssist: 'yes', invertPitch: 1, doubleTapRoll: null, rollCamera: 'wobble' });
  const b = loadSettings(st);
  assert.deepEqual([b.vehicle, b.flightAssist, b.invertPitch, b.doubleTapRoll, b.rollCamera], ['car', true, false, true, 'steady'], 'words and types outside the set read as defaults');
});

test('the custom-track list keeps 50 entries, newest first, and no duplicate trackKey', () => {
  const st = createStorage(fakeLocalStorage());
  const recipes = [];
  for (let k = 0; k < 60; k++) recipes.push(makeRandomRecipe('cyber_grid', k % 4, 1000 + k));
  for (const r of recipes) addCustomTrack(r, trackKey, st);
  addCustomTrack({ ...recipes[55], name: 'again' }, trackKey, st);        // same key: moves to the front, no duplicate
  const list = loadCustomTracks(st);
  assert.equal(list.length, 50);
  assert.equal(new Set(list.map(trackKey)).size, 50);
  assert.equal(list[0].name, 'again');
  assert.equal(trackKey(list[1]), trackKey(recipes[59]));
  assert.ok(!list.some((r) => trackKey(r) === trackKey(recipes[9])), 'the oldest dropped off');
});

test('best laps keep the better time of each kind', () => {
  const st = createStorage(fakeLocalStorage());
  assert.equal(loadBest('k', st), null);
  assert.deepEqual(recordBest('k', { lapTime: 60 }, st), { lapTime: 60, totalTime: null, improvedLap: true });
  assert.deepEqual(recordBest('k', { lapTime: 61, totalTime: 190 }, st), { lapTime: 60, totalTime: 190, improvedLap: false });
  assert.deepEqual(recordBest('k', { lapTime: 59.5, totalTime: 195 }, st), { lapTime: 59.5, totalTime: 190, improvedLap: true });
  assert.deepEqual(loadBest('k', st), { lapTime: 59.5, totalTime: 190 });
});

test('the ghost index keeps 20 keys, most recent first, and removes the evicted ghost', () => {
  const st = createStorage(fakeLocalStorage());
  const lap = { lapTime: 60, n: 2, t0: 0.01, samples: new Uint16Array(2 * GHOST_FIELDS) };
  for (let k = 0; k < 21; k++) assert.equal(storeGhostLap(st, `key${k}`, lap), true);
  const idx = st.get(STORAGE_KEYS.ghostIndex, null);
  assert.equal(idx.order.length, 20);
  assert.equal(idx.order[0], 'key20'); assert.equal(idx.order.includes('key0'), false);
  assert.equal(loadGhost(st, 'key0'), null, 'evicted');
  assert.equal(st.get(STORAGE_KEYS.ghostPrefix + 'key0', null), null);
  assert.notEqual(loadGhost(st, 'key1'), null);
});
