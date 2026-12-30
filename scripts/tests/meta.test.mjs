// Stage 5: medals, credits, unlocks, the stored state, cups, the Daily Challenge and the share codec.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEYS, THEME_IDS, createRaceConfig, createJetSpec, createVehicleSpec } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { createStorage } from '../../src/engine/storage.js';
import { fnv1a } from '../../src/engine/prng.js';
import { createRace } from '../../src/engine/race.js';
import { ghostRecord, createGhostPlayer } from '../../src/engine/ghost.js';
import { buildCatalog, getRecipe, recordKey } from '../../src/tracks/catalog.js';
import { recipeV1 } from '../lib/synthTracks.mjs';
import { buildJetCatalog, buildCourse } from '../../src/tracks/jetCourses.js';
import { STARTER } from '../../src/garage/loadouts.js';
import {
  MEDAL, MEDAL_IDS, PAY, SHOP, UNLOCKS, UNLOCK_KINDS, JET_TIER_IDS, PROGRESSION_SCHEMA, trackFeatures, aceTime, medalTimes, medalFor, raceAward, priceOf, jetTierOf,
  isUnlocked, buyUnlock, createProgressionState, migrateProgression, addCredits, createRaceTally, tallyEvent, createProgression,
} from '../../src/meta/progression.js';
import { CUP, CUPS, getCup, cupUnlocked, tierTrophies, startCup, sanitizeCupRun, cupDone, cupRace, recordCupRace, cupStandings, finishCup } from '../../src/meta/cups.js';
import { DAILY, BOUNTIES, dayKeyOf, dayNumberOf, dailyChallenge, resolveDaily, raceOffer, nearNeed, dailyRun, createDailyTally, dailyTallyEvent, dailyMultiplier, applyDailyRun, currentStreak } from '../../src/meta/dailyChallenge.js';
import { RACE_KINDS, createMetaGame } from '../../src/meta/metaGame.js';
import { SHARE, encodeShare, decodeShare, framesFromGhost, ghostRecordFromShare } from '../../src/meta/shareCodec.js';

const novice = buildTrack(recipeV1('cyber_grid-novice-01'));
const results = (order) => order.map((racerId, k) => ({ racerId, isPlayer: racerId === 0, rank: k + 1, finished: true, totalTime: 100 + k, bestLapTime: 40 + k }));
const memory = () => createStorage(null);

// ------------------------------------------------------------------------------------------------ medals
test('medal times: the formula, its factors and its inputs', () => {
  const f = trackFeatures(novice);
  assert.ok(Math.abs(f.Lc[1] + f.Lc[2] + f.Lc[3] + f.Lc[4] - novice.length) < 1e-6 && f.K > 0);
  const byHand = (veh) => Math.round(1000 * MEDAL.ACE_K[veh] * (MEDAL.B[veh] * f.K + [1, 2, 3, 4].reduce((a, c) => a + f.Lc[c] / MEDAL.V[veh][c], 0))) / 1000;
  assert.equal(aceTime(novice, 'car'), byHand('car'));
  assert.equal(aceTime(novice, 'jet'), byHand('jet'));
  assert.ok(aceTime(novice, 'jet') < aceTime(novice, 'car'));
  const [bronze, silver, gold, ace] = medalTimes(novice, 'car');
  assert.deepEqual([bronze, silver, gold].map((t) => Math.round((1000 * t) / ace)), [1160, 1090, 1040]);
  assert.deepEqual(MEDAL.FACTORS, [1.16, 1.09, 1.04, 1]);
  assert.deepEqual(MEDAL_IDS, ['bronze', 'silver', 'gold', 'ace']);
  assert.equal(aceTime(buildTrack(recipeV1('cyber_grid-novice-01')), 'car'), ace);          // the same twice
});

test('medalFor: boundaries, and nothing for a time that is not a lap', () => {
  const times = [128, 115, 106, 100];
  assert.deepEqual([130, 128, 127.9, 115, 106.001, 106, 100, 99, 1].map((t) => medalFor(t, times)), [-1, 0, 0, 1, 1, 2, 3, 3, 3]);
  for (const bad of [0, -5, NaN, Infinity, null, undefined]) assert.equal(medalFor(bad, times), -1);
});

// ------------------------------------------------------------------------------------------------ credits
test('raceAward: the place table, first-time medals once each, and the three factors', () => {
  const base = { finished: true, laps: 3, aiCount: 7, aiSkill: 0.5, mode: 'speed' };
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((rank) => raceAward({ ...base, rank }).place), [500, 320, 200, 100, 100, 100, 100, 100]);
  assert.equal(raceAward({ ...base, rank: 1, official: true, medalBefore: -1, medalNow: 3 }).medals, 150 + 300 + 600 + 1000);
  assert.equal(raceAward({ ...base, rank: 1, official: true, medalBefore: 1, medalNow: 2 }).medals, 600);
  assert.equal(raceAward({ ...base, rank: 1, official: true, medalBefore: 2, medalNow: 1 }).medals, 0);
  assert.equal(raceAward({ ...base, rank: 1, official: false, medalBefore: -1, medalNow: 3 }).medals, 0);   // a custom track pays no medal
  // no rivals pays no place; fewer rivals, fewer laps and weaker rivals pay less; the daily's 3x is on place and bonus only
  assert.equal(raceAward({ ...base, rank: 1, aiCount: 0 }).total, 0);
  assert.equal(raceAward({ ...base, rank: 1, aiCount: 3 }).place, Math.round(500 * 3 / 7));
  assert.equal(raceAward({ ...base, rank: 1, laps: 1 }).place, Math.round(500 / 3));
  assert.equal(raceAward({ ...base, rank: 1, laps: 12 }).place, 1000);
  assert.equal(raceAward({ ...base, rank: 1, aiSkill: 0 }).place, 300);
  assert.equal(raceAward({ ...base, rank: 1, aiSkill: 1 }).place, 700);
  const daily = raceAward({ ...base, rank: 1, multiplier: 3, official: true, medalBefore: -1, medalNow: 0, clean: true });
  assert.deepEqual([daily.place, daily.bonus, daily.medals], [1500, 180, 150]);
  assert.equal(raceAward({ ...base, rank: 1, finished: false }).place, 0);
  assert.equal(raceAward({ ...base, rank: 1, autopilot: true, official: true, medalNow: 3 }).total, 0);
  assert.equal(raceAward(null).total, 0);
});

