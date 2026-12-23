import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTrack, sequenceIssues, validateSequence, allowedNext } from '../../src/engine/trackGrammar.js';
import { padHash } from '../../src/engine/obstacles.js';
import { recipeV1 as getRecipe } from '../lib/synthTracks.mjs';
import { CHUNK_IDS } from '../../src/contracts.js';
import { mulberry32 } from '../../src/engine/prng.js';

const golden = JSON.parse(fs.readFileSync(new URL('../golden/catalog.v1.json', import.meta.url)));
const G = new Map(golden.tracks.map((t) => [t.id, t]));

test('the four first-slot recipes of cyber_grid reproduce the fixture', () => {
  for (const id of ['cyber_grid-novice-01', 'cyber_grid-pro-01', 'cyber_grid-master-01', 'cyber_grid-hyper-01']) {
    const tr = buildTrack(getRecipe(id)), g = G.get(id);
    assert.equal(tr.attempt, g.attempt, id);
    assert.equal(Math.round(tr.length * 100) / 100, g.length, id);
    assert.equal(tr.geometryHash, g.geometryHash, id);
    assert.equal(tr.attrHash, g.attrHash, id);
    assert.equal(padHash(tr.pads), g.padHash, id);
    assert.equal(tr.exactHash, g.exactHash, id);
    assert.equal(typeof tr.getFrameAt, 'function');
  }
});

test('a bad sequence returns an error and does not throw', () => {
  const r = buildTrack({ ...getRecipe('cyber_grid-novice-01'), chunkSequence: ['not_a_chunk'] });
  assert.equal(r.error, 'invalid_sequence');
  assert.ok(r.problems.length > 0);
});

test('every sequenceIssues message, in the right list', () => {
  const cases = [
    [[], 'pending', 'sequence is empty'],
    [Array(25).fill('sweeping_bank_left'), 'errors', 'at most 24 chunks'],
    [['not_a_chunk'], 'errors', '#1: unknown chunk "not_a_chunk"'],
    [['straight_sprint'], 'errors', '#1: straight_sprint cannot follow straight_sprint'],
    [['sweeping_bank_left', 'inverted_ceiling_tunnel'], 'errors', '#2: tunnel needs a mobius_half_flip before it'],
    [['mobius_half_flip', 'mobius_half_flip'], 'errors', '#2: put an inverted_ceiling_tunnel between two flips'],
    [['mobius_half_flip', 'sweeping_bank_left'], 'errors', '#2: sweeping_bank_left cannot be driven inverted'],
    [Array(14).fill(0).map((_, i) => (i % 2 ? 'sweeping_bank_left' : 'sweeping_bank_right')), 'errors', 'sequence is too long: about 5260 m of 5000 m'],
    [['mobius_half_flip', 'inverted_ceiling_tunnel'], 'pending', 'sequence ends inverted: add a second mobius_half_flip'],
    [['zero_g_launch_ramp'], 'pending', 'sequence ends in the air: add wide_landing_deck'],
  ];
  for (const [seq, list, msg] of cases) {
    const q = sequenceIssues(seq);
    assert.ok(q[list].includes(msg), `${JSON.stringify(seq)}: ${JSON.stringify(q)}`);
  }
  assert.deepEqual(sequenceIssues([]), { errors: [], pending: ['sequence is empty'] });
  assert.deepEqual(validateSequence(['zero_g_launch_ramp', 'wide_landing_deck']), []);
});

test('allowedNext', () => {
  assert.equal(allowedNext([]).length, 16);
  assert.deepEqual(allowedNext(['zero_g_launch_ramp']), ['wide_landing_deck']);
  assert.deepEqual(allowedNext(['mobius_half_flip']), ['inverted_ceiling_tunnel']);
  assert.equal(allowedNext(['mobius_half_flip', 'inverted_ceiling_tunnel', 'mobius_half_flip']).length, 18);
});

test('400 editor walks never produce an error and never finish on an invalid sequence', () => {
  const r2 = mulberry32(777);
  let badPrefix = 0, badFinal = 0, finished = 0;
  for (let trial = 0; trial < 400; trial++) {
    const want = 2 + Math.floor(r2() * 10); const seq = [];
    for (let k = 0; k < 40; k++) {
      const opts = allowedNext(seq); if (!opts.length) break;
      seq.push(opts[Math.floor(r2() * opts.length)]);
      const q = sequenceIssues(seq); if (q.errors.length) badPrefix++;
      if (seq.length >= want && q.pending.length === 0) break;
      if (seq.length >= 24) break;
    }
    const q = sequenceIssues(seq); if (q.pending.length || q.errors.length) continue;
    finished++; if (validateSequence(seq).length) badFinal++;
  }
  assert.equal(badPrefix, 0);
  assert.equal(badFinal, 0);
  assert.ok(finished > 300, `finished ${finished}`);
});

test('replaying cyber_grid-novice-01 as a custom sequence rebuilds it bit for bit', () => {
  const r = getRecipe('cyber_grid-novice-01');
  const tr = buildTrack(r);
  const seq = tr.chunks.filter((c) => c.role === 'outbound').slice(1).map((c) => c.chunkId);
  const c2 = buildTrack({ ...r, chunkSequence: seq, source: 'custom' });
  assert.equal(c2.exactHash, 4207832074);
  assert.ok(seq.every((id) => CHUNK_IDS.includes(id)));
});
