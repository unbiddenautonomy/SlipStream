// Stage 5 wiring that is not in the package's tests: the 150 official keys, a label for every award line the award
// table can produce, and the medal names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { officialKeys, officialKey, shareCatalog } from '../../src/meta/officialTracks.js';
import { raceAward, PAY, MEDAL_IDS } from '../../src/meta/progression.js';
import { AWARD_LABELS, awardLabel, MEDAL_NAMES, creditsText } from '../../src/ui/awardView.js';
import { getRecipe, recordKey } from '../../src/tracks/catalog.js';
import { buildJetCatalog } from '../../src/tracks/jetCourses.js';

test('official tracks: exactly 150 keys, circuits as a car and jet courses as a jet only', () => {
  assert.equal(officialKeys().size, 150);
  const c = getRecipe('cyber_grid-novice-01'), j = buildJetCatalog()[0];
  assert.equal(officialKey(c, 'car'), recordKey(c, 'car'));
  assert.equal(officialKey(c, 'jet'), null);                    // a circuit flown as a jet keeps no medal
  assert.equal(officialKey(j, 'jet'), recordKey(j, 'jet'));
  assert.equal(officialKey({ ...c, seed: c.seed + 1 }, 'car'), null);
  assert.equal(officialKey(null, 'car'), null);
  assert.equal(shareCatalog().length, 150);
});

test('award view: every line id raceAward can produce has a label', () => {
  const a = raceAward({ rank: 1, finished: true, laps: 3, aiCount: 7, aiSkill: 1, mode: 'combat', flowPeak: 5, clean: true, rings: 10,
    weaponHits: 1, deflects: 1, untouched: true, medalBefore: -1, medalNow: 3, official: true, multiplier: 1 });
  const ids = new Set(a.lines.map((l) => l.id));
  for (const id of ['place', 'flow', 'clean', 'rings', 'hits', 'deflects', 'untouched', ...MEDAL_IDS.map((m) => 'medal_' + m)]) assert.ok(AWARD_LABELS[id], id);
  for (const id of ids) assert.notEqual(awardLabel(id), id, `${id} has a label`);
  assert.equal(AWARD_LABELS.place, 'Finishing place');
  assert.equal(AWARD_LABELS.medal_ace, 'First Ace medal');
  assert.equal(MEDAL_NAMES.length, PAY.MEDAL.length);
  assert.equal(creditsText(41200), '41,200');
  assert.equal(creditsText(-5), '0');
});

test('results menu: a cup race goes on to the next race and never offers a restart of a booked race', async () => {
  const { resultItems, RESULT_ITEMS } = await import('../../src/ui/hud.js');
  assert.equal(resultItems(null), RESULT_ITEMS);
  assert.equal(resultItems({ award: null, daily: null, cup: null }), RESULT_ITEMS);
  assert.deepEqual(resultItems({ cup: { done: false } }).map((x) => x[1]), ['next', 'cups', 'share']);
  assert.deepEqual(resultItems({ cup: { done: true } }).map((x) => x[1]), ['cups', 'studio', 'share']);
});

test('share link: one function builds it; a catalog track is 6 characters and decodes to the same recipe and vehicle', async () => {
  const { buildShareLink, catalogIndexOf } = await import('../../src/ui/shareLink.js');
  const { decodeShare } = await import('../../src/meta/shareCodec.js');
  const c = getRecipe('solar_ruins-pro-02'), j = buildJetCatalog()[29], cat = shareCatalog();
  assert.equal(catalogIndexOf(j), 149);
  for (const [recipe, vehicle] of [[c, 'car'], [c, 'jet'], [j, 'jet']]) {
    const link = buildShareLink({ recipe, vehicle, base: 'https://example.test/' });
    assert.equal(link.chars, 6);
    assert.ok(link.url.startsWith('https://example.test/#c='));
    const d = decodeShare(link.url.slice(link.url.indexOf('#')), (i) => cat[i] || null);
    assert.equal(d.ok, true); assert.equal(d.recipe.id, recipe.id); assert.equal(d.vehicle, vehicle); assert.equal(d.ghost, null);
  }
  const random = { ...c, id: 'seed-x', seed: 12345, source: 'custom' };
  assert.equal(catalogIndexOf(random), -1);
  const d = decodeShare(buildShareLink({ recipe: random }).code);
  assert.equal(d.ok, true); assert.equal(d.recipe.source, 'shared'); assert.equal(d.recipe.seed, 12345);
});