test('raceAward: Flow, clean, ring and Combat bonuses, their caps and the cap on all of them', () => {
  const base = { finished: true, rank: 4, laps: 3, aiCount: 7, aiSkill: 0.5 };
  const line = (a, id) => (a.lines.find((l) => l.id === id) || { credits: 0 }).credits;
  assert.deepEqual([1, 2, 3, 4, 5].map((flowPeak) => raceAward({ ...base, mode: 'speed', flowPeak }).bonus), [0, 20, 45, 80, 120]);
  assert.equal(raceAward({ ...base, mode: 'speed', clean: true }).bonus, 60);
  assert.equal(raceAward({ ...base, mode: 'speed', rings: 12 }).bonus, 60);
  assert.equal(raceAward({ ...base, mode: 'speed', rings: 500 }).bonus, 150);
  const speed = raceAward({ ...base, mode: 'speed', weaponHits: 5, deflects: 2, untouched: true });
  assert.equal(speed.bonus, 0);                                                        // Combat bonuses in Combat only
  const combat = raceAward({ ...base, mode: 'combat', weaponHits: 5, deflects: 2, untouched: true });
  assert.deepEqual([line(combat, 'hits'), line(combat, 'deflects'), line(combat, 'untouched')], [150, 50, 40]);
  const all = raceAward({ ...base, mode: 'combat', flowPeak: 5, clean: true, rings: 99, weaponHits: 99, deflects: 99, untouched: true });
  assert.equal(all.bonus, PAY.BONUS_CAP);
  assert.equal(all.total, 100 + 400);
});

// ------------------------------------------------------------------------------------------------ unlocks and state
test('unlocks: 29 priced things, the starter build and the Novice jet tier free, Sandbox opens all', () => {
  assert.equal(UNLOCKS.length, 29);
  assert.equal(UNLOCKS.reduce((a, u) => a + u.price, 0), 105500);
  assert.deepEqual(['part', 'livery', 'glow', 'jetTier'].map((k) => UNLOCKS.filter((u) => u.kind === k).length), [14, 7, 5, 3]);      // the green, silver, blue and graphite cars and their parts, less the silver car's reactor and tail; the white car is the starter build
  let s = createProgressionState();
  // a part that comes with its car is not sold apart: the car costs one part price more for each, and owning it unlocks them
  assert.deepEqual(['basilisk_xp', 'riptide_rs', 'aero_discs', 'argent_lt', 'triport_siphon', 'longtail_fin'].map((id) => priceOf('part', id)), [2500, 2500, 2500, 7500, 0, 0]);
  assert.deepEqual(['argent_lt', 'triport_siphon', 'longtail_fin', 'aero_discs'].map((id) => isUnlocked(s, 'part', id)), [false, false, false, false]);
  assert.equal(buyUnlock(addCredits(s, 9000), 'part', 'triport_siphon').reason, 'unknown');
  const silver = buyUnlock(addCredits(s, 9000), 'part', 'argent_lt');
  assert.ok(silver.ok); assert.equal(silver.state.credits, 1500); assert.deepEqual(silver.state.owned.part, ['argent_lt']);
  assert.deepEqual(['argent_lt', 'triport_siphon', 'longtail_fin', 'aero_discs'].map((id) => isUnlocked(silver.state, 'part', id)), [true, true, true, false]);
  assert.deepEqual(migrateProgression({ ...silver.state, owned: { ...silver.state.owned, part: ['argent_lt', 'longtail_fin'] } }).owned.part, ['argent_lt'], 'a save cannot own what is not sold');
  for (const kind of ['part', 'livery', 'glow']) for (const id of STARTER[kind]) { assert.equal(priceOf(kind, id), 0); assert.equal(isUnlocked(s, kind, id), true); }
  assert.equal(isUnlocked(s, 'part', 'basilisk_xp'), false);
  assert.equal(isUnlocked(s, 'theme', 'solar_ruins'), true);
  assert.equal(isUnlocked(s, 'track', 'cyber_grid-hyper-07'), true);
  assert.deepEqual(['jet-cyber_grid-novice-01', 'jet-solar_ruins-pro-02', 'jet-astral_vortex-hyper-01', 'cyber_grid-pro-01'].map(jetTierOf), [0, 1, 3, -1]);
  assert.equal(isUnlocked(s, 'track', 'jet-cyber_grid-novice-01'), true);
  assert.equal(isUnlocked(s, 'track', 'jet-solar_ruins-pro-02'), false);
  assert.deepEqual(buyUnlock(s, 'jetTier', JET_TIER_IDS[1]).reason, 'credits');
  s = addCredits(s, priceOf('jetTier', JET_TIER_IDS[1]));
  assert.equal(s.credits, 8000);
  const bought = buyUnlock(s, 'jetTier', JET_TIER_IDS[1]);
  assert.ok(bought.ok && bought.state.credits === 0 && s.credits === 8000 && s.owned.jetTier.length === 0);       // the old state is untouched
  assert.equal(isUnlocked(bought.state, 'track', 'jet-solar_ruins-pro-02'), true);
  assert.equal(buyUnlock(bought.state, 'jetTier', JET_TIER_IDS[1]).reason, 'owned');
  assert.equal(buyUnlock(s, 'part', 'warp_core').reason, 'unknown');
  const sandbox = { ...createProgressionState(), sandbox: true };
  assert.ok(UNLOCKS.every((u) => isUnlocked(sandbox, u.kind, u.id)) && isUnlocked(sandbox, 'track', 'jet-astral_vortex-hyper-01'));
  assert.equal(sandbox.owned.part.length, 0);                                           // Sandbox lends, it does not buy
});

