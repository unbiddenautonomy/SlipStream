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

// ------------------------------------------------------------------------------------------------ the daily
import { DEFAULT_LOADOUT, LIVERY_IDS, rivalLoadouts, rivalBasis } from '../../src/garage/loadouts.js';
import { countdownText, msToNextDay } from '../../src/meta/dailyChallenge.js';
import { dailyBestText, dailyLogLines } from '../../src/ui/metaScreens.js';
import { dailyBestLine, signedSeconds } from '../../src/ui/awardView.js';

test('daily rivals depend on the day alone; a single race keeps drawing them around the player', () => {
  const a = { ...DEFAULT_LOADOUT, liveryId: LIVERY_IDS[1] }, b = { ...DEFAULT_LOADOUT, liveryId: LIVERY_IDS[2] };
  const grid = (player, daily, seed) => rivalLoadouts({ seed, raceSeed: seed, count: 7, player: rivalBasis(player, daily) });
  let differ = 0;
  for (let seed = 1; seed <= 20; seed++) {
    assert.deepEqual(grid(a, true, seed), grid(b, true, seed), `daily seed ${seed}`);
    if (JSON.stringify(grid(a, false, seed)) !== JSON.stringify(grid(b, false, seed))) differ++;
    assert.ok(grid(a, false, seed).every((r) => r.liveryId !== a.liveryId), 'a single race keeps rivals off the player paint');
  }
  assert.ok(differ > 0, 'two players get different rivals in a single race');
  assert.equal(rivalBasis(a, true), DEFAULT_LOADOUT);
  assert.equal(rivalBasis(a, false), a);
});

test('the daily card: countdown text, personal best and earlier days', () => {
  assert.equal(countdownText(1), '00:00:01');
  assert.equal(countdownText(1000), '00:00:01');
  assert.equal(countdownText(3600000), '01:00:00');
  assert.equal(countdownText(86400000), '24:00:00');
  assert.equal(countdownText(msToNextDay(new Date('2026-12-14T16:18:48Z'))), '07:41:12');
  assert.equal(dailyBestText(null), 'No finished run today yet');
  assert.equal(dailyBestText({ dayKey: '2026-12-14', lapMs: 58214, totalMs: 181552, rank: 2, runs: 3 }), 'Your best today · lap 0:58.214 · race 3:01.552 · P2 · 3 runs');
  assert.equal(dailyBestText({ dayKey: '2026-12-14', lapMs: 58214, totalMs: 181552, rank: 1, runs: 1 }), 'Your best today · lap 0:58.214 · race 3:01.552 · P1 · 1 run');
  const log = [{ dayKey: '2026-12-14', lapMs: 58214, totalMs: 1, rank: 2, runs: 1 }];
  for (let d = 13; d >= 5; d--) log.push({ dayKey: `2026-12-${String(d).padStart(2, '0')}`, lapMs: 59871, totalMs: 1, rank: 3, runs: 1 });
  const lines = dailyLogLines(log, '2026-12-14');
  assert.equal(lines.length, 6);
  assert.equal(lines[0], '2026-12-13 · 0:59.871 · P3');
  assert.ok(!lines.some((l) => l.startsWith('2026-12-14')));
});

test('the results line about today\'s best', () => {
  const best = (lapMs) => ({ dayKey: 'd', lapMs, totalMs: 1, rank: 1, runs: 2 });
  assert.equal(signedSeconds(-0.412), '−0.412');
  assert.equal(signedSeconds(0.394), '+0.394');
  assert.equal(dailyBestLine({ best: best(58214), newBestLap: true, previousLapMs: 58626 }), 'New best lap today 0:58.214 (−0.412)');
  assert.equal(dailyBestLine({ best: best(58214), newBestLap: true, previousLapMs: 0 }), 'Best lap today 0:58.214');
  assert.equal(dailyBestLine({ best: best(58214), newBestLap: false, previousLapMs: 58214 }, { lapS: 59.02 }), 'Best lap today 0:58.214 · this run 0:59.020');
  assert.equal(dailyBestLine({ best: null, newBestLap: false }, { counted: false }), "This run does not count for today's best");
  assert.equal(dailyBestLine(null, { counted: false }), "This run does not count for today's best");
});
