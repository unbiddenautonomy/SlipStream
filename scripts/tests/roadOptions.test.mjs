// The player's own race rules (src/engine/roadOptions.js): limits of the three sliders, the copy of a track they race on,
// the settings that store them, and the spacing of hard rows on a denser road (obstacles.js, O3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createJetSpec, validateObstacleDef } from '../../src/contracts.js';
import { buildCatalog } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { MIN_SPACING, O, O3, blockedIntervals, isHardRow, largestFreeInterval, obstacleHash, obstacleX, padHash, prepRows, rowGap, validateFairness } from '../../src/engine/obstacles.js';
import { OPTIONS, OPTION_KEYS, isStandard, optionValue, optionsLine, roadVariant, sameRoad } from '../../src/engine/roadOptions.js';
import { createStorage, loadSettings } from '../../src/engine/storage.js';
import { runRace } from '../lib/raceHarness.mjs';

const SAMPLE = buildCatalog().filter((r, k) => k % 15 === 0), tracks = SAMPLE.map((r) => buildTrack(r));
const rowsOf = (tr) => new Set(tr.obstacles.map((d) => d.t)).size;

test('the three sliders: fixed limits, a grid of steps, and the standard for anything that is not a number', () => {
  assert.deepEqual(OPTION_KEYS, ['roadWidth', 'topSpeed', 'obstacles']);
  assert.deepEqual(OPTION_KEYS.map((k) => [optionValue(k, -9), optionValue(k, 9)]), [[0.8, 1.2], [0.7, 1.3], [0, 1.3]]);
  for (const k of OPTION_KEYS) {
    const { min, max, step } = OPTIONS[k];
    for (const v of [undefined, null, NaN, '1.2', {}]) assert.equal(optionValue(k, v), 1);
    for (let v = min; v < max + 1e-9; v += step) assert.ok(Math.abs(optionValue(k, v) - v) < 1e-9 && optionValue(k, optionValue(k, v)) === optionValue(k, v));
  }
  assert.equal(optionValue('roadWidth', 1.12), 1.1);
  assert.equal(isStandard({}), true);
  assert.equal(isStandard({ roadWidth: 1.01, topSpeed: 1, obstacles: 1 }), true, 'under half a step is the standard');
  for (const k of OPTION_KEYS) assert.equal(isStandard({ [k]: OPTIONS[k].min }), false);
  assert.equal(optionsLine({}, 100), '');
  assert.equal(optionsLine({ roadWidth: 1.1, topSpeed: 1.1, obstacles: 0 }, 100), 'road 110 %, top speed 396 km/h, obstacles 0 %');
});

test('the settings keep the three values, inside their limits', () => {
  const m = new Map(), st = createStorage({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) });
  assert.deepEqual(OPTION_KEYS.map((k) => loadSettings(st)[k]), [1, 1, 1]);
  st.set('slipstream.v1.settings', { v: 1, roadWidth: 5, topSpeed: 'fast', obstacles: 0.5 });
  assert.deepEqual(OPTION_KEYS.map((k) => loadSettings(st)[k]), [1.2, 1, 0.5]);
});

test('roadVariant: a copy with the same line, the standard track untouched, and the standard track back at 1', () => {
  for (const tr of tracks) {
    const before = [obstacleHash(tr.obstacles), padHash(tr.pads), tr.baseWidth, tr.frames.map((f) => f.width).join()];
    assert.equal(roadVariant(tr, {}), tr);
    assert.equal(roadVariant(tr, { topSpeed: 1.3 }), tr, 'the speed needs no other track');
    for (const roadWidth of [0.8, 1.2]) {
      const v = roadVariant(tr, { roadWidth, obstacles: 0.5 });
      assert.ok(v !== tr && v.standardTrack === tr && v.recipe === tr.recipe && v.length === tr.length);
      assert.deepEqual(v.options, { roadWidth, obstacles: 0.5 });
      v.frames.forEach((f, i) => { assert.ok(Math.abs(f.width - tr.frames[i].width * roadWidth) < 1e-9 && f.position === tr.frames[i].position); });
      for (const p of v.pads) assert.ok(Math.abs(p.x) + p.halfWidth <= Math.max(...v.frames.map((f) => f.width)) / 2 + 1e-9);
      assert.ok(Math.abs(v.getFrameAt(0.3).width - tr.getFrameAt(0.3).width * roadWidth) < 1e-6, 'its queries read the copy');
      assert.deepEqual([sameRoad(v, { roadWidth, obstacles: 0.5 }), sameRoad(v, {}), sameRoad(tr, {}), sameRoad(tr, { roadWidth })], [true, false, true, false]);
      assert.equal(roadVariant(v, {}), tr);
      assert.equal(roadVariant(v, { roadWidth }).standardTrack, tr, 'a variant is made from the standard track, never from a variant');
    }
    assert.deepEqual([obstacleHash(tr.obstacles), padHash(tr.pads), tr.baseWidth, tr.frames.map((f) => f.width).join()], before);
  }
});