test('migrateProgression: a valid state from anything, and a round trip of its own output', () => {
  const fresh = createProgressionState();
  for (const junk of [null, undefined, 7, 'x', [], { schema: 99 }, { schema: 0 }, { credits: 'many' }, { owned: 5, medals: [], daily: 'x', cups: 3 }]) {
    const s = migrateProgression(junk);
    assert.equal(s.schema, PROGRESSION_SCHEMA); assert.equal(s.v, 1); assert.equal(s.credits, 0);
  }
  assert.deepEqual(migrateProgression({}), fresh);
  const dirty = migrateProgression({
    credits: 1e12, earned: -4, sandbox: 1, owned: { part: ['basilisk_xp', 'basilisk_xp', 'warp_core', 'titan_rig', 'interceptor_v8'], glow: 'x' },
    medals: { a: 3, b: 9, c: -1, d: 1.5 }, cups: { x: { best: 2, mode: 'combat', vehicle: 'jet' }, y: { best: 0 } },
    daily: { lastDay: 20000, streak: 4, bestStreak: 2, dayKey: '2026-13-99x', raced: true, bounties: [true, 1, true] }, stats: { races: 5, wins: 9 },
  });
  assert.equal(dirty.credits, PAY.CREDITS_MAX); assert.equal(dirty.sandbox, false);
  assert.deepEqual(dirty.owned, { part: ['basilisk_xp'], livery: [], glow: [], jetTier: [] });
  // a removed part a save had bought is paid back, each once, and a second load of the migrated save pays nothing more
  const paid = migrateProgression({ credits: 400, earned: 9000, owned: { part: ['titan_rig', 'mag_claws', 'titan_rig', 'vortex_blades', 'hybrid_tread'] } });
  assert.equal(paid.credits, 400 + 2 * 2500); assert.equal(paid.earned, 9000); assert.deepEqual(paid.owned.part, ['vortex_blades']);
  assert.equal(migrateProgression(JSON.parse(JSON.stringify(paid))).credits, paid.credits);
  assert.deepEqual(dirty.medals, { a: 3 });
  assert.deepEqual(dirty.cups, { x: { best: 2, mode: 'combat', vehicle: 'jet' } });
  assert.deepEqual([dirty.daily.streak, dirty.daily.bestStreak, dirty.daily.dayKey, dirty.daily.raced, dirty.daily.bounties], [4, 4, '', false, [false, false, false]]);
  assert.deepEqual(dirty.stats, { races: 5, wins: 5 });
  assert.deepEqual(migrateProgression(JSON.parse(JSON.stringify(dirty))), dirty);
});

test('the runtime: a race through the hooks pays, records the medal once, and is stored', () => {
  const store = memory(), recipe = getRecipe('cyber_grid-novice-01'), key = recordKey(recipe, 'car');
  const p = createProgression({ storage: store, officialKey: (r, v) => (r.id === recipe.id && v === 'car' ? key : null) });
  const cfg = createRaceConfig({ laps: 3, aiCount: 7, aiSkill: 0.5, mode: 'speed' }), ace = aceTime(novice, 'car');
  const ctx = { track: novice, config: cfg, meta: { recipe, vehicle: 'car', standard: true, kind: 'single' } };
  const run = (lap, rank = 1, meta = {}) => {
    p.hooks.onRaceStart(ctx);
    p.hooks.onRaceEvent({ type: 'flow_up', racerId: 0, value: 3, detail: '', otherId: -1 }, ctx);
    p.hooks.onRaceEvent({ type: 'flow_up', racerId: 2, value: 5, detail: '', otherId: -1 }, ctx);
    p.hooks.onRaceFinish(results([1, 2, 3, 4, 5, 6, 7].slice(0, rank - 1).concat([0], [1, 2, 3, 4, 5, 6, 7].slice(rank - 1))).map((r) => (r.isPlayer ? { ...r, bestLapTime: lap } : r)), { ...ctx, meta: { ...ctx.meta, ...meta } });
    return p.lastAward();
  };
  const first = run(ace * 1.08);                                                 // a Silver lap, a win, Flow x3, clean
  assert.deepEqual([first.place, first.medals, first.bonus, first.medalNow], [500, 450, 45 + 60, 1]);
  assert.equal(p.getState().credits, 1055); assert.equal(p.medalOf(key), 1);
  const again = run(ace * 1.08);
  assert.equal(again.medals, 0);                                                 // the same medal pays once
  assert.equal(run(ace * 0.99, 2).medals, 600 + 1000);
  assert.equal(p.medalOf(key), 3);
  assert.equal(run(ace * 0.99, 1, { standard: false }).medalNow, -1);            // a non-standard race earns no medal
  assert.equal(run(ace * 0.5, 1, { recipe: { ...recipe, id: 'custom-1' } }).medals, 0);
  assert.equal(run(ace * 0.5, 1, { kind: 'testDrive' }).total, 0);
  assert.deepEqual(p.getState().stats, { races: 5, wins: 4 });
  assert.deepEqual(migrateProgression(store.get(STORAGE_KEYS.progression, null)), p.getState());
  assert.equal(createProgression({ storage: store }).getState().credits, p.getState().credits);        // a new session reads it back
  assert.equal(p.hooks.isUnlocked('part', 'basilisk_xp'), false);
  assert.ok(p.buy('part', 'basilisk_xp').ok && p.hooks.isUnlocked('part', 'basilisk_xp'));
  p.setSandbox(true); assert.ok(p.hooks.isUnlocked('part', 'vortex_blades')); p.setSandbox(false); assert.equal(p.hooks.isUnlocked('part', 'vortex_blades'), false);
});

test('a save from a newer build is left alone: the session plays in memory and says so', () => {
  const store = memory(), future = { v: 1, schema: PROGRESSION_SCHEMA + 1, credits: 777, shape: 'unknown' };
  store.set(STORAGE_KEYS.progression, future);
  const p = createProgression({ storage: store });
  assert.deepEqual([p.isNewerSave(), p.getState().credits], [true, 0]);
  p.setSandbox(true); p.hooks.onRaceStart({}); p.hooks.onRaceFinish(results([0, 1, 2, 3, 4, 5, 6, 7]), { config: createRaceConfig({ laps: 3, aiCount: 7, aiSkill: 0.5 }), meta: { kind: 'single' } });
  assert.ok(p.getState().credits > 0 && p.getState().sandbox);
  assert.deepEqual(store.get(STORAGE_KEYS.progression, null), future);
  assert.equal(createProgression({ storage: memory() }).isNewerSave(), false);
});

test('tallyEvent counts the player only, and weapon hits by who fired', () => {
  const t = createRaceTally(), ev = (type, racerId, value = 0, detail = '', otherId = -1) => tallyEvent(t, { type, racerId, value, detail, otherId });
  ev('hit', 3, 20, 'PLASMA_BOLT', 0); ev('hit', 3, 20, 'pylon', 0); ev('hit', 0, 20, 'SEEKER_MISSILE', 4); ev('hit', 5, 20, 'SHOCK_MINE', 2);
  ev('ring', 0); ev('ring', 1); ev('deflect', 0); ev('limp_enter', 0); ev('wreck', 2); ev('lap', 0, 51.2); ev('lap', 0, 49.9); ev('lap', 1, 30);
  assert.deepEqual(t, { flowPeak: 1, limps: 1, wrecks: 0, rings: 1, weaponHits: 1, deflects: 1, timesHit: 1, bestLap: 49.9 });
});

