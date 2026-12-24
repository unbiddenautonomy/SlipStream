// Turn boards and fork boards (Stage 2 prompt 6.8 and 8.2): the board counts of the tour table, where they stand, which side.
import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogV1 } from '../lib/synthTracks.mjs';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { planSigns } from '../../src/render/trackSigns.js';

const TOUR = {
  'cyber_grid-pro-04': { turn: 6, sharp: 4, fork: 0, vertical: 0 },
  'arctic_overdrive-hyper-01': { turn: 7, sharp: 0, fork: 4, vertical: 2 },
  'cyber_grid-pro-03': { turn: 11, sharp: 0, fork: 0, vertical: 0 },
};
const cat = catalogV1();

for (const [id, want] of Object.entries(TOUR)) {
  test(`trackSigns: ${id}`, () => {
    const tr = buildTrack(cat.find((c) => c.id === id)), signs = planSigns(tr);
    const turns = signs.filter((s) => s.kind === 'turn'), forks = signs.filter((s) => s.kind === 'fork');
    assert.deepEqual({ turn: turns.length, sharp: turns.filter((s) => s.sharp).length, fork: forks.length, vertical: forks.filter((s) => s.vertical).length }, want);
    for (const s of signs) {
      const f = tr.frames[s.frame];
      assert.equal(f.t, s.t, 'a board stands on its frame');
      assert.ok(f.profileType === 'open' && f.hasRails && !f.isGap, `board frame ${s.frame} is open, railed and solid`);
    }
    for (const s of turns) { assert.equal(s.side, -s.dir, 'a turn board stands on the outside'); assert.ok(s.dir === 1 || s.dir === -1); }
    for (let k = 1; k < signs.length; k++) assert.ok(signs[k].t >= signs[k - 1].t, 'ascending in t');
  });
}
