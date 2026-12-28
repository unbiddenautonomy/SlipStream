import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateVehicleSpec, createVehicleSpec, validateTrackRecipe, createTrackRecipe, CHUNK_IDS, RACE_EVENTS,
  createRaceConfig, GAMEPAD_MAP, KEYMAP, wrap01, deltaT, laneCenterX,
  DEFAULT_CAR_SPEC, VEHICLE_SPEC_RANGES, VEHICLE_SPEC_OPTIONAL_RANGES, completeVehicleSpec,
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
    'projectile_block', 'barrel_roll', 'deflect', 'ring', 'boundary', 'impact', 'obstacle_break', 'spin', 'gate', 'gate_miss',
  ]);
  assert.equal(Object.values(RACE_EVENTS).length, 40);
  assert.equal(createRaceConfig().crestHops, true);
  assert.deepEqual(KEYMAP.musicToggle, ['KeyN']);
});

test('GAMEPAD_MAP has the 02 section 2.2 entries', () => {
  const plain = JSON.parse(JSON.stringify(GAMEPAD_MAP));
  assert.deepEqual(plain, {
    steerAxis: 0, pitchAxis: 1, steerLeft: [14], steerRight: [15], throttle: 7, brake: 6, airBrake: [0, 5], overdrive: [1, 4],
    fire: [2], absorb: [3], camera: [12], ghostToggle: [13], respawn: [8], pause: [9], rollLeft: [10], rollRight: [11],
  });
});

test('shared helpers', () => {
  assert.equal(wrap01(-0.25), 0.75);
  assert.ok(Math.abs(deltaT(0.9, 0.1) - 0.2) < 1e-12);
  assert.ok(Math.abs(deltaT(0.1, 0.9) + 0.2) < 1e-12);
  assert.equal(laneCenterX(1, 30), 10);
});

// ------------------------------------------------------------------------------------------------ contract set 4
const OPTIONAL = ['highSpeedGrip', 'bankedGrip', 'landingStability', 'landingBoost', 'driftScrub', 'siphonGain', 'padRecharge'];

test('contract set 4: seven optional spec fields, neutral at 1, checked only when present', () => {
  assert.deepEqual(Object.keys(VEHICLE_SPEC_OPTIONAL_RANGES), OPTIONAL);
  for (const k of OPTIONAL) {
    const [lo, hi] = VEHICLE_SPEC_OPTIONAL_RANGES[k];
    assert.equal(DEFAULT_CAR_SPEC[k], 1, k);
    assert.ok(lo < 1 && hi > 1, `${k}: 1 is inside ${lo} to ${hi}`);
    assert.ok(!(k in VEHICLE_SPEC_RANGES), `${k} is not a required field`);
    assert.deepEqual(validateVehicleSpec(createVehicleSpec({ [k]: lo })), []);
    assert.deepEqual(validateVehicleSpec(createVehicleSpec({ [k]: hi })), []);
    assert.match(validateVehicleSpec(createVehicleSpec({ [k]: hi + 0.01 }))[0], new RegExp(`^${k} = .* is outside`));
    assert.match(validateVehicleSpec(createVehicleSpec({ [k]: NaN }))[0], new RegExp(`^${k} is not a finite number`));
  }
  // a spec written before contract set 4 (no optional field at all) is still valid
  const old = {}; for (const k of ['type', ...Object.keys(VEHICLE_SPEC_RANGES)]) old[k] = DEFAULT_CAR_SPEC[k];
  assert.deepEqual(validateVehicleSpec(old), []);
});

test('completeVehicleSpec: the same object when complete, otherwise a copy with the missing fields at 1', () => {
  const full = createVehicleSpec({ bankedGrip: 1.28 });
  assert.equal(completeVehicleSpec(full), full);
  const old = {}; for (const k of ['type', ...Object.keys(VEHICLE_SPEC_RANGES)]) old[k] = DEFAULT_CAR_SPEC[k];
  const done = completeVehicleSpec(old);
  assert.notEqual(done, old);
  assert.deepEqual(done, { ...DEFAULT_CAR_SPEC });
  assert.equal('highSpeedGrip' in old, false, 'the given spec is not written to');
  const partial = completeVehicleSpec({ ...old, siphonGain: 2.2, padRecharge: undefined });
  assert.equal(partial.siphonGain, 2.2); assert.equal(partial.padRecharge, 1); assert.equal(partial.driftScrub, 1);
  assert.equal(Object.isFrozen(completeVehicleSpec(DEFAULT_CAR_SPEC)), true, 'the frozen default is complete and comes back as it is');
});