// ------------------------------------------------------------------------------------------------ cups
test('cups: 16 of four circuits each, from their own theme and difficulty, no circuit twice', () => {
  assert.equal(CUPS.length, 16);
  assert.deepEqual(CUP.POINTS, [15, 12, 10, 8, 6, 4, 2, 1]);
  const seen = new Set();
  for (const cup of CUPS) {
    assert.equal(cup.trackIds.length, 4);
    for (const id of cup.trackIds) { const r = getRecipe(id); assert.ok(r && r.themeId === cup.themeId && r.tier === cup.tier && !seen.has(id)); seen.add(id); }
    assert.equal(getCup(cup.id), cup);
  }
  assert.deepEqual(CUPS.slice(0, 4).map((c) => c.themeId), THEME_IDS);
  assert.equal(getCup('cup-nowhere'), null);
});

test('a cup run: points, standings with their tie-breaks, trophy, prize, repeat prize, champion bonus', () => {
  let run = startCup('cup-cyber_grid-novice', { mode: 'combat', seed: 77 });
  const r0 = cupRace(run);
  assert.deepEqual([r0.trackId, r0.laps, r0.aiCount, r0.aiSkill, r0.mode], ['cyber_grid-novice-01', 3, 7, 0.45, 'combat']);
  run = recordCupRace(run, results([0, 1, 2, 3, 4, 5, 6, 7]));
  assert.notEqual(cupRace(run).raceSeed, r0.raceSeed); assert.equal(cupRace(run).rivalSeed, r0.rivalSeed);
  run = recordCupRace(run, results([1, 0, 2, 3, 4, 5, 6, 7]));
  run = recordCupRace(run, results([1, 0, 2, 3, 4, 5, 6, 7]).map((r) => (r.racerId === 7 ? { ...r, finished: false } : r)));
  assert.equal(cupDone(run), false);
  run = recordCupRace(run, results([0, 1, 2, 3, 4, 5, 6, 7]));
  assert.ok(cupDone(run));
  const table = cupStandings(run);
  assert.deepEqual(table.slice(0, 3).map((r) => [r.racerId, r.points, r.wins, r.place]), [[0, 54, 2, 1], [1, 54, 2, 2], [2, 40, 0, 3]]);   // level on points and wins: the latest race decides
  assert.equal(table[7].points, 3);                                                  // racer 7 did not finish one race
  assert.equal(recordCupRace(run, results([7, 6, 5, 4, 3, 2, 1, 0])), run);           // a finished run takes no more races
  let state = { ...createProgressionState(), cupRun: run };
  const won = finishCup(state, run);
  assert.deepEqual([won.place, won.trophy, won.prize, won.champion, won.state.cupRun], [1, 0, 1500, -1, null]);
  assert.deepEqual(won.state.cups['cup-cyber_grid-novice'], { best: 1, mode: 'combat', vehicle: 'car' });
  assert.equal(finishCup(won.state, run).prize, 375);                                // a place already held: a quarter
  state = won.state;
  for (const cup of CUPS.filter((c) => c.tier === 0 && c.id !== 'cup-cyber_grid-novice')) {
    let r = startCup(cup.id); for (let k = 0; k < 4; k++) r = recordCupRace(r, results([0, 1, 2, 3, 4, 5, 6, 7]));
    const f = finishCup(state, r); state = f.state;
    assert.equal(f.champion, cup.id === 'cup-arctic_overdrive-novice' ? 0 : -1);
    if (f.champion === 0) assert.equal(f.prize, 1500 + 2000);
  }
  assert.deepEqual(tierTrophies(state, 0), { gold: 4, silver: 0, bronze: 0, champion: true });
});

test('cups open by trophies of the difficulty below; a stored run is checked before use', () => {
  let state = createProgressionState();
  assert.ok(cupUnlocked(state, 'cup-solar_ruins-novice') && !cupUnlocked(state, 'cup-solar_ruins-pro') && !cupUnlocked(state, 'nope'));
  state = { ...state, cups: { 'cup-cyber_grid-novice': { best: 3 }, 'cup-solar_ruins-novice': { best: 4 } } };
  assert.equal(cupUnlocked(state, 'cup-solar_ruins-pro'), false);                    // fourth overall is no trophy
  state = { ...state, cups: { ...state.cups, 'cup-solar_ruins-novice': { best: 2 } } };
  assert.ok(cupUnlocked(state, 'cup-solar_ruins-pro') && !cupUnlocked(state, 'cup-solar_ruins-master'));
  assert.equal(isUnlocked(state, 'cup', 'cup-solar_ruins-pro', cupUnlocked), true);
  assert.equal(isUnlocked(state, 'cup', 'cup-solar_ruins-master', cupUnlocked), false);
  const run = recordCupRace(startCup('cup-cyber_grid-pro', { seed: 5 }), results([3, 0, 1, 2, 4, 5, 6, 7]));
  assert.deepEqual(sanitizeCupRun(JSON.parse(JSON.stringify(run))), run);
  for (const bad of [null, {}, { cupId: 'x' }, { ...run, race: 9 }, { ...run, points: [1, 2] }, { ...run, wins: 'x' }]) assert.equal(sanitizeCupRun(bad), null);
  assert.equal(sanitizeCupRun({ ...run, points: [9999, -1, 0, 0, 0, 0, 0, 0] }).points[0], 0);
});

