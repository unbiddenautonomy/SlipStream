// Curation: the curate pass over the golden fixture and its gates (plan 04 section 4.6; tests of 07 slice 11). Every
// test works on a scratch copy of the fixture in a temporary directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCatalog } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { goldenEntry, GOLDEN_FIELDS, overridesSource } from '../../src/tracks/curation.js';
import { runCurate, FIXTURE } from '../curate.mjs';

const ORIGINAL = fs.readFileSync(FIXTURE, 'utf8');
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slipstream-curate-'));
  const file = path.join(dir, 'catalog.v1.json');
  fs.writeFileSync(file, ORIGINAL);
  return file;
}
function run(file, overrides, write = false) {
  const lines = [];
  const res = runCurate({ fixturePath: file, overrides, write, log: (s) => lines.push(s) });
  return { res, lines, text: lines.join('\n') };
}

const SEQ = ['sweeping_bank_left', 'wave_undulation', 'gauntlet_weave', 's_chicane', 'zero_g_launch_ramp', 'wide_landing_deck', 'upward_spire_climb', 'split_fork_lateral'];
const ROUND_TRIP = {
  'cyber_grid-pro-03': { seed: 12345 },
  'arctic_overdrive-pro-02': { seed: 777, name: 'Owner Pick' },
  'solar_ruins-master-02': { seed: 99, chunkSequence: SEQ },
};

test('with no overrides: 0 replaced, 0 renamed, 120 untouched | OK, and nothing is written', () => {
  const file = scratch();
  const { res } = run(file, {}, true);
  assert.equal(res.summary, 'curate: 0 replaced, 0 renamed, 120 untouched | OK');
  assert.equal(res.wrote, false);
  assert.equal(fs.readFileSync(file, 'utf8'), ORIGINAL);
});

test('three-slot round trip: 3 replaced, 2 renamed, 115 untouched | OK; after --write the golden comparison passes', () => {
  const file = scratch();
  const first = run(file, ROUND_TRIP, true);
  assert.equal(first.res.summary, 'curate: 3 replaced, 2 renamed, 115 untouched | OK', first.text);
  assert.equal(first.res.wrote, true);
  for (const c of first.res.changed) assert.deepEqual(c.problems, [], c.id);
  assert.match(first.text, /cyber_grid-pro-03: Quantum Circuit -> \S+ \S+ \| seed 12345 \|/);
  assert.match(first.text, /arctic_overdrive-pro-02: Tundra Run -> Owner Pick \| seed 777 \|/);

  // exactly the five entries differ, the two renamed ones in name only
  const before = JSON.parse(ORIGINAL), after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(after.masterSeed, before.masterSeed); assert.equal(after.grammarVersion, before.grammarVersion);
  const diff = after.tracks.map((t, k) => [t, before.tracks[k]]).filter(([a, b]) => JSON.stringify(a) !== JSON.stringify(b));
  assert.deepEqual(diff.map(([a]) => a.id).sort(), [...Object.keys(ROUND_TRIP), ...first.res.renamed].sort());
  for (const id of first.res.renamed) {
    const [a, b] = diff.find(([x]) => x.id === id);
    assert.deepEqual({ ...a, name: b.name }, b, `${id} changes only its name`);
  }
  assert.deepEqual(after.tracks.find((t) => t.id === 'solar_ruins-master-02').chunkSequence, SEQ);

  // the golden comparison with these overrides: the rebuilt slots match on the nine fields, every other entry is the
  // original one (already covered by the golden check) apart from the two names
  const cat = buildCatalog(after.masterSeed, ROUND_TRIP), byId = new Map(after.tracks.map((t) => [t.id, t]));
  for (const recipe of cat) {
    const e = byId.get(recipe.id);
    assert.equal(e.name, recipe.name, recipe.id);
    if (!(recipe.id in ROUND_TRIP)) continue;
    const got = goldenEntry(recipe, buildTrack(recipe));
    for (const f of GOLDEN_FIELDS) assert.equal(got[f], e[f], `${recipe.id} ${f}`);
  }
  // a second run finds nothing to replace
  const second = run(file, ROUND_TRIP, true);
  assert.equal(second.res.summary, 'curate: 0 replaced, 0 renamed, 120 untouched | OK');
  assert.equal(second.res.wrote, false);
});

test('bad replacements fail with their message and leave the fixture byte-identical', () => {
  const cases = [
    ['an unknown chunk', { 'cyber_grid-novice-03': { seed: 5, chunkSequence: ['sweeping_bank_left', 'warp_tunnel'] } }, /unknown chunk \\?"warp_tunnel/],
    ['a sequence ending in the air', { 'cyber_grid-novice-03': { seed: 5, chunkSequence: ['sweeping_bank_left', 'zero_g_launch_ramp'] } }, /ends in the air/],
    ['a Hyper slot given a Novice-length track', { 'astral_vortex-hyper-01': { seed: 5, chunkSequence: ['sweeping_bank_left', 's_chicane', 'corkscrew_360_cw', 'sweeping_bank_right'] } }, /outside the tier window/],
    ['two equal explicit names', { 'solar_ruins-novice-01': { seed: 3722767242, name: 'Twin Pick' }, 'solar_ruins-pro-01': { seed: 3722767243, name: 'Twin Pick' } }, /duplicate name in solar_ruins: Twin Pick/],
    ['an unknown slot', { 'cyber_grid-novice-99': { seed: 5 } }, /unknown catalog slot cyber_grid-novice-99/],
  ];
  for (const [what, overrides, message] of cases) {
    const file = scratch();
    const { res, text } = run(file, overrides, true);
    assert.equal(res.ok, false, what);
    assert.match(res.summary, /\| FAILED$/, what);
    assert.match(text, message, `${what}:\n${text}`);
    assert.equal(res.wrote, false, what);
    assert.equal(fs.readFileSync(file, 'utf8'), ORIGINAL, `${what}: the fixture is unchanged`);
  }
});

test('Export: the CURATED_OVERRIDES statement parses as JavaScript, in catalog order, and gives back the picks', async () => {
  const picks = { 'solar_ruins-master-02': { seed: 99, chunkSequence: SEQ }, 'cyber_grid-pro-03': { seed: 777, name: "Owner's \"Pick\"" } };
  const text = overridesSource(picks);
  assert.match(text, /^export const CURATED_OVERRIDES = Object\.freeze\(\{\n  'cyber_grid-pro-03'.*\n  'solar_ruins-master-02'.*\n\}\);$/);
  const mod = await import('data:text/javascript,' + encodeURIComponent(text));
  assert.deepEqual(mod.CURATED_OVERRIDES, picks);
  assert.equal(overridesSource({}), 'export const CURATED_OVERRIDES = Object.freeze({\n});');
});
