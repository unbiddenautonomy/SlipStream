import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateVehicleSpec, createVehicleSpec, validateTrackRecipe, createTrackRecipe, CHUNK_IDS, RACE_EVENTS,
  createRaceConfig, GAMEPAD_MAP, KEYMAP, wrap01, deltaT, laneCenterX,
} from '../../src/contracts.js';

test('factories validate cleanly', () => {
  assert.deepEqual(validateVehicleSpec(createVehicleSpec()), []);
  assert.deepEqual(validateTrackRecipe(createTrackRecipe()), []);
});

test('enums', () => {
  assert.equal(CHUNK_IDS.length, 20);
  assert.equal(new Set(CHUNK_IDS).size, 20);
  assert.deepEqual(Object.values(RACE_EVENTS), [
    'countdown_tick', 'go', 'launch_result', 'lap', 'finish', 'boost', 'drift_start', 'drift_tier', 'drift_release', 'drift_cancel',
    'overdrive_on', 'overdrive_off', 'wall_scrape', 'bump', 'hit', 'shield_block', 'limp_enter', 'limp_exit', 'wreck', 'respawn',
    'jump_launch', 'jump_land', 'near_miss', 'flow_up', 'flow_reset', 'pad', 'weapon_pickup', 'weapon_fire', 'absorb', 'slipstream',
    'projectile_block',
  ]);
  assert.equal(Object.values(RACE_EVENTS).length, 31);
  assert.equal(createRaceConfig().crestHops, true);
  assert.deepEqual(KEYMAP.musicToggle, ['KeyN']);
});

test('GAMEPAD_MAP has the 02 section 2.2 entries', () => {
  const plain = JSON.parse(JSON.stringify(GAMEPAD_MAP));
  assert.deepEqual(plain, {
    steerAxis: 0, pitchAxis: 1, steerLeft: [14], steerRight: [15], throttle: 7, brake: 6, airBrake: [0, 5], overdrive: [1, 4],
    fire: [2], absorb: [3], camera: [12], ghostToggle: [13], respawn: [8], pause: [9],
  });
});

test('shared helpers', () => {
  assert.equal(wrap01(-0.25), 0.75);
  assert.ok(Math.abs(deltaT(0.9, 0.1) - 0.2) < 1e-12);
  assert.ok(Math.abs(deltaT(0.1, 0.9) + 0.2) < 1e-12);
  assert.equal(laneCenterX(1, 30), 10);
});
