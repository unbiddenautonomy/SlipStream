// scripts/tests/trackLayout.test.mjs — the folded circuits of grammar version 3 (engine/trackLayout.js): shape, crossings,
// loops and spirals, room between two stretches, repeatability, and the older circuits that keep their layout and their key.
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { GRAMMAR_VERSION, THEME_IDS, createInputState, createRaceConfig, layoutVersion } from '../../src/contracts.js';
import { createRace } from '../../src/engine/race.js';
import { buildTrack, exactHash } from '../../src/engine/trackGrammar.js';
import { buildCatalog, makeRandomRecipe, trackKey } from '../../src/tracks/catalog.js';
import { recipeV1 } from '../lib/synthTracks.mjs';
import { decodeShare, encodeShare } from '../../src/meta/shareCodec.js';

const catalog = buildCatalog(), tracks = catalog.map((r) => buildTrack(r));

/** Corners of a lap: stretches bent tighter than a 500 m radius to one side, through 25 degrees or more. */
function cornersOf(track) {
  const f = track.frames, N = f.length, ds = track.length / N, out = [];
  let sum = 0;
  const close = () => { if (Math.abs(sum) >= 25 * Math.PI / 180) out.push(sum); sum = 0; };
  for (let i = 0; i < N; i++) {
    const k = f[i].curveLat;
    if (Math.abs(k) < 1 / 500 || sum * k < 0) close();
    if (Math.abs(k) >= 1 / 500) sum += k * ds;
  }
  close();
  return out;
}

/** Where two stretches cross in plan, from the frames alone: [{ i, j, dy }]. */
function crossingsInPlan(track) {
  const f = track.frames, N = f.length, out = [];
  const side = (a, b, p) => (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
  for (let i = 0; i < N; i++) for (let j = i + 2; j < N; j++) {
    if (i === 0 && j === N - 1) continue;
    const a = f[i].position, b = f[(i + 1) % N].position, c = f[j].position, d = f[(j + 1) % N].position;
    if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x) || Math.max(a.z, b.z) < Math.min(c.z, d.z) || Math.max(c.z, d.z) < Math.min(a.z, b.z)) continue;
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) out.push({ i, j, dy: Math.abs(a.y - c.y) });
  }
  return out;
}

test('every circuit winds: corners by tier, both hands, and far more turning than one loop', () => {
  // version 1 had 5 to 6 corners a lap on every tier, about one of them to the other side, and 380 to 435 degrees in all
  const least = [[5, 1, 480], [9, 3, 640], [12, 3, 780], [13, 4, 900]], mean = [9, 11, 14, 16], sum = [0, 0, 0, 0];
  tracks.forEach((t, k) => {
    const { tier, id } = catalog[k], c = cornersOf(t), right = c.filter((a) => a > 0).length;
    const turning = c.reduce((s, a) => s + Math.abs(a), 0) * 180 / Math.PI;
    sum[tier] += c.length;
    assert.ok(c.length >= least[tier][0], `${id}: ${c.length} corners`);
    assert.ok(Math.min(right, c.length - right) >= least[tier][1], `${id}: ${right} of ${c.length} corners to the right`);
    assert.ok(turning >= least[tier][2], `${id}: ${turning.toFixed(0)} degrees of corners`);
  });
  sum.forEach((n, tier) => { const avg = n / catalog.filter((r) => r.tier === tier).length; assert.ok(avg >= mean[tier], `tier ${tier}: ${avg.toFixed(1)} corners a lap`); });
});

test('crossings: one road runs well above the other, and the track lists every one of them', () => {
  let n = 0;
  tracks.forEach((t, k) => {
    const id = catalog[k].id, found = crossingsInPlan(t), N = t.frames.length;
    assert.equal(found.length, t.crossings.length, id);
    for (const c of found) assert.ok(c.dy >= 24, `${id}: ${c.dy.toFixed(1)} m apart`);
    for (const c of t.crossings) {
      const at = (s) => t.frames[Math.round(s * N) % N].position, a = at(c.tA), b = at(c.tB);
      assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 20 && (c.over === 1) === (a.y > b.y), `${id} ${JSON.stringify(c)}`);
    }
    n += found.length;
  });
  assert.ok(n >= 60, `${n} crossings on the 120 circuits`);
});

