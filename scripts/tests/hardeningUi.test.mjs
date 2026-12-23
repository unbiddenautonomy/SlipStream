// scripts/tests/hardeningUi.test.mjs — the hardening pass's UI rules that can be checked without a browser: the Studio
// preview's rows, the daily's rivals, the daily card's view, the QR plan, "Open a code", the resume hold and the toasts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRaceConfig } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { activeObstacles } from '../../src/engine/obstacles.js';
import { createRace } from '../../src/engine/race.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { recipeV1 } from '../lib/synthTracks.mjs';

test('the Studio preview draws the rows a default race races (activeObstacles), not every planned row', () => {
  let dropped = 0;
  for (const id of ['cyber_grid-novice-01', 'cyber_grid-pro-06', 'cyber_grid-hyper-07', 'solar_ruins-pro-02']) {
    const track = buildTrack(recipeV1(id));
    const race = createRace(track, createRaceConfig({ laps: 1, aiCount: 0, raceSeed: 1 }));
    const preview = activeObstacles(track);
    assert.deepEqual(preview.map((o) => o.id), race.obstacles.map((o) => o.id), id);
    dropped += track.obstacles.length - preview.length;
  }
  assert.ok(dropped >= 8, `the row rules drop rows on these tracks (${dropped})`);
});

// ------------------------------------------------------------------------------------------------ the daily
import { DEFAULT_LOADOUT, DAILY_BASIS, LIVERY_IDS, rivalLoadouts, rivalBasis } from '../../src/garage/loadouts.js';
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
  assert.equal(rivalBasis(a, true), DAILY_BASIS);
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

// ------------------------------------------------------------------------------------------------ codes and QR
import { GHOST_FIELDS, writeSample, ghostRecord } from '../../src/engine/ghost.js';
import { buildQrPlan, qrCaption, qrFileName, codeFromInput, qrLayout } from '../../src/ui/shareLink.js';
import { qrOfShare } from '../../src/meta/shareQr.js';
import { decodeShare } from '../../src/meta/shareCodec.js';
import { shareCatalog } from '../../src/meta/officialTracks.js';
import { QR } from '../../src/meta/qrCode.js';

/** A stored 20 Hz ghost of `seconds`, its x wandering by `wobble` m (more wobble: a longer code). */
function syntheticGhost(seconds, wobble) {
  const n = Math.round(seconds * 20) + 1, buf = new Uint16Array(n * GHOST_FIELDS);
  for (let k = 0; k < n; k++) {
    const x = wobble * Math.sin(k / 7) + (wobble ? ((k * 7919) % 97) / 97 - 0.5 : 0);
    writeSample(buf, k, { t: (k / (n - 1)) % 1, x, y: 0, heading: 0, yawSlip: 0, pitch: 0, speed: 80, roll: 0, isAirborne: false, isDrifting: false, driftDir: 0, vehicleType: 'car' });
  }
  return ghostRecord('k', { lapTime: seconds, n, t0: 0, samples: buf });
}

test('the QR plan: the track alone, a lap, and the track when the lap does not fit', () => {
  const recipe = getRecipe('cyber_grid-novice-01'), base = 'https://slipstream.example/';
  const track = buildQrPlan({ recipe, vehicle: 'car', ghost: null, base, withLap: false });
  assert.equal(track.carries, 'track'); assert.equal(track.link, `${base}#c=${track.code}`); assert.ok(track.version <= 4);
  const ghost = syntheticGhost(40, 2);
  const noLap = buildQrPlan({ recipe, vehicle: 'car', ghost, base, withLap: false });
  assert.equal(noLap.carries, 'track', 'Track is the default even with a lap stored');
  const lap = buildQrPlan({ recipe, vehicle: 'car', ghost, base, withLap: true });
  assert.ok(['lap', 'lap5'].includes(lap.carries), lap.carries);
  assert.ok(lap.version > track.version && lap.version <= QR.LINK_VERSION_MAX);
  const back = decodeShare(lap.link.slice(lap.link.indexOf('#')), (i) => shareCatalog()[i] || null);
  assert.ok(back.ok && back.ghost && back.recipe.id === recipe.id);
  const long = buildQrPlan({ recipe, vehicle: 'car', ghost: syntheticGhost(170, 40), base, withLap: true });
  assert.equal(long.carries, 'track', 'a lap too long for a version 25 code leaves the code to the track');
  assert.equal(qrCaption(long, true), 'This lap is too long for a code. The link above still carries it.');
  assert.equal(qrCaption(track, false), 'Track only');
  assert.equal(qrCaption({ carries: 'lap' }, true), 'Track and your best lap');
  assert.equal(qrCaption({ carries: 'lap5' }, true), 'Track and your best lap (compact)');
  // drawing: whole pixels per module, never under 3, a version 25 code is 375 CSS pixels
  const q3 = qrOfShare(track), l = qrLayout(q3, 1.5);
  assert.ok(l.scale >= 7 && Number.isInteger(l.scale)); assert.equal(l.k, 2); assert.equal(l.backing, l.side * 2);
  assert.equal(qrLayout({ size: 117 }, 1).side, 375); assert.equal(qrLayout({ size: 117 }, 1).scale, QR.MIN_SCALE);
  assert.equal(qrFileName('6613'), 'slipstream-6613.png');
  assert.equal(qrFileName(''), 'slipstream-track.png');
});