// ------------------------------------------------------------------------------------------------ the Daily Challenge
test('the day: a local-date key, calendar day numbers, and a challenge that is the same for everyone that day', () => {
  assert.equal(dayKeyOf(new Date(2026, 11, 14, 23, 59, 59), false), '2026-12-14');       // false: the player's local date
  assert.equal(dayKeyOf(new Date(2027, 0, 1, 0, 0, 0), false), '2027-01-01');
  assert.equal(dayNumberOf('1970-01-02'), 1);
  assert.equal(dayNumberOf('2027-01-01') - dayNumberOf('2026-12-31'), 1);
  assert.equal(dayNumberOf('2026-03-29') - dayNumberOf('2026-03-28'), 1);            // a daylight-saving night is one day
  for (const bad of ['', '2026-2-3', '2026-02-30', '2026-13-01', 'today', null]) assert.equal(dayNumberOf(bad), -1);
  const a = dailyChallenge('2026-12-14'), b = dailyChallenge('2026-12-14');
  assert.deepEqual({ ...a, bounties: a.bounties.map((x) => x.id) }, { ...b, bounties: b.bounties.map((x) => x.id) });
  assert.deepEqual([a.seed, a.themeId, a.tier, a.vehicle, a.mode], [3189840313, 'astral_vortex', 1, 'jet', 'combat']);
  assert.deepEqual(a.bounties.map((x) => x.id), ['silver_lap', 'clean', 'hits2']);
  assert.equal(a.seed, fnv1a('2026-12-14'));                                           // the seed is the plain FNV-1a hash of the day key
  assert.deepEqual([a.recipe.source, a.recipe.id, a.recipe.chunkSequence, a.laps, a.aiCount], ['daily', 'daily-2026-12-14', null, 3, 7]);
  assert.notEqual(dailyChallenge('2026-12-14', 1).seed, a.seed);
  // over two years: every theme, tier, vehicle and mode comes up, jets about one day in three, bounties fit the day
  const count = {}; let day = new Date(Date.UTC(2026, 0, 1, 12));
  for (let k = 0; k < 730; k++) {
    const c = dailyChallenge(dayKeyOf(day)); day = new Date(day.getTime() + 86400000);
    for (const v of [c.themeId, 'tier' + c.tier, c.vehicle, c.mode]) count[v] = (count[v] || 0) + 1;
    assert.ok(BOUNTIES.result.includes(c.bounties[0]) && BOUNTIES.style.includes(c.bounties[1]) && BOUNTIES[`${c.vehicle}_${c.mode}`].includes(c.bounties[2]));
  }
  assert.ok(THEME_IDS.every((t) => count[t] > 140) && count.jet > 200 && count.jet < 290 && count.speed > 320 && count.combat > 320);
  // the mode does not simply alternate with the date (the lowest bit of FNV-1a is the parity of the text)
  let flips = 0; for (let d = 1; d < 28; d++) if (dailyChallenge(`2027-02-${String(d).padStart(2, '0')}`).mode !== dailyChallenge(`2027-02-${String(d + 1).padStart(2, '0')}`).mode) flips++;
  assert.ok(flips > 6 && flips < 21, `${flips} changes of mode in 27 day pairs`);
  // count bounties ask for a share of what the race holds
  const offer = raceOffer(novice, 3, 'car', 0), boost = novice.pads.filter((q) => q.type === 'boost').length, rows = new Set(novice.obstacles.map((o) => o.t)).size;
  assert.deepEqual(offer, { vehicle: 'car', pads: 3 * boost, rows: 3 * rows, rings: 0 });
  assert.equal(nearNeed(offer), Math.min(8, Math.max(2, Math.ceil((3 * rows) / 4)))); assert.equal(nearNeed({ vehicle: 'jet', rows: 0 }), 6); assert.equal(nearNeed({ vehicle: 'car', rows: 3 }), 2);
  const pads = BOUNTIES.car_speed[1], rings = BOUNTIES.jet_speed[0], rec = (over) => dailyRun({ ...createRaceTally(), ...createDailyTally(), ...over }, { rank: 4, finished: true }, -1, over.offer);
  assert.equal(pads.text({ pads: 13 }), 'Hit half of the boost pads (7)');
  assert.deepEqual([pads.test(rec({ pads: 6, offer: { pads: 13 } })), pads.test(rec({ pads: 7, offer: { pads: 13 } })), pads.test(rec({ pads: 0, offer: { pads: 0 } }))], [false, true, true]);
  assert.deepEqual([rings.text({ rings: 0 }), rings.text({ rings: 42 })], ['Fly through half of the rings', 'Fly through half of the rings (21)']);
  assert.deepEqual([rings.test(rec({ rings: 20, offer: { rings: 42 } })), rings.test(rec({ rings: 21, offer: { rings: 42 } }))], [false, true]);
  for (const group of Object.values(BOUNTIES)) for (const q of group) assert.ok(typeof q.text(offer) === 'string' && typeof q.test(rec({ offer })) === 'boolean', q.id);
  assert.ok(count.tier0 > count.tier2 && count.tier2 > count.tier3 && count.tier3 > 50);
});

test('a daily run: 3x once a day, bounties once each, the streak over days, a clock set back earns nothing', () => {
  const day = (n) => dayKeyOf(new Date(Date.UTC(2026, 5, 10 + n, 12)));
  const run = (over = {}) => dailyRun({ ...createRaceTally(), ...createDailyTally(), ...over }, { rank: over.rank ?? 2, finished: over.finished ?? true }, over.medal ?? -1, { vehicle: 'jet', pads: 0, rows: 0, rings: 40 });
  const ch = { bounties: [BOUNTIES.result[0], BOUNTIES.style[0], BOUNTIES.jet_speed[0]] };        // podium, flow4, half of 40 rings
  let s = createProgressionState();
  assert.equal(dailyMultiplier(s, day(0)), 3);
  let r = applyDailyRun(s, day(0), run({ finished: false, rank: 8, flowPeak: 4 }), ch);            // did not finish: a bounty can still tick
  assert.deepEqual([r.bounties, r.bountyCredits, r.firstOfDay, r.streak], [[false, true, false], 250, false, 0]);
  assert.equal(dailyMultiplier(r.state, day(0)), 3);                                              // the 3x waits for a finish
  r = applyDailyRun(r.state, day(0), run({ flowPeak: 5, rings: 25 }), ch);
  assert.deepEqual([r.bounties, r.bountyCredits, r.streakCredits, r.firstOfDay, r.streak], [[true, false, true], 500, 100, true, 1]);
  assert.equal(dailyMultiplier(r.state, day(0)), 1);
  const third = applyDailyRun(r.state, day(0), run({ flowPeak: 5, rings: 25 }), ch);
  assert.deepEqual([third.bountyCredits, third.streakCredits, third.firstOfDay], [0, 0, false]);
  s = third.state; assert.equal(s.credits, 850);
  r = applyDailyRun(s, day(1), run({ rank: 5 }), ch); assert.deepEqual([r.streak, r.streakCredits, r.bounties], [2, 200, [false, false, false]]);
  assert.equal(currentStreak(r.state, day(2)), 2); assert.equal(currentStreak(r.state, day(3)), 0);
  const back = applyDailyRun(r.state, day(0), run({ flowPeak: 5, rings: 25 }), ch);               // the clock was set back a day
  assert.equal(back.state, r.state); assert.equal(dailyMultiplier(r.state, day(0)), 1);
  r = applyDailyRun(r.state, day(4), run(), ch); assert.deepEqual([r.streak, r.state.daily.bestStreak], [1, 2]);   // a missed day starts again
  s = r.state; for (let n = 5; n < 14; n++) { r = applyDailyRun(s, day(n), run(), ch); s = r.state; }
  assert.deepEqual([r.streak, r.streakCredits], [10, DAILY.STREAK_PAY * DAILY.STREAK_CAP]);
  const t = createDailyTally(); for (const e of [['near_miss', 0], ['near_miss', 1], ['drift_tier', 0, 2], ['drift_tier', 0, 1], ['pad', 0, 0, 'boost'], ['pad', 0, 0, 'weapon'], ['barrel_roll', 0, 1], ['barrel_roll', 0, 0]]) dailyTallyEvent(t, { type: e[0], racerId: e[1], value: e[2] ?? 0, detail: e[3] ?? '' });
  assert.deepEqual(t, { nearMisses: 1, drifts2: 1, pads: 1, rolls: 1 });
});

