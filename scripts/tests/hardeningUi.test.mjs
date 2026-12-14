// scripts/tests/hardeningUi.test.mjs — the hardening pass's UI rules that can be checked without a browser: the Studio
// preview's rows, the daily's rivals, the daily card's view, the QR plan, "Open a code", the resume hold and the toasts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRaceConfig } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { activeObstacles } from '../../src/engine/obstacles.js';
import { createRace } from '../../src/engine/race.js';
import { getRecipe } from '../../src/tracks/catalog.js';

test('the Studio preview draws the rows a default race races (activeObstacles), not every planned row', () => {
  let dropped = 0;
  for (const id of ['cyber_grid-novice-01', 'cyber_grid-pro-06', 'cyber_grid-hyper-07', 'solar_ruins-pro-02']) {
    const track = buildTrack(getRecipe(id));
    const race = createRace(track, createRaceConfig({ laps: 1, aiCount: 0, raceSeed: 1 }));
    const preview = activeObstacles(track);
    assert.deepEqual(preview.map((o) => o.id), race.obstacles.map((o) => o.id), id);
    dropped += track.obstacles.length - preview.length;
  }
  assert.ok(dropped >= 8, `the row rules drop rows on these tracks (${dropped})`);
});