test('two stretches of road keep apart: 40 m from edge to edge, or 24 m of height', () => {
  tracks.forEach((t, k) => {
    const f = t.frames, N = f.length, ds = t.length / N, skip = Math.ceil(260 / ds);
    for (let i = 0; i < N; i += 2) for (let j = i + skip; j < N && N - (j - i) >= skip; j += 2) {
      const a = f[i].position, b = f[j].position;
      if (Math.abs(a.y - b.y) >= 23 || (f[i].chunkIndex === f[j].chunkIndex && f[i].chunkId === 'vertical_loop')) continue;   // a loop: below
      const gap = Math.hypot(a.x - b.x, a.z - b.z) - 0.5 * (f[i].width + f[j].width);
      assert.ok(gap >= 38, `${catalog[k].id}: ${gap.toFixed(1)} m between frames ${i} and ${j}`);
    }
  });
});

test('every circuit has a loop or a spiral, and climbs', () => {
  const has = (t, id) => t.chunks.some((c) => c.chunkId === id); let loops = 0, spirals = 0; const height = [0, 0, 0, 0];
  tracks.forEach((t, k) => {
    const loop = has(t, 'vertical_loop'), spiral = has(t, 'spiral_ramp'), y = t.frames.map((f) => f.position.y);
    assert.ok(loop || spiral, catalog[k].id);
    loops += loop; spirals += spiral; height[catalog[k].tier] += Math.max(...y) - Math.min(...y);
  });
  assert.ok(loops >= 75 && spirals >= 60, `${loops} loops, ${spirals} spirals`);
  height.forEach((h, tier) => { const avg = h / catalog.filter((r) => r.tier === tier).length; assert.ok(avg >= 110, `tier ${tier}: ${avg.toFixed(0)} m from the lowest to the highest point`); });
});

test('a loop: over the top and out beside itself, level from side to side all the way, never tighter than a 40 m radius', () => {
  tracks.forEach((t, k) => {
    for (const c of t.chunks) if (c.chunkId === 'vertical_loop') {
      const id = catalog[k].id, f = t.frames.filter((q) => q.chunkIndex === c.index), ds = t.length / t.frames.length, y = f.map((q) => q.position.y);
      assert.ok(Math.min(...f.map((q) => q.normal.y)) < -0.95, `${id}: upside down at the top`);
      assert.ok(f[0].normal.y > 0.97 && f[f.length - 1].normal.y > 0.97, `${id}: upright at both ends`);
      assert.ok(f.every((q) => Math.abs(q.binormal.y) < 0.16), `${id}: a side of the road hangs`);
      assert.ok(Math.max(...y) - y[0] > 90 && Math.max(...y) - y[0] < 135, `${id}: ${(Math.max(...y) - y[0]).toFixed(0)} m high`);
      assert.ok(Math.max(...f.map((q) => q.curveVert)) < 1 / 40 && Math.min(...f.map((q) => q.curveVert)) > -0.004, id);
      for (let i = 0; i < f.length; i++) for (let j = i + Math.ceil(120 / ds); j < f.length; j++) assert.ok(f[i].position.distanceTo(f[j].position) >= 1.2 * f[i].width + 1.9, `${id}: the loop touches itself`);
    }
  });
});

test('a spiral: once round, and its two decks well apart', () => {
  let up = 0, down = 0, left = 0, right = 0;
  tracks.forEach((t, k) => {
    for (const c of t.chunks) if (c.chunkId === 'spiral_ramp') {
      const f = t.frames.filter((q) => q.chunkIndex === c.index), ds = t.length / t.frames.length, dy = f[f.length - 1].position.y - f[0].position.y;
      const turned = f.reduce((s, q) => s + q.curveLat, 0) * ds * 180 / Math.PI;
      assert.ok(Math.abs(turned) > 320 && Math.abs(turned) < 380, `${catalog[k].id}: ${turned.toFixed(0)} degrees`);
      assert.ok(Math.abs(dy) > 30 && Math.abs(dy) < 65, `${catalog[k].id}: ${dy.toFixed(0)} m`);
      if (dy > 0) up++; else down++; if (turned > 0) right++; else left++;
    }
  });
  assert.ok(Math.min(up, down, left, right) >= 15, `${up} up, ${down} down, ${left} left, ${right} right`);
});

