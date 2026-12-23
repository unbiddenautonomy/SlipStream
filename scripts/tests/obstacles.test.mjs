import test from 'node:test';
import assert from 'node:assert/strict';
import {
  O, MIN_SPACING, blockedIntervals, largestFreeInterval, buildPattern, markZone, planObstacles, validateFairness, obstacleHash,
  prepRows, activeObstacles, nextRowAfter, rowAfter,
} from '../../src/engine/obstacles.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { recipeV1 as getRecipe } from '../lib/synthTracks.mjs';
import { createObstacleDef } from '../../src/contracts.js';
import { mulberry32 } from '../../src/engine/prng.js';

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);
const cache = new Map();
const track = (id) => { if (!cache.has(id)) cache.set(id, buildTrack(getRecipe(id))); return cache.get(id); };
const TOUR = ['cyber_grid-pro-04', 'arctic_overdrive-hyper-01', 'cyber_grid-pro-03'];

test('blockedIntervals for each kind at W = 30', () => {
  const out = [0, 0, 0, 0];
  const pylon = createObstacleDef({ kind: 'pylon', lane: 1, widthRatio: 0.14 });
  assert.equal(blockedIntervals(pylon, 30, 0, out), 1); near(out[0], 7.9, 1e-12); near(out[1], 12.1, 1e-12);
  const laser = createObstacleDef({ kind: 'laser_sweep', lane: 0, widthRatio: 0.2, frequency: 0.35, phaseOffset: 0 });
  blockedIntervals(laser, 30, 0, out); near((out[0] + out[1]) / 2, 0, 1e-12, 'laser at 0');
  blockedIntervals(laser, 30, 1 / 1.4, out); near((out[0] + out[1]) / 2, 11.4, 1e-9, 'laser at 1/1.4 s');
  const crusher = createObstacleDef({ kind: 'crusher', lane: 0, widthRatio: 0.3, frequency: 0.5, phaseOffset: 0 });
  assert.equal(blockedIntervals(crusher, 30, 0.8, out), 1);
  assert.equal(blockedIntervals(crusher, 30, 1.0, out), 0);
  const ring = createObstacleDef({ kind: 'pulse_ring', lane: 1, widthRatio: 0.6, frequency: 0.4, phaseOffset: 0 });
  assert.equal(blockedIntervals(ring, 30, 0, out), 2);
  assert.deepEqual(out.map((v) => Math.round(v * 1e9) / 1e9), [-15, 3, 15, 15]);
  const ring6 = createObstacleDef({ kind: 'pulse_ring', lane: 1, widthRatio: 0.6, frequency: 0.4, phaseOffset: 0.6 });
  assert.equal(blockedIntervals(ring6, 30, 0, out), 0);
});

test('pattern corridors, minimised over 64 phases, meet their guarantees and 0.38 W', () => {
  const want = { P1: 0.43, P2: 0.53, P2b: 0.43, B1: 0.69, B1c: 0.39, B2: 0.46, L1: 0.40, C1: 0.68, C2: 0.43, R1: 0.40 };
  const W = 27;
  for (const [key, g] of Object.entries(want)) {
    let worst = Infinity;
    for (let seed = 1; seed <= 24; seed++) {
      const defs = buildPattern(key, mulberry32(seed));
      let fmin = Infinity; for (const d of defs) if (d.frequency > 0) fmin = Math.min(fmin, d.frequency);
      const period = Number.isFinite(fmin) ? 1 / fmin : 1;
      for (let k = 0; k < 64; k++) worst = Math.min(worst, largestFreeInterval(defs, W, (period * k) / 64) / W);
    }
    assert.ok(worst >= g - 0.005, `${key}: ${worst}`);
    assert.ok(worst >= O.CORRIDOR - 1e-9, `${key}: ${worst} below 0.38`);
  }
  // gauntlet row: barrier on one side + centre pylon
  const gauntlet = [createObstacleDef({ kind: 'barrier_low', lane: 1, widthRatio: O.BARRIER_SIDE_WR }), createObstacleDef({ kind: 'pylon', lane: 0, widthRatio: O.PYLON_WR })];
  assert.ok(largestFreeInterval(gauntlet, W, 0) / W >= 0.43 - 0.005);
});

test('zone marking with TIE_EPS', () => {
  for (const end of [40, 40 + 1e-9, 40 - 1e-9]) {
    const clear = new Uint8Array(20);
    markZone(clear, 8, 0, end);
    assert.deepEqual([...clear.slice(0, 7)], [1, 1, 1, 1, 1, 0, 0], `end ${end}`);
  }
});