test('obstacles: none at 0, some of the standard ones below 1, more and still fair above 1', () => {
  let std = 0, more = 0;
  for (const tr of tracks) {
    assert.deepEqual(roadVariant(tr, { obstacles: 0 }).obstacles, []);
    const all = new Set(tr.obstacles.map((d) => `${d.t} ${d.kind} ${d.lane}`));
    for (const obstacles of [0.3, 0.7]) {
      const v = roadVariant(tr, { obstacles });
      assert.equal(rowsOf(v), Math.round(obstacles * rowsOf(tr)));
      assert.ok(v.obstacles.every((d, id) => d.id === id && all.has(`${d.t} ${d.kind} ${d.lane}`)));
    }
    for (const roadWidth of [0.8, 1, 1.2]) assert.deepEqual(validateFairness(roadVariant(tr, { obstacles: 1.3, roadWidth })), [], tr.recipe.id);
    const dense = roadVariant(tr, { obstacles: 1.3 }); std += rowsOf(tr); more += rowsOf(dense);
  }
  assert.ok(more > 1.08 * std && more < 1.35 * std, `${more} rows for ${std}`);
});

test('version 3: a hard row has 2 s of clear road before it at the reference speed, every other row 1.35 s', () => {
  assert.equal(O3.HARD_TIME, 2);
  const defs = (...kinds) => kinds.map((kind, k) => ({ kind, lane: k, frequency: 0 }));
  assert.deepEqual([defs('laser_sweep'), defs('pulse_ring'), defs('crusher', 'pylon'), defs('crusher'), defs('pylon'), defs('barrier_low')].map(isHardRow), [true, true, true, false, false, false]);
  let hard = 0, least = Infinity;
  for (const tr of tracks) {
    const rows = prepRows(tr);
    rows.forEach((r, k) => {
      const prev = rows[(k + rows.length - 1) % rows.length], gap = ((r.s - prev.s) % tr.length + tr.length) % tr.length, need = rowGap(tr, r.defs, MIN_SPACING);
      assert.ok(Math.abs(need - MIN_SPACING * (isHardRow(r.defs) ? O3.HARD_TIME / 1.35 : 1)) < 1e-9);
      if (k > 0) assert.ok(gap >= need - 1e-6, `${tr.recipe.id}: row ${k} has ${gap.toFixed(0)} m of ${need.toFixed(0)}`);
      if (k > 0 && isHardRow(r.defs)) { hard++; least = Math.min(least, gap); }
    });
  }
  assert.ok(hard >= 5 && least >= 199, `${hard} hard rows, the closest ${least.toFixed(0)} m behind another`);
  const old = buildTrack({ ...SAMPLE[0], v: 2 });
  assert.equal(rowGap(old, defs('laser_sweep'), MIN_SPACING), MIN_SPACING, 'an old layout keeps the old rule');
});