test('a car on a loop: slow, stopped or without throttle, it stays on the road', () => {
  const t = tracks.find((q) => q.chunks.some((c) => c.chunkId === 'vertical_loop')), c = t.chunks.find((q) => q.chunkId === 'vertical_loop'), L = t.length;
  for (const [at, speed, throttle] of [[0.4, 0, 1], [0.5, 0, 1], [0.4, 0, 0], [0.52, 0, 0], [0.3, 40, 0], [0.22, 95, 1]]) {
    const race = createRace(t, createRaceConfig({ laps: 2, aiCount: 0, ghostEnabled: false }), {}), input = createInputState(), car = race.racers[0], aux = race.aux[0];
    while (race.time < 0.1) race.step(input);
    const s0 = (c.tStart + (c.tEnd - c.tStart) * at) * L; aux.s = s0; car.t = s0 / L; car.speed = speed; input.throttle = throttle;
    for (let i = 0; i < 120 * 4; i++) { race.step(input); assert.ok(!car.isAirborne && car.speed >= 0 && car.respawnTimer === 0, `${at} ${speed}`); }
    assert.ok(aux.s >= s0 - 0.01, `${at} ${speed}: it rolled back ${(s0 - aux.s).toFixed(1)} m`);
    if (throttle) assert.ok(aux.s - s0 > 80, `${at} ${speed}: ${(aux.s - s0).toFixed(0)} m`);
  }
});

test('a recipe builds the same circuit every time, and any seed builds', () => {
  for (const k of [0, 37, 74, 111]) assert.equal(exactHash(buildTrack({ ...catalog[k] })), exactHash(tracks[k]), catalog[k].id);
  for (const themeId of THEME_IDS) for (let tier = 0; tier < 4; tier++) for (const seed of [1, 0xBEEF, 0xFFFFFFFF]) {
    const t = buildTrack(makeRandomRecipe(themeId, tier, seed));
    assert.ok(!t.error && t.grammarVersion === GRAMMAR_VERSION, `${themeId} ${tier} ${seed}`);
  }
});

test('older circuits keep their layout: version 1 recipes, hand-built sequences and codes made before', () => {
  assert.equal(GRAMMAR_VERSION, 4);
  const now = catalog[0], old = recipeV1(now.id);
  assert.deepEqual([layoutVersion(now), layoutVersion(old), layoutVersion({ ...now, chunkSequence: ['straight_sprint'] }), layoutVersion({ ...now, v: 2 }), layoutVersion({ ...now, v: 4 })], [3, 1, 1, 2, 4]);
  assert.notEqual(trackKey(now), trackKey(old));                                         // so an old best lap is never compared with a new one
  assert.deepEqual(buildTrack(old).crossings, []);
  const at = (i) => catalog[i] || null, fresh = decodeShare(encodeShare({ recipe: now, catalogIndex: 0 }), at), aged = decodeShare(encodeShare({ recipe: old, catalogIndex: 0 }), at);
  assert.ok(fresh.ok && fresh.recipe.id === now.id && layoutVersion(fresh.recipe) === 3);
  assert.ok(aged.ok && aged.recipe.id === `${now.id}-v1` && trackKey(aged.recipe) === trackKey(old));
  assert.equal(exactHash(buildTrack(aged.recipe)), exactHash(buildTrack(old)));
  // version 2, against its fixture (validate's golden check does all 120)
  const second = { ...now, v: 2 }, coded = decodeShare(encodeShare({ recipe: second, catalogIndex: 0 }), at);
  assert.ok(coded.ok && coded.recipe.id === `${now.id}-v2` && trackKey(coded.recipe) === trackKey(second) && trackKey(second).startsWith('g2-'));
  const fixture = JSON.parse(fs.readFileSync(new URL('../golden/catalog.v2.json', import.meta.url), 'utf8')).tracks;
  for (const k of [0, 45, 90, 119]) assert.equal(exactHash(buildTrack({ ...catalog[k], v: 2 })), fixture.find((q) => q.id === catalog[k].id).exactHash, catalog[k].id);
});
