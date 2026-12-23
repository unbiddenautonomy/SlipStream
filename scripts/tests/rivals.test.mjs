// The rivals as opponents: skill sets their speed, they make mistakes, and the pack waits for the player (ai.js rules 2, 5, 8).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRaceConfig, createInputState } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { createRace } from '../../src/engine/race.js';
import { TUNING } from '../../src/engine/tuning.js';
import { humanRace } from '../lib/rivalChecks.mjs';
import { runRace } from '../lib/raceHarness.mjs';

const track = (id) => buildTrack(getRecipe(id));
const A = TUNING.ai, lerp = (a, b, k) => a + (b - a) * k;
const start = (t, aiSkill, options = {}) => { const race = createRace(t, createRaceConfig({ laps: 3, aiCount: 7, aiSkill, raceSeed: 5 }), options); while (race.time < 0.1) race.step(createInputState()); return race; };

test('skill sets a rival\'s share of the top speed; at full skill it is the whole of it', () => {
  const race = start(track('cyber_grid-novice-01'), 0.6, { playerAutopilot: true });
  for (let id = 1; id < 8; id++) {
    const g = race.aux[id].ai;
    assert.ok(Math.abs(g.effort - lerp(A.EFFORT_MIN, 1, g.skill)) < 1e-12); assert.equal(race.aux[id].handicap, g.effort);
  }
  const skills = race.aux.slice(1).map((a) => a.ai.skill);
  assert.ok(Math.abs(Math.max(...skills) - 0.8) < 1e-9 && Math.abs(Math.min(...skills) - 0.4) < 1e-9, 'a Pro pack has quick and slow cars');
  // the fastest rival of a race at full skill is the driver the Ace times were fitted to
  const top = start(track('cyber_grid-novice-01'), 1, { playerAutopilot: true });
  assert.ok(top.aux.some((a, id) => id > 0 && a.ai.effort === 1 && Math.abs(a.ai.pace - A.PACE_MAX) < 1e-12));
});

test('the pack waits for a player who fell behind and keeps up with one who got away', () => {
  // the player is parked at the line, or carried 0.2 laps ahead of rival 4, for 20 s
  const settle = (ahead) => {
    const race = start(track('cyber_grid-pro-04'), 0.6), a = race.aux[0], L = race.track.length;
    for (let k = 0; k < 120 * 20; k++) { a.s = ahead ? race.aux[4].s + 0.2 * L : 0; race.racers[0].speed = 0; race.step(createInputState()); }
    const g = race.aux[4].ai; return { factor: race.aux[4].handicap / g.effort, skill: g.skill };
  };
  const behind = settle(false), slow = lerp(A.RUBBER.SLOW[0], A.RUBBER.SLOW[1], behind.skill);
  assert.ok(Math.abs(behind.factor - (1 - slow)) < 0.005, `far ahead of the player: ${behind.factor}`);
  const ahead = settle(true), fast = lerp(A.RUBBER.FAST[0], A.RUBBER.FAST[1], ahead.skill);
  assert.ok(Math.abs(ahead.factor - (1 + fast)) < 0.005, `far behind the player: ${ahead.factor}`);
});

test('rivals crash, less often the better they are, and a perfect one never by its own mistake', () => {
  const crashes = (aiSkill) => ['cyber_grid-pro-04', 'solar_ruins-master-02', 'arctic_overdrive-hyper-01'].reduce((s, id, k) => {
    const r = runRace(track(id), { laps: 3, aiSkill, raceSeed: k + 1 });
    assert.deepEqual(r.violations, []);
    return s + r.obstacleHits + (r.counts.wall_scrape || 0) + r.falls;
  }, 0);
  const rookie = crashes(0.3), elite = crashes(0.9);
  assert.ok(rookie > 12 && rookie > 2 * elite, `rookie ${rookie}, elite ${elite}`);
  const race = start(track('cyber_grid-pro-04'), 1, { playerAutopilot: true }), best = race.aux.findIndex((a, id) => id > 0 && a.ai.skill === 1);
  for (let k = 0; k < 120 * 60; k++) { race.step(null); const g = race.aux[best].ai; assert.ok(!g.miss && g.over === 1 && g.slip === 0); }
});

test('a scripted average driver races the pack: not last on Pro, first on Rookie', () => {
  const t = track('cyber_grid-novice-01');
  const pro = humanRace(t, { driver: 'average', skill: 0.6, raceSeed: 1 }), rookie = humanRace(t, { driver: 'average', skill: 0.3, raceSeed: 1 });
  assert.ok(pro.finite && rookie.finite && pro.rank < 8, `Pro ${pro.rank}`); assert.ok(rookie.rank <= 3, `Rookie ${rookie.rank}`);
  assert.ok(pro.hits + pro.scrapes + pro.wrecks > 0, 'and sees them crash');
});