// ------------------------------------------------------------------------------------------------ the whole flow
test('the meta game: a daily run is stamped with the day it starts on, pays 3x once, and the streak follows the calendar', () => {
  let now = '2026-12-14';
  const store = memory(), g = createMetaGame({ storage: store, today: () => now });
  assert.deepEqual(RACE_KINDS, ['single', 'cup', 'daily', 'challenge', 'testDrive']);
  const ch = resolveDaily(now, buildTrack);
  assert.ok(ch && ch.attempt === 0 && ch.track.length > 0 && ch.recipe.source === 'daily');
  const cfg = createRaceConfig({ laps: ch.laps, aiCount: ch.aiCount, aiSkill: ch.aiSkill, mode: ch.mode });
  const race = (info, rank = 1) => {
    const ctx = { track: ch.track, config: cfg, meta: info };
    g.hooks.onRaceStart(ctx);
    for (let k = 0; k < 8; k++) g.hooks.onRaceEvent({ type: 'near_miss', racerId: 0, value: 0, detail: '', otherId: -1 }, ctx);
    g.hooks.onRaceFinish(results([1, 2, 3, 4, 5, 6, 7].slice(0, rank - 1).concat([0], [1, 2, 3, 4, 5, 6, 7].slice(rank - 1))).map((r) => (r.isPlayer ? { ...r, bestLapTime: 500 } : r)), ctx);
    return g.lastSummary();
  };
  assert.deepEqual(g.daily(), { dayKey: now, valid: true, raced: false, bounties: [false, false, false], multiplier: 3, streak: 0, bestStreak: 0, best: null, log: [] });
  const info = g.begin({ kind: 'daily', recipe: ch.recipe, vehicle: ch.vehicle, standard: true, attempt: ch.attempt });
  assert.deepEqual([info.kind, info.dayKey, info.multiplier, Object.isFrozen(info)], ['daily', now, 3, true]);
  now = '2026-12-15';                                                           // midnight passes during the race
  const s1 = race(info, 2), factor = (0.6 + 0.8 * 0.6) * 3;
  assert.deepEqual([s1.award.place, s1.daily.dayKey, s1.daily.firstOfDay, s1.daily.streak, s1.daily.streakCredits], [Math.round(320 * factor), '2026-12-14', true, 1, 100]);
  assert.deepEqual(ch.bounties.map((b) => b.id), ['silver_lap', 'clean', 'hits2']);
  assert.deepEqual(s1.daily.bounties, [false, true, false]);                    // a clean run; no Silver lap, no weapon hit
  assert.deepEqual(s1.daily.offer, raceOffer(ch.track, ch.laps, ch.vehicle, 0));
  assert.equal(g.getState().credits, s1.award.total + s1.daily.bountyCredits + s1.daily.streakCredits);
  assert.equal(g.begin({ kind: 'daily', recipe: ch.recipe, vehicle: ch.vehicle, dayKey: ch.dayKey }), null);  // yesterday's card is not started today
  const info2 = g.begin({ kind: 'daily', recipe: ch.recipe, vehicle: ch.vehicle, standard: true, dayKey: now });  // the next day: 3x again, streak 2
  assert.deepEqual([info2.dayKey, info2.multiplier, g.daily().streak], ['2026-12-15', 3, 1]);
  const s2 = race(info2, 1);
  assert.deepEqual([s2.daily.streak, s2.daily.streakCredits, g.begin({ kind: 'daily' }).multiplier, g.daily().raced], [2, 200, 1, true]);
  now = '2026-12-13';                                                           // the clock is set back: nothing to earn, nothing lost
  const before = g.getState().credits, info3 = g.begin({ kind: 'daily', recipe: ch.recipe });
  assert.deepEqual([info3.multiplier, g.daily().valid, g.daily().streak], [1, false, 2]);
  const s3 = race(info3, 1);
  assert.deepEqual([s3.daily.bountyCredits, s3.daily.streakCredits, s3.daily.firstOfDay], [0, 0, false]);
  assert.equal(g.getState().credits, before + s3.award.total); assert.equal(s3.award.factor, 0.6 + 0.8 * 0.6);
  now = '2026-12-18';                                                           // two days missed: the streak is gone
  assert.deepEqual([g.daily().streak, g.daily().bestStreak, g.daily().multiplier], [0, 2, 3]);
  const other = createMetaGame({ storage: store, today: () => now });           // a second tab on the same store
  assert.equal(other.getState().credits, g.getState().credits);
  assert.ok(other.buy('glow', 'amber').ok); assert.notEqual(g.getState().credits, other.getState().credits);
  assert.deepEqual(g.reload(), other.getState());                               // the storage event: read again, write nothing
});

