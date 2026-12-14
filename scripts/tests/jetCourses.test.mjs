// Jet courses (Stage 4): the six jet chunks, the sequence rules, the 30 recipes and the builder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JET_CHUNK_IDS, CHUNK_IDS, THEME_IDS, FRAME_COUNT, validateTrackRecipe, createJetSpec, createRaceConfig, createInputState, FIXED_DT } from '../../src/contracts.js';
import { G } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { createRace } from '../../src/engine/race.js';
import { TUNING } from '../../src/engine/tuning.js';
import {
  JC, JET_BUILD, JET_NOMINAL_LEN, JET_HAZARD_FREE, JET_SEQUENCES, jetSequenceIssues, buildJetCatalog, buildJetCourse, buildCourse,
  getJetRecipe, jetRecipesFor,
} from '../../src/tracks/jetCourses.js';

const DEG = Math.PI / 180;
const cache = new Map();
const course = (id) => { if (!cache.has(id)) cache.set(id, buildJetCourse(getJetRecipe(id))); return cache.get(id); };

test('the six jet chunks: builders, nominal lengths, designed pitch and roll', () => {
  assert.deepEqual(Object.keys(JET_BUILD), JET_CHUNK_IDS);
  for (const id of JET_CHUNK_IDS) {
    let lo = Infinity, hi = 0;
    for (const u of [0, 0.999999]) {
      const prims = JET_BUILD[id](() => u, { dir: 1, tier: 2, tight: 1 });
      let len = 0, pitch = 0, roll = 0, turn = 0;
      for (const p of prims) { len += p.len; pitch += p.dPitch || 0; roll += p.dRoll || 0; turn += p.turn || 0; }
      lo = Math.min(lo, len); hi = Math.max(hi, len);
      assert.ok(Math.abs(pitch) < 1e-12, `${id} ends level`);
      assert.ok(Math.abs(roll % (2 * Math.PI)) < 1e-9 || Math.abs(Math.abs(roll) - 2 * Math.PI) < 1e-9, `${id} ends upright`);
      const last = prims[prims.length - 1];
      assert.ok((last.w ?? 1) === 1 && !last.gap && (last.split ?? 0) === 0 && (last.profile || 'open') !== 'tunnel');
      if (id !== 'orbital_debris_field') assert.ok(Math.abs(turn) < 1e-9, `${id} turns ${turn}`);
    }
    assert.ok(Math.abs((lo + hi) / 2 - JET_NOMINAL_LEN[id]) < 1, `${id}: nominal ${JET_NOMINAL_LEN[id]} for ${lo} to ${hi}`);
  }
  const shaft = JET_BUILD.vertical_reactor_shaft(() => 0.5, { dir: 1, tier: 2, tight: 1 });
  assert.ok(Math.abs(shaft[1].dPitch - 76 * DEG) < 1e-12 && shaft[1].profile === 'tunnel' && 76 * DEG < JC.MAX_PITCH);
  assert.ok(JET_BUILD.atmosphere_reentry_dive(() => 0.5, { dir: 1 })[1].gap);
  assert.ok(!JET_HAZARD_FREE.has('orbital_debris_field') && JET_HAZARD_FREE.size === 5);
});

test('sequence rules: known ids, sockets, inversion, length and at least two jet chunks', () => {
  const ok = ['sweeping_bank_right', 'orbital_debris_field', 'sweeping_bank_right', 'inverted_sky_rings'];
  assert.deepEqual(jetSequenceIssues(ok), []);
  assert.match(jetSequenceIssues([]).join(), /empty/);
  assert.match(jetSequenceIssues(['sweeping_bank_right', 'warp_gate']).join(), /unknown chunk "warp_gate"/);
  assert.match(jetSequenceIssues(['sweeping_bank_right', 'twin_helix_weave']).join(), /at least 2 jet chunks/);
  assert.match(jetSequenceIssues(['twin_helix_weave', 'twin_helix_weave']).join(), /cannot follow itself/);
  assert.match(jetSequenceIssues(['zero_g_launch_ramp', 'twin_helix_weave', 'inverted_sky_rings']).join(), /needs a flat exit/);
  assert.match(jetSequenceIssues(['mobius_half_flip', 'twin_helix_weave', 'inverted_sky_rings']).join(), /cannot start inverted/);
  assert.match(jetSequenceIssues(['twin_helix_weave', 'hairpin_banked', 'upward_spire_climb', 'inverted_sky_rings']).join(), /upward_spire_climb cannot follow hairpin_banked/);
  assert.match(jetSequenceIssues(new Array(8).fill(0).flatMap(() => ['abyss_canyon_slalom', 'inverted_sky_rings'])).join(), /too long/);
});

test('the catalog: 30 recipes, 8 8 7 7 by theme, every tier, unique ids names and seeds, all valid', () => {
  const cat = buildJetCatalog();
  assert.equal(cat.length, 30);
  assert.deepEqual(THEME_IDS.map((t) => jetRecipesFor(t).length), [8, 8, 7, 7]);
  assert.deepEqual([0, 1, 2, 3].map((tier) => cat.filter((r) => r.tier === tier).length), [8, 8, 8, 6]);
  for (const key of ['id', 'name', 'seed']) assert.equal(new Set(cat.map((r) => r[key])).size, 30, key);
  assert.equal(JET_SEQUENCES.flat().length, 30);
  assert.equal(new Set(cat.map((r) => r.chunkSequence.join())).size, 30);
  for (const r of cat) {
    assert.equal(r.vehicle, 'jet'); assert.match(r.id, /^jet-[a-z_]+-(novice|pro|master|hyper)-0[12]$/);
    assert.deepEqual(validateTrackRecipe(r), []);
    assert.deepEqual(jetSequenceIssues(r.chunkSequence), []);
    const jets = r.chunkSequence.filter((id) => JET_CHUNK_IDS.includes(id)).length;
    assert.ok(jets >= [2, 3, 4, 5][r.tier], `${r.id}: ${jets} jet chunks`);
    assert.ok(Object.isFrozen(r) && Object.isFrozen(r.chunkSequence));
  }
  for (const id of JET_CHUNK_IDS) assert.ok(cat.filter((r) => r.chunkSequence.includes(id)).length >= 10, id);
  assert.equal(getJetRecipe('jet-solar_ruins-hyper-01').tier, 3);
  assert.equal(buildJetCatalog(), cat);
});