test('"Open a code": a full link, a bare code and white space all end as the code; garbage ends as the error line', () => {
  assert.equal(codeFromInput('https://slipstream.example/game/?q=1#c=AbC-_9'), 'AbC-_9');
  assert.equal(codeFromInput('AbC-_9'), 'AbC-_9');
  assert.equal(codeFromInput('  AbC\n-_9 \t'), 'AbC-_9');
  assert.equal(codeFromInput('#c=  AbC'), 'AbC');
  assert.equal(codeFromInput('hello, world!'), '');
  assert.equal(codeFromInput(''), '');
  assert.equal(codeFromInput('https://slipstream.example/#c='), '');
  // a code-shaped string that is not a real code reaches decodeShare, which refuses it (the banner's one line)
  assert.equal(decodeShare('#c=' + codeFromInput('ZZZZZZ'), () => null).ok, false);
});

// ------------------------------------------------------------------------------------------------ controls and HUD
import { RESUME_HOLD, needsHold, holdCount, holdStep } from '../../src/ui/resumeHold.js';
import { toastFor, lapDeltaText, WRECK_CAUSES } from '../../src/ui/hud.js';

test('the resume hold: 3, 2, 1 over 1.2 s of real time, only from a pause taken while racing; the pause key goes back', () => {
  assert.equal(RESUME_HOLD, 1.2);
  assert.deepEqual(['grid', 'countdown', 'racing', 'finished'].map(needsHold), [false, false, true, false]);
  assert.deepEqual([0, 0.39, 0.4, 0.79, 0.8, 1.19, 1.2, 5].map(holdCount), [3, 3, 2, 2, 1, 1, 0, 0]);
  assert.equal(holdStep('resuming', 0.5), 'resuming');
  assert.equal(holdStep('resuming', 1.2), 'race');
  assert.equal(holdStep('resuming', 0.5, true), 'paused');
  assert.equal(holdStep('resuming', 2, true), 'paused');
  assert.equal(holdStep('paused', 2), 'paused');
});

test('a wreck toast names its cause where the fall does not show it, for a car and for a jet', () => {
  const w = (detail, jet) => toastFor({ type: 'wreck', racerId: 0, detail, value: 0 }, { jet });
  assert.deepEqual(['gap', 'abyss', 'corridor', 'limp_hit', 'manual', 'other', ''].map((d) => w(d, false)),
    [null, null, 'OUT OF BOUNDS', 'WRECKED', 'RESET', 'WRECKED', 'WRECKED']);          // impact pass: a car into a gap or off the edge shows itself
  assert.deepEqual(['gap', 'corridor', 'limp_hit', 'manual', 'other'].map((d) => w(d, true)), ['TOO LOW', 'OUT OF BOUNDS', 'WRECKED', 'RESET', 'WRECKED']);
  assert.equal(toastFor({ type: 'wreck', racerId: 3, detail: 'gap' }, { jet: false }), null, 'only the player toasts');
  assert.ok(Object.isFrozen(WRECK_CAUSES));
});

test('the lap toast: the time and its difference to the best lap known before it', () => {
  assert.equal(lapDeltaText(58.214, 58.626), '−0.412');
  assert.equal(lapDeltaText(59.02, 58.626), '+0.394');
  assert.equal(lapDeltaText(58.214, null), '');
  assert.equal(lapDeltaText(58.214, Infinity), '');
  assert.equal(toastFor({ type: 'lap', racerId: 0, value: 58.214 }, { lapRef: 58.626 }), '0:58.214  −0.412');
  assert.equal(toastFor({ type: 'lap', racerId: 0, value: 58.214 }, { lapRef: null }), '0:58.214');
  assert.equal(toastFor({ type: 'lap', racerId: 0, value: 58.214 }), '0:58.214');
});