test('the meta game: a cup of four races, a race left early changes nothing, autopilot books nothing, trophies open the next difficulty', () => {
  const g = createMetaGame({ storage: memory(), today: () => '2026-12-14' });
  assert.equal(g.startCup('cup-cyber_grid-pro'), null); assert.equal(g.startCup('cup-nowhere-novice'), null); assert.equal(g.nextCupRace(), null);
  const cfg = createRaceConfig({ laps: CUP.LAPS, aiCount: CUP.RIVALS, aiSkill: CUP.SKILL[0], mode: 'speed' });
  const race = (info, order) => { const ctx = { track: novice, config: cfg, meta: info }; g.hooks.onRaceStart(ctx); g.hooks.onRaceFinish(results(order), ctx); return g.lastSummary(); };
  const run = g.startCup('cup-cyber_grid-novice', { mode: 'speed', vehicle: 'car' });
  assert.ok(run && run.race === 0 && g.cupRun().cupId === 'cup-cyber_grid-novice');
  const first = g.nextCupRace();
  assert.deepEqual([first.trackId, first.laps, first.aiCount, first.aiSkill], ['cyber_grid-novice-01', 3, 7, CUP.SKILL[0]]);
  g.begin({ kind: 'cup' });                                                     // started and left: the same race is next, with the same seed
  assert.deepEqual(g.nextCupRace(), first);
  assert.equal(race(g.begin({ kind: 'cup', autopilot: true }), [0, 1, 2, 3, 4, 5, 6, 7]).cup, null); assert.equal(g.cupRun().race, 0);
  const a = race(g.begin({ kind: 'cup' }), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([a.cup.race, a.cup.done, a.cup.standings[0].racerId, a.cup.standings[0].points], [1, false, 0, 15]);
  assert.notEqual(g.nextCupRace().raceSeed, first.raceSeed); assert.equal(g.nextCupRace().rivalSeed, first.rivalSeed);
  race(g.begin({ kind: 'cup' }), [1, 0, 2, 3, 4, 5, 6, 7]); race(g.begin({ kind: 'cup' }), [0, 1, 2, 3, 4, 5, 6, 7]);
  const credits = g.getState().credits, end = race(g.begin({ kind: 'cup' }), [0, 2, 1, 3, 4, 5, 6, 7]);
  assert.deepEqual([end.cup.done, end.cup.place, end.cup.trophy, end.cup.prize, end.cup.champion], [true, 1, 0, CUP.PRIZE[0], -1]);
  assert.equal(g.getState().credits, credits + end.award.total + CUP.PRIZE[0]); assert.equal(g.cupRun(), null);
  assert.equal(race(g.begin({ kind: 'cup' }), [0, 1, 2, 3, 4, 5, 6, 7]).cup, null);        // no run in progress: an ordinary race
  assert.equal(g.hooks.isUnlocked('cup', 'cup-cyber_grid-pro'), false);
  g.startCup('cup-solar_ruins-novice'); for (let k = 0; k < 4; k++) race(g.begin({ kind: 'cup' }), [1, 2, 0, 3, 4, 5, 6, 7]);
  assert.deepEqual([g.getState().cups['cup-solar_ruins-novice'].best, g.hooks.isUnlocked('cup', 'cup-cyber_grid-pro')], [3, true]);
  g.startCup('cup-cyber_grid-pro'); g.abandonCup(); assert.equal(g.cupRun(), null);
});

test('the shop is shelved: nothing is locked, the prices and what a save holds stay', () => {
  assert.equal(SHOP.open, false);
  const store = memory(), g = createMetaGame({ storage: store, today: () => '2026-12-14', shop: SHOP.open });
  assert.ok(UNLOCKS.length > 0 && UNLOCKS.every((u) => u.price > 0 && g.hooks.isUnlocked(u.kind, u.id)));
  assert.ok(CUPS.every((c) => g.hooks.isUnlocked('cup', c.id))); assert.ok(g.hooks.isUnlocked('track', 'jet-astral_vortex-hyper-01'));
  assert.ok(g.startCup('cup-cyber_grid-hyper')); g.abandonCup();
  assert.ok(UNLOCK_KINDS.every((k) => g.getState().owned[k].length === 0), 'nothing is bought by it');
  const open = createMetaGame({ storage: store, today: () => '2026-12-14', shop: true });      // the shop back on the same save
  assert.equal(open.hooks.isUnlocked('part', 'basilisk_xp'), false); assert.equal(open.startCup('cup-cyber_grid-hyper'), null);
});

// ------------------------------------------------------------------------------------------------ the share codec
const catalog = [...buildCatalog(), ...buildJetCatalog()];
const catalogAt = (i) => catalog[i] || null;
function ghostLap(recipe, vehicle) {
  const track = buildCourse(recipe), cfg = createRaceConfig({ laps: 2, aiCount: 0, aiSkill: 1, raceSeed: 1, ghostEnabled: true, playerSpec: vehicle === 'jet' ? createJetSpec() : createVehicleSpec() });
  const race = createRace(track, cfg, { playerAutopilot: true });
  while (!race.results && race.time < 300) { race.step(null); race.drainEvents(() => {}); }
  return { track, record: ghostRecord('k', race.ghost.lastLap) };
}

test('share: a recipe alone is a handful of characters, in the URL alphabet, and comes back the same', () => {
  const c0 = encodeShare({ recipe: catalog[0], catalogIndex: 0 });
  assert.ok(/^[A-Za-z0-9_-]+$/.test(c0) && c0.length <= 6);
  for (const text of [c0, '#c=' + c0, 'c=' + c0, '  #c=' + c0 + ' ']) { const d = decodeShare(text, catalogAt); assert.ok(d.ok && d.recipe === catalog[0] && d.vehicle === 'car' && d.catalog && d.ghost === null); }
  const jet = decodeShare(encodeShare({ recipe: catalog[125], vehicle: 'jet', catalogIndex: 125 }), catalogAt);
  assert.ok(jet.ok && jet.recipe.id === catalog[125].id && jet.vehicle === 'jet');
  const custom = { ...catalog[9], id: 'custom-1', chunkSequence: ['s_chicane', 'sweeping_bank_right', 'hairpin_banked', 'sweeping_bank_right'], source: 'custom' };
  const d = decodeShare(encodeShare({ recipe: custom, vehicle: 'jet' }), catalogAt);
  assert.ok(d.ok && !d.catalog && d.vehicle === 'jet');
  assert.deepEqual([d.recipe.themeId, d.recipe.tier, d.recipe.seed, d.recipe.chunkSequence, d.recipe.source, d.recipe.id], [custom.themeId, custom.tier, custom.seed, custom.chunkSequence, 'shared', 'shared-' + custom.seed.toString(16).padStart(8, '0')]);
  const random = decodeShare(encodeShare({ recipe: { ...catalog[3], chunkSequence: null, seed: 0xffffffff } }), catalogAt);
  assert.ok(random.ok && random.recipe.seed === 0xffffffff && random.recipe.chunkSequence === null);
  const course = decodeShare(encodeShare({ recipe: { ...catalog[120] }, vehicle: 'jet' }), catalogAt);            // a jet course sent as a recipe
  assert.ok(course.ok && course.recipe.vehicle === 'jet' && course.recipe.chunkSequence.join() === catalog[120].chunkSequence.join());
  assert.equal(encodeShare({ recipe: { ...custom, chunkSequence: ['warp_gate'] } }), '');
  assert.equal(encodeShare({ recipe: { ...custom, themeId: 'moon' } }), '');
});

test('share: a ghost lap survives exactly, plays back within half a metre, and a long one drops to 5 Hz', () => {
  for (const [index, vehicle, limit] of [[0, 'car', 1300], [125, 'jet', 3300]]) {      // a jet's lap turns and climbs more since the pacing pass
    const { track, record } = ghostLap(catalog[index], vehicle);
    const f10 = framesFromGhost(record, 2), f5 = framesFromGhost(record, 4);
    assert.ok(Math.abs(f10.length - (record.n + 1) / 2) <= 1 && f5.length < f10.length);
    const code = encodeShare({ recipe: catalog[index], vehicle, catalogIndex: index, ghost: { lapTime: record.lapTime, frames: f10 } });
    assert.ok(code.length < limit, `${vehicle}: ${code.length} characters`);
    const d = decodeShare(code, catalogAt);
    assert.ok(d.ok && d.ghost.hz === 10 && Math.abs(d.ghost.lapTime - record.lapTime) <= 0.0005);
    assert.deepEqual(d.ghost.frames.map((q) => [q.t, q.x, q.y, q.roll & 255]), f10.map((q) => [q.t, q.x, q.y, q.roll & 255]));
    const back = createGhostPlayer(ghostRecordFromShare(d.ghost, track.length, vehicle)), orig = createGhostPlayer(record), a = {}, b = {};
    let worst = 0, n = 0;
    for (let tau = record.t0 + 0.2; tau < record.t0 + record.lapTime - 0.3; tau += 0.137) {
      if (!orig.pose(tau, a) || !back.pose(tau - record.t0, b)) continue;
      let dt = Math.abs(a.t - b.t); dt = Math.min(dt, 1 - dt); n++;
      worst = Math.max(worst, Math.abs(a.x - b.x), Math.abs(a.y - b.y), dt * track.length);
    }
    assert.ok(n > 100 && worst < 0.5, `${vehicle}: ${worst.toFixed(2)} m over ${n} poses`);
    // with a 5 Hz copy at hand, a code over the soft limit is sent at 5 Hz
    const soft = encodeShare({ recipe: catalog[index], vehicle, catalogIndex: index, ghost: { lapTime: record.lapTime, frames: f10 }, ghost5: { lapTime: record.lapTime, frames: f5 } });
    const ds = decodeShare(soft, catalogAt);
    assert.equal(ds.ghost.hz, code.length > SHARE.SOFT_CHARS ? 5 : 10);
  }
});

test('share: a code is untrusted. Damage, truncation, another version and nonsense are refused, never thrown', () => {
  const { record } = ghostLap(catalog[0], 'car');
  const code = encodeShare({ recipe: catalog[0], catalogIndex: 0, ghost: { lapTime: record.lapTime, frames: framesFromGhost(record, 2) } });
  const flip = (s, k) => s.slice(0, k) + (s[k] === 'A' ? 'B' : 'A') + s.slice(k + 1);
  let refused = 0;
  for (let k = 0; k < code.length; k += 7) { const d = decodeShare(flip(code, k), catalogAt); assert.equal(typeof d.ok, 'boolean'); if (!d.ok) refused++; }
  assert.ok(refused >= Math.floor(code.length / 7));                       // a changed character does not pass the checksum
  for (let cut = 1; cut < code.length; cut += 11) assert.equal(decodeShare(code.slice(0, cut), catalogAt).ok, false);
  assert.equal(decodeShare(encodeShare({ recipe: catalog[0], catalogIndex: 200 }), catalogAt).reason, 'recipe');
  for (const [text, reason] of [['', 'empty'], ['#c=', 'empty'], [null, 'empty'], [42, 'empty'], ['a b c', 'alphabet'], ['%%%%', 'alphabet'], ['A'.repeat(SHARE.MAX_CHARS + 1), 'length'], ['AAAA', 'short'], ['AAAAAAAA', 'checksum']]) assert.equal(decodeShare(text, catalogAt).reason, reason);
  const rng = (() => { let s = 12345; return () => { s = (s * 1103515245 + 12345) >>> 0; return s / 4294967296; }; })();
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  for (let k = 0; k < 2000; k++) { let s = ''; const n = 1 + Math.floor(rng() * 300); for (let i = 0; i < n; i++) s += abc[Math.floor(rng() * 64)]; assert.equal(typeof decodeShare(s, catalogAt).ok, 'boolean'); }
});

test('share: a decoded ghost is a ghost the race accepts and plays, finite and on the track', () => {
  const { track, record } = ghostLap(catalog[0], 'car');
  const code = encodeShare({ recipe: catalog[0], vehicle: 'car', catalogIndex: 0, ghost: { lapTime: record.lapTime, frames: framesFromGhost(record, 2) } });
  const d = decodeShare('#c=' + code, catalogAt), friend = ghostRecordFromShare(d.ghost, track.length, d.vehicle, recordKey(d.recipe, d.vehicle));
  assert.deepEqual([friend.v, friend.key, friend.hz, friend.lapTime], [1, recordKey(catalog[0], 'car'), 20, d.ghost.lapTime]);
  const race = createRace(track, createRaceConfig({ laps: 2, aiCount: 0, aiSkill: 1, raceSeed: 1, ghostEnabled: true }), { playerAutopilot: true, ghost: friend });
  let seen = 0, bad = 0;
  while (!race.results && race.time < 300) {
    race.step(null); race.drainEvents(() => {});
    const g = race.ghost;
    if (g && g.visible) { seen++; const q = g.state; if (![q.t, q.x, q.y, q.speed].every(Number.isFinite) || q.t < 0 || q.t >= 1 || Math.abs(q.x) > 40) bad++; }
  }
  assert.ok(race.results && seen > 1000 && bad === 0, `${seen} ghost steps, ${bad} bad`);
});