test('a built course is an ordinary TrackDef with jet chunk labels, inside the jet gates, built the same twice', () => {
  const id = 'jet-cyber_grid-pro-01', tr = course(id), again = buildJetCourse(getJetRecipe(id));
  assert.equal(tr.error, undefined);
  assert.equal(tr.frames.length, FRAME_COUNT);
  assert.equal(tr.exactHash, again.exactHash);
  assert.ok(tr.stats.pitchMax > 66 * DEG && tr.stats.pitchMax <= JC.MAX_PITCH && tr.stats.kMax <= G.MAX_CURVATURE);
  assert.ok(tr.length >= G.CUSTOM_LEN[0] && tr.length <= G.CUSTOM_LEN[1]);
  const ids = new Set(tr.chunks.map((c) => c.chunkId));
  for (const want of ['vertical_reactor_shaft', 'atmosphere_reentry_dive', 'orbital_debris_field']) assert.ok(ids.has(want), want);
  for (const c of tr.chunks) assert.ok(CHUNK_IDS.includes(c.chunkId) || JET_CHUNK_IDS.includes(c.chunkId));
  assert.ok(tr.chunks.find((c) => c.chunkId === 'vertical_reactor_shaft').hazardFree);
  assert.ok(!tr.chunks.find((c) => c.chunkId === 'orbital_debris_field').hazardFree);
  assert.ok(tr.frames.some((f) => f.chunkId === 'vertical_reactor_shaft' && f.profileType === 'tunnel'));
  assert.equal(tr.gaps.length, 1);
  assert.ok(tr.anchors.some((a) => a.chunkId === 'vertical_reactor_shaft' && a.kind === 'spire'));
  assert.ok(Math.abs(tr.rollWinding % (2 * Math.PI)) < 1e-9);
  for (const f of tr.frames) assert.ok(Number.isFinite(f.position.x + f.position.y + f.position.z + f.normal.x + f.curveLat + f.curveVert));
});

test('buildCourse: a jet recipe goes to the jet builder, any other to the grammar; a bad jet recipe returns an error', () => {
  assert.equal(buildCourse(getJetRecipe('jet-astral_vortex-novice-02')).recipe.vehicle, 'jet');
  assert.equal(buildCourse(getRecipe('cyber_grid-novice-01')).recipe.id, 'cyber_grid-novice-01');
  assert.equal(buildJetCourse(getRecipe('cyber_grid-novice-01')).error, 'invalid_sequence');
  assert.equal(buildJetCourse({ ...getJetRecipe('jet-astral_vortex-novice-02'), chunkSequence: ['twin_helix_weave'] }).error, 'invalid_sequence');
});

test('a jet course takes jets only; over a gap there is no deck: below -5 m the drone takes over', () => {
  const tr = course('jet-cyber_grid-pro-01');
  assert.throws(() => createRace(tr, createRaceConfig({ aiCount: 0, raceSeed: 1 }), {}), /jet course needs a jet race/);
  const race = createRace(tr, createRaceConfig({ laps: 3, aiCount: 0, raceSeed: 1, ghostEnabled: false, flightAssist: false, playerSpec: createJetSpec() }), {});
  const gap = tr.gaps[0], L = tr.length, c = race.racers[0], a = race.aux[0], ev = [], inp = createInputState();
  while (race.time < -1.5 * FIXED_DT) race.step(null);
  race.step(inp); a.s = gap.tStart * L - 40; c.speed = 90; c.y = 3;
  let lowOnDeck = Infinity;
  for (let k = 0; k < 600 && !ev.some((e) => e.type === 'wreck'); k++) {
    c.x = 0; a.psiV = 0; inp.pitch = -1;
    race.step(inp); race.drainEvents((e) => ev.push(e));
    if (a.s < gap.tStart * L) lowOnDeck = Math.min(lowOnDeck, c.y);
  }
  assert.ok(Math.abs(lowOnDeck - TUNING.jet.Y_MIN) < 1e-9);
  const w = ev.find((e) => e.type === 'wreck');
  assert.equal(w.detail, 'gap');
  assert.ok(ev.some((e) => e.type === 'boundary' && e.value === 1 && e.time < w.time));
  assert.ok(a.respawnS > gap.tEnd * L);                       // back in play past the far lip
});

test('eight jets on rivals finish a jet course of every tier', async () => {
  const { runRace } = await import('../lib/raceHarness.mjs');
  for (const id of ['jet-astral_vortex-novice-02', 'jet-cyber_grid-pro-01', 'jet-astral_vortex-master-01', 'jet-solar_ruins-hyper-01']) {
    const st = runRace(course(id), { mode: 'combat', playerSpec: createJetSpec(), raceSeed: 3 });
    assert.deepEqual(st.violations, [], id);
    assert.equal(st.unfinished, 0, id);
    assert.equal(st.counts['wreck:corridor'] || 0, 0, id);
  }
});