test('validateFairness catches spacing and corridor violations', () => {
  const tr = track('cyber_grid-novice-01');
  const ds = tr.length / 800;
  const i0 = Math.round(tr.obstacles[0].t * 800);
  const i1 = i0 + Math.round(100 / ds);
  const spaced = { ...tr, obstacles: [createObstacleDef({ id: 0, t: i0 / 800, lane: 0 }), createObstacleDef({ id: 1, t: i1 / 800, lane: 0 })] };
  assert.ok(validateFairness(spaced).some((v) => v.startsWith('V1')));
  const narrow = { ...tr, obstacles: [createObstacleDef({ id: 0, t: i0 / 800, lane: 0, kind: 'barrier_low', widthRatio: 0.7 })] };
  assert.ok(validateFairness(narrow).some((v) => v.startsWith('V2')));
  assert.deepEqual(validateFairness(tr), []);
});

test('planObstacles on cyber_grid-novice-01', () => {
  const tr = track('cyber_grid-novice-01');
  const defs = planObstacles(tr);
  assert.equal(defs.length, 6);
  assert.equal(new Set(defs.map((d) => d.t)).size, 5);
  assert.equal(obstacleHash(defs), 549439184);
  assert.equal(obstacleHash(tr.obstacles), 549439184);
});

test('prepRows, nextRowAfter and rowAfter on cyber_grid-novice-01', () => {
  const tr = track('cyber_grid-novice-01');
  const rows = prepRows(tr);
  near(tr.length, 4339.300, 0.001);
  assert.deepEqual(rows.map((r) => Math.round(r.s * 1000) / 1000), [482.747, 1545.876, 2039.471, 2961.572, 3406.350]);
  for (const r of rows) assert.equal(r.W, tr.frames[r.i].width);
  assert.equal(prepRows(tr, 135).length, 5);
  const tk = { rows, L: tr.length };
  const a = nextRowAfter(tk, 0); assert.equal(a.k, 0); near(a.s, 482.747, 0.001);
  const b = nextRowAfter(tk, -50); assert.equal(b.k, 0); near(b.s, 482.747, 0.001);
  const c = nextRowAfter(tk, tr.length - 1); assert.equal(c.k, 0); near(c.s, 4822.047, 0.001);
  const d = rowAfter(tk, 4, rows[4].s); assert.equal(d.k, 0); near(d.s, 4822.047, 0.001);
  assert.deepEqual(nextRowAfter({ rows: [], L: 100 }, 10), { k: -1, s: Infinity });
});

test('arctic_overdrive-hyper-01: 16 rows race, thinning keeps the five properties', () => {
  const tr = track('arctic_overdrive-hyper-01');
  const all = prepRows(tr);
  assert.equal(all.length, 16);     // 18 planned, 2 dropped by the race rules (rowRule)
  const L = tr.length, cyc = (x, y) => { const dd = Math.abs(x - y) % L; return Math.min(dd, L - dd); };
  for (const F of [168.75, 270]) {
    const rows = prepRows(tr, F);
    assert.ok(rows.length < all.length);
    const byI = new Map(all.map((r) => [r.i, r]));
    for (const r of rows) assert.ok(byI.get(r.i) && byI.get(r.i).defs.every((x, k) => x === r.defs[k]), 'subset');
    for (let x = 0; x < rows.length; x++) for (let y = x + 1; y < rows.length; y++) assert.ok(cyc(rows[x].s, rows[y].s) >= F - O.TIE_EPS, 'spacing');
    const again = prepRows({ ...tr, obstacles: rows.flatMap((r) => r.defs) }, F);
    assert.deepEqual(again.map((r) => r.i), rows.map((r) => r.i), 'idempotent');
    const act = activeObstacles(tr, F);
    assert.deepEqual(act, rows.flatMap((r) => r.defs).sort((p, q) => p.id - q.id));
  }
  assert.equal(MIN_SPACING, 135);
});

test('the rounding trap: tracking advances by index', () => {
  for (const id of TOUR) {
    const tr = track(id), rows = prepRows(tr), tk = { rows, L: tr.length }, R = rows.length;
    for (let k = 0; k < R; k++) {
      const nx = rowAfter(tk, k, rows[k].s);
      assert.equal(nx.k, (k + 1) % R);
      assert.ok(nx.s > rows[k].s);
    }
  }
});
