import test from 'node:test';
import assert from 'node:assert/strict';
import { CHUNK_IDS, SOCK, adjacency, BUILD, TIER_TIGHT, NOMINAL_LEN, socketOf } from '../../src/engine/chunkLibrary.js';
import { mulberry32 } from '../../src/engine/prng.js';

const MATRIX = `
 0 straight    0 1 1 1 1 1 1 1 0 1  1  1  1  0  1  1  1  0  1  1
 1 sweep L     1 1 1 1 1 1 1 1 0 1  1  1  1  0  1  1  1  1  1  1
 2 sweep R     1 1 1 1 1 1 1 1 0 1  1  1  1  0  1  1  1  1  1  1
 3 chicane     1 1 1 0 1 1 1 1 0 1  1  1  1  0  1  1  1  1  1  1
 4 hairpin     1 1 1 1 0 0 0 1 0 1  1  1  0  0  1  0  1  1  1  1
 5 cork cw     1 1 1 1 1 0 0 1 0 1  1  1  1  0  1  1  1  1  1  1
 6 cork ccw    1 1 1 1 1 0 0 1 0 1  1  1  1  0  1  1  1  1  1  1
 7 mobius      1 1 1 1 1 1 1 1 1 1  1  1  1  0  1  1  1  1  1  1
 8 tunnel      0 0 0 0 0 0 0 1 1 0  0  0  0  0  0  0  0  0  0  0
 9 halfpipe    1 1 1 1 1 1 1 1 0 0  1  1  1  0  1  1  1  1  1  1
10 fork lat    1 1 1 1 1 1 1 1 0 1  0  0  1  0  1  1  1  1  1  1
11 fork vert   1 1 1 1 1 1 1 1 0 1  0  0  1  0  1  1  1  1  1  1
12 ramp        0 0 0 0 0 0 0 0 0 0  0  0  0  1  0  0  0  0  0  0
13 deck        1 1 1 1 1 1 1 1 0 1  1  1  0  0  1  1  1  1  1  1
14 dive        1 1 1 0 0 1 1 0 0 0  0  0  1  0  0  1  0  1  0  0
15 spire       1 1 1 1 1 1 1 1 0 1  1  1  1  0  1  0  1  1  1  1
16 wave        1 1 1 1 1 1 1 1 0 1  1  1  1  0  1  1  0  1  1  1
17 recharge    0 1 1 1 1 1 1 1 0 1  1  1  1  0  1  1  1  0  1  1
18 bridge      1 1 1 1 0 1 1 1 0 1  1  1  1  0  1  1  1  1  0  1
19 gauntlet    1 1 1 1 1 1 1 1 0 1  1  1  1  0  1  1  1  1  0  0
`;

test('adjacency matrix regenerated character for character', () => {
  const rows = MATRIX.split('\n').filter((l) => l.trim());
  assert.equal(rows.length, 20);
  for (let a = 0; a < 20; a++) {
    const label = rows[a].slice(0, 15);
    const cells = CHUNK_IDS.map((b, j) => String(adjacency(CHUNK_IDS[a], b)).padStart(j >= 10 ? 2 : 1, ' ')).join(' ');
    assert.equal(label + cells, rows[a], `row ${a}`);
  }
});

test('socket table of 03 section 3.2', () => {
  const want = {
    straight_sprint: ['flat', 'flat', 0, 999, 98], sweeping_bank_left: ['flat', 'flat', 0, 125, 88], sweeping_bank_right: ['flat', 'flat', 0, 125, 88],
    s_chicane: ['flat', 'flat', 0, 110, 76], hairpin_banked: ['flat', 'flat', 0, 100, 56], corkscrew_360_cw: ['flat', 'flat', 60, 125, 92],
    corkscrew_360_ccw: ['flat', 'flat', 60, 125, 92], mobius_half_flip: ['flat', 'flat', 55, 115, 88], inverted_ceiling_tunnel: ['flat', 'flat', 55, 120, 90],
    halfpipe_canyon: ['flat', 'flat', 0, 115, 84], split_fork_lateral: ['flat', 'flat', 0, 115, 90], split_fork_vertical: ['flat', 'flat', 0, 115, 90],
    zero_g_launch_ramp: ['flat', 'air', 62, 999, 95], wide_landing_deck: ['air', 'flat', 0, 999, 90], vertical_dive_drop: ['flat', 'flat', 0, 110, 122],
    upward_spire_climb: ['flat', 'flat', 70, 999, 64], wave_undulation: ['flat', 'flat', 0, 120, 86], overdrive_recharge_strip: ['flat', 'flat', 0, 999, 98],
    narrow_abyss_bridge: ['flat', 'flat', 0, 100, 84], gauntlet_weave: ['flat', 'flat', 0, 110, 86],
  };
  const nominal = [300, 360, 360, 280, 385, 370, 370, 220, 360, 440, 590, 400, 196, 240, 320, 345, 400, 360, 490, 600];
  CHUNK_IDS.forEach((id, i) => {
    assert.deepEqual(SOCK[id].slice(0, 5), want[id], id);
    assert.equal(NOMINAL_LEN[id], nominal[i], id);
    const e = socketOf(id, 'entry'), x = socketOf(id, 'exit');
    assert.equal(e.slope, want[id][0]); assert.equal(x.slope, want[id][1]);
    assert.equal(e.minEntrySpeed, want[id][2]); assert.equal(e.maxEntrySpeed, want[id][3]);
  });
  assert.equal(socketOf('inverted_ceiling_tunnel', 'entry').rollState, 'inverted');
  assert.equal(socketOf('mobius_half_flip', 'exit').rollState, 'inverted');
  assert.equal(socketOf('straight_sprint', 'exit').rollState, 'upright');
});

test('every builder: zero net pitch, width multiplier back to 1 (1.5 after the ramp)', () => {
  for (const id of CHUNK_IDS) for (const dir of [1, -1]) for (let tier = 0; tier < 4; tier++) {
    const prims = BUILD[id](mulberry32(1), { dir, tier, tight: TIER_TIGHT[tier] });
    let pitch = 0, w = 1;
    for (const p of prims) { pitch += p.dPitch || 0; if (p.w !== undefined) w = p.w; assert.ok(p.len > 0); }
    if (id === 'zero_g_launch_ramp') {
      const deck = BUILD.wide_landing_deck(mulberry32(1), { dir, tier, tight: TIER_TIGHT[tier] });
      let p2 = pitch; for (const p of deck) p2 += p.dPitch || 0;
      assert.ok(Math.abs(p2) < 1e-12, `ramp + deck pitch ${p2}`);
      assert.equal(w, 1.5);
    } else if (id === 'wide_landing_deck') {
      assert.equal(w, 1);
    } else {
      assert.ok(Math.abs(pitch) < 1e-12, `${id} pitch ${pitch}`);
      assert.equal(w, 1, id);
    }
  }
});
