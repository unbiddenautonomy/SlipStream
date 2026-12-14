// Allocation (07 slice 13, ground rule 10): a race in steady state does not retain memory. One Combat race of 8 cars on
// a catalog track runs 2 000 warm-up steps, a forced collection, 10 000 more steps and another collection; the heap may
// grow by less than 1 MB. gc is reached without a command-line flag.
import test from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';
import { createRaceConfig, createInputState } from '../../src/contracts.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { createRace } from '../../src/engine/race.js';

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');

test('alloc: 10 000 race steps after warm-up grow the heap by less than 1 MB', (t) => {
  const track = buildTrack(getRecipe('cyber_grid-pro-03'));
  const race = createRace(track, createRaceConfig({ mode: 'combat', laps: 99, aiCount: 7, aiSkill: 0.6, raceSeed: 3, ghostEnabled: true }), { playerAutopilot: true });
  const input = createInputState();
  let events = 0;
  const sink = () => { events++; };
  const run = (n) => { for (let i = 0; i < n; i++) { race.step(input); race.drainEvents(sink); } };
  run(2000);
  gc(); gc();
  const before = process.memoryUsage().heapUsed;
  run(10000);
  gc(); gc();
  const after = process.memoryUsage().heapUsed, growth = after - before;
  t.diagnostic(`heap ${(before / 1048576).toFixed(2)} MB -> ${(after / 1048576).toFixed(2)} MB, growth ${(growth / 1024).toFixed(1)} kB over 10 000 steps, ${events} events, race time ${race.time.toFixed(1)} s, leader lap ${Math.max(...race.racers.map((r) => r.lap))}`);
  assert.ok(race.time > 90, 'the race ran');
  assert.ok(growth < 1024 * 1024, `heap grew ${(growth / 1024).toFixed(1)} kB`);
});
