// The jet mode's choices outside the race (Stage 4 prompt 8.9): which vehicle a recipe is raced with, that a Jet-Extreme
// course is never raced as a car, the records' keys, the jet's card and the pause menu's jet settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { jetCard, vehicleOf, raceable } from '../../src/ui/trackStudio.js';
import { pauseItems, PAUSE_ITEMS } from '../../src/ui/hud.js';
import { buildJetCatalog } from '../../src/tracks/jetCourses.js';
import { getRecipe, recordKey, trackKey } from '../../src/tracks/catalog.js';

const circuit = getRecipe('cyber_grid-novice-01'), course = buildJetCatalog()[0];

test('studio: a jet course takes a jet whatever the switch; a circuit takes the switch', () => {
  assert.equal(vehicleOf(course, 'car'), 'jet');
  assert.equal(vehicleOf(course, 'jet'), 'jet');
  assert.equal(vehicleOf(circuit, 'car'), 'car');
  assert.equal(vehicleOf(circuit, 'jet'), 'jet');
  assert.equal(vehicleOf(circuit, undefined), 'car');
});

test('studio: a jet course cannot be raced with Car selected; every circuit can with either', () => {
  assert.equal(raceable(course, 'car'), false);
  assert.equal(raceable(course, 'jet'), true);
  assert.equal(raceable(circuit, 'car'), true);
  assert.equal(raceable(circuit, 'jet'), true);
  assert.equal(raceable(null, 'jet'), false);
  for (const r of buildJetCatalog()) assert.equal(raceable(r, 'car'), false, r.id);
});

test('studio: best laps are read under recordKey, so a jet lap of a circuit has its own record', () => {
  assert.equal(recordKey(circuit, vehicleOf(circuit, 'car')), trackKey(circuit));
  assert.equal(recordKey(circuit, vehicleOf(circuit, 'jet')), trackKey(circuit) + '-jet2');
  assert.equal(recordKey(course, vehicleOf(course, 'car')), trackKey(course) + '-jet2');
});

test('studio: the jet card shows the fixed numbers of the prompt', () => {
  assert.equal(jetCard(), 'Jet · 110 m/s · 30 m/s² · roll 12 % · corridor drain 18 %/s');
});

test('pause menu: the five jet settings appear in a jet race only, with their state', () => {
  assert.equal(pauseItems(false, {}), PAUSE_ITEMS);
  const keys = (s) => pauseItems(true, s).map((x) => x[1]);
  assert.deepEqual(keys({}), ['resume', 'restart', 'quit', 'flightAssist', 'levelCamera', 'invertPitch', 'doubleTapRoll', 'rollCamera']);
  const labels = (s) => pauseItems(true, s).slice(3).map((x) => x[0]);
  assert.deepEqual(labels({ flightAssist: true, levelCamera: true, invertPitch: false, doubleTapRoll: true, rollCamera: 'steady' }),
    ['Flight assist: ON (next race)', 'Level camera: ON', 'Invert pitch: OFF', 'Double-tap roll: ON', 'Roll camera: STEADY']);
  assert.deepEqual(labels({ flightAssist: false, levelCamera: false, invertPitch: true, doubleTapRoll: false, rollCamera: 'spin' }),
    ['Flight assist: OFF (next race)', 'Level camera: OFF', 'Invert pitch: ON', 'Double-tap roll: OFF', 'Roll camera: SPIN']);
});