test('version 3: a side turret stands 4 m from the rail (3.3 m on the hardest tier), a turret beside it as far again, and the corridor stays free', () => {
  assert.deepEqual(O3.RAIL_GAP, [4, 4, 4, 3.3]);
  const iv = [0, 0, 0, 0], seen = [0, 0];
  for (const tr of tracks) for (const track of [tr, roadVariant(tr, { roadWidth: 0.8 }), roadVariant(tr, { roadWidth: 1.2 })]) for (const row of prepRows(track)) {
    const W = row.W, want = O3.RAIL_GAP[tr.recipe.tier], gap = Math.min(want, O3.RAIL_SHARE * W), span = (d) => { blockedIntervals(d, W, 0, iv); return [iv[0], iv[1]]; };
    if (track === tr) assert.equal(gap, want, 'the standard road has room for all of it');
    const first = row.defs.filter((d) => Math.abs(d.fromRail) === 1), second = row.defs.find((d) => Math.abs(d.fromRail) === 2);
    for (const d of row.defs) if (d.kind === 'pylon' && d.lane !== 0) assert.equal(d.fromRail, d.lane);
    for (const d of first) { const [lo, hi] = span(d); assert.ok(Math.abs((d.lane > 0 ? W / 2 - hi : lo + W / 2) - gap) < 1e-9); seen[0]++; }
    if (second) { const [lo, hi] = span(second), [a, b] = span(first[0]); assert.ok(Math.abs((second.fromRail > 0 ? a - hi : lo - b) - gap) < 1e-9); seen[1]++; }
    if (first.length) assert.ok(largestFreeInterval(row.defs, W, 0) >= O.CORRIDOR * W - 1e-6);
  }
  assert.ok(seen[0] > 100 && seen[1] > 5, seen.join());
  const old = buildTrack({ ...SAMPLE[0], v: 2 });
  assert.ok(old.obstacles.every((d) => d.fromRail === undefined && obstacleX(d, 30) === d.lane * 10), 'an old layout keeps its turrets in the lanes');
});

test('version 4: barricades and a crusher beside the middle turret reach to it, and only circuits that had the slot changed version', () => {
  const iv = [0, 0, 0, 0], seen = { barrier_low: 0, crusher: 0 };
  // the free metres between the middle turret and what stands on its side of the road, null without such a row
  const slot = (row) => {
    const turret = row.defs.find((d) => d.kind === 'pylon' && d.lane === 0), wide = row.defs.find((d) => d.lane !== 0 && (d.kind === 'barrier_low' || d.kind === 'crusher'));
    if (!turret || !wide) return null;
    blockedIntervals(wide, row.W, -wide.phaseOffset / (wide.frequency || 1) + 0.01, iv);
    const near = wide.lane > 0 ? iv[0] : -iv[1], far = wide.lane > 0 ? iv[1] : -iv[0];
    return { kind: wide.kind, gap: near - turret.widthRatio * row.W / 2, rail: row.W / 2 - far, free: largestFreeInterval(row.defs, row.W, -wide.phaseOffset / (wide.frequency || 1) + 0.01) };
  };
  for (const recipe of buildCatalog()) {
    const tr = buildTrack(recipe), slots = prepRows(tr).map(slot).filter(Boolean);
    assert.equal(recipe.v, slots.length ? 4 : 3, recipe.id);
    if (!slots.length) continue;
    const before = prepRows(buildTrack({ ...recipe, v: 3 })).map(slot).filter(Boolean);
    assert.equal(before.length, slots.length);
    slots.forEach((q, k) => {
      const b = before[k]; seen[q.kind]++;
      assert.ok(Math.abs(q.gap) < 1e-9 && b.gap > 2.5 && b.gap < 3.8, `${recipe.id}: ${q.gap} m, before ${b.gap} m`);
      assert.ok(Math.abs(q.rail - b.rail) < 1e-9 && Math.abs(q.free - b.free) < 1e-9, 'the outer edge and the free side stay');
    });
    assert.deepEqual(tr.obstacles.flatMap(validateObstacleDef), []);
  }
  assert.deepEqual(seen, { barrier_low: 36, crusher: 94 });
});

test('a race at the ends of all three sliders runs to its end, for cars and for jets', () => {
  const tr = tracks[3];
  for (const vehicle of ['car', 'jet']) for (const [roadWidth, topSpeed, obstacles] of [[0.8, 1.3, 1.3], [1.2, 0.7, 0]]) {
    const st = runRace(roadVariant(tr, { roadWidth, obstacles }), { mode: 'speed', laps: 1, aiCount: 7, aiSkill: 0.6, raceSeed: 5, speedScale: topSpeed, ...(vehicle === 'jet' ? { playerSpec: createJetSpec() } : {}) });
    assert.deepEqual([st.unfinished, st.violations], [0, []], `${vehicle} ${roadWidth} ${topSpeed} ${obstacles}`);
  }
  assert.throws(() => runRace(tr, { speedScale: 0.6, laps: 1 }), /speedScale/);
});
