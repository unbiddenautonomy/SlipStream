// Same-engine determinism of a race (07 section 7.3, "Determinism"; tests of 07 slice 7).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRaceConfig } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { createRace } from '../../src/engine/race.js';

const track = buildTrack(getRecipe('cyber_grid-novice-01'));

/** An all-AI race of 8 cars run for `seconds` after GO: the racer states and every event. */
function race20(raceSeed, seconds = 20) {
  const race = createRace(track, createRaceConfig({ laps: 3, aiCount: 7, aiSkill: 0.6, raceSeed, ghostEnabled: false }), { playerAutopilot: true });
  const events = [];
  while (race.time < seconds) { race.step(null); race.drainEvents((e) => events.push({ ...e })); }
  return { racers: race.racers.map((r) => ({ ...r })), events };
}

test('two 20 s races with equal seeds leave identical racer states and events', () => {
  const a = race20(5), b = race20(5);
  assert.deepEqual(a.racers, b.racers);
  assert.deepEqual(a.events, b.events);
  assert.ok(a.events.length > 50, `${a.events.length} events`);
  assert.ok(a.racers.every((r) => r.speed > 30), 'everyone is racing');
});

test('another raceSeed gives another race', () => {
  const a = race20(5), c = race20(6);
  assert.notDeepEqual(a.racers, c.racers);
});
