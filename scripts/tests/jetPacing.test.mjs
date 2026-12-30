// The pacing of a jet race (src/engine/jetPacing.js): the lap as legs from gate to gate, each a dodge, a line of rings or
// a rest; hazards that stand on the route and can be flown round; the road's rows that give way; the harder tiers harder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXED_DT, createInputState, createJetSpec, createRaceConfig } from '../../src/contracts.js';
import { prepTrack } from '../../src/engine/carPhysics.js';
import { prepJet } from '../../src/engine/jetPhysics.js';
import { JE } from '../../src/engine/jetElements.js';
import { GATE } from '../../src/engine/jetGates.js';
import { PACE, legsOf, planJetElements, routeAt, validateJetElements, wayRound } from '../../src/engine/jetPacing.js';
import { roadVariant } from '../../src/engine/roadOptions.js';
import { createRace } from '../../src/engine/race.js';
import { buildJetCatalog, buildJetCourse } from '../../src/tracks/jetCourses.js';

const F = 148.5;
const plan = (track, floor = F) => { const tk = prepTrack(track, floor), jt = prepJet(tk); return { track, tk, jt, el: planJetElements(track, tk.rows, jt, floor), L: track.length }; };
const courses = buildJetCatalog().map((r) => plan(buildJetCourse(r)));
const legOf = (legs, s, L) => legs.find((l) => { const at = s < l.s0 ? s + L : s; return at >= l.s0 && at < l.s1; });

test('pacing: the lap is legs from gate to gate, and no leg has both a hazard and rings', () => {
  for (const { track, el, L } of courses) {
    const legs = legsOf(el.gates, L);
    assert.ok(Math.abs(legs.reduce((a, l) => a + l.s1 - l.s0, 0) - L) < 1e-6, track.recipe.id);
    assert.ok(legs.every((l) => l.s1 - l.s0 <= PACE.LEG_MAX));
    const ringLegs = new Set(el.rings.map((r) => legOf(legs, r.t * L, L)));
    for (const h of el.hazards) assert.ok(!ringLegs.has(legOf(legs, h.t * L, L)), `${track.recipe.id}: hazard ${h.id} stands in a line of rings`);
  }
});

test('pacing: a line of rings leads into the next gate, each ring within reach of the last', () => {
  for (const { track, el, L } of courses) {
    const N = track.frames.length, legs = legsOf(el.gates, L);
    assert.deepEqual(el.lines, el.lines.map((_, k) => el.rings.filter((r) => r.line === k).length));
    el.lines.forEach((n, k) => {
      assert.ok(n >= 2);
      const rings = el.rings.filter((r) => r.line === k), leg = legOf(legs, rings[0].t * L, L), at = (r) => { const s = Math.round(r.t * N) * (L / N); return s < leg.s0 ? s + L : s; };
      rings.sort((a, b) => at(a) - at(b));
      assert.ok(leg.s1 - at(rings[n - 1]) < 5 * PACE.RING_STEP, 'the last one stands near the end of the leg');
      for (let m = 1; m < n; m++) {
        const t = (at(rings[m]) - at(rings[m - 1])) / PACE.V;
        assert.ok(Math.abs(rings[m].x - rings[m - 1].x) <= GATE.REACH_X * t + JE.RING_PASS && Math.abs(rings[m].y - rings[m - 1].y) <= GATE.REACH_Y * t + JE.RING_PASS, `${track.recipe.id} line ${k} ring ${m}`);
      }
    });
  }
});

/** The hazards of a plan that stand on the route, and whether there is a way round each that still makes the next gate. */
function onRoute({ track, jt, el, L }) {
  const legs = legsOf(el.gates, L), N = track.frames.length, P = { x: 0, y: 0 }; let on = 0, stuck = 0, last = null;
  for (const h of el.hazards) {
    const leg = legOf(legs, h.t * L, L), i = Math.round(h.t * N), s = i * L / N < leg.s0 ? i * L / N + L : i * L / N;
    if (last && last.leg === leg) { last = null; continue; }             // the second of a pair is judged from the way round the first
    routeAt(leg, s, P);
    const ta = Math.max(0, (s - leg.s0) / PACE.V - PACE.REACT), tb = Math.max(0, (leg.s1 - s) / PACE.V - PACE.REACT_BACK);
    const way = wayRound(h, jt.xs[i], jt.yh[i], P.x, P.y, leg.x0, leg.y0, ta, leg.x1, leg.y1, tb);
    if (!way) stuck++; else if (!way.free) on++;
    last = { leg };
  }
  return { on, stuck };
}

test('pacing: every hazard can be flown round in time for the next gate, and harder tiers put more of them in the way', () => {
  const rate = [0, 0, 0, 0], len = [0, 0, 0, 0];
  for (const c of courses) {
    const { on, stuck } = onRoute(c), tier = c.track.recipe.tier;
    assert.equal(stuck, 0, c.track.recipe.id);
    rate[tier] += on; len[tier] += c.L / 1000;
  }
  const perKm = rate.map((n, k) => n / len[k]);
  assert.ok(perKm[0] < perKm[1] && perKm[1] < perKm[2], perKm.map((x) => x.toFixed(2)).join(' '));
  assert.ok(perKm[3] > perKm[0], 'the hardest tier has long stretches of jet chunks without hazards, and still more than the first');
});

test('pacing: gates are wider and further apart on the easy tiers', () => {
  assert.ok(GATE.RADIUS_BY_TIER.every((r, k, a) => k === 0 || r < a[k - 1]) && GATE.SPACING.every(([a, b], k, all) => a < b && (k === 0 || a < all[k - 1][0])));
});

test('pacing: the rows of the road that stay are the race\'s own, under the route and clear of the plan', () => {
  for (const { tk, jt, track, el } of courses) {
    assert.ok(el.rows.every((r) => tk.rows.includes(r)));
    assert.deepEqual(validateJetElements(track, jt, el, F), []);
  }
  const track = courses[20].track, race = createRace(track, createRaceConfig({ laps: 1, aiCount: 0, raceSeed: 1, ghostEnabled: false, playerSpec: createJetSpec() }), {});
  assert.equal(race.tk.rows, race.jetElements.rows);
  assert.deepEqual(race.obstacles, race.tk.rows.flatMap((r) => r.defs), 'what is drawn is what can be hit');
});

test('pacing: the obstacles slider counts in the air too', () => {
  const track = courses[14].track, none = plan(roadVariant(track, { roadWidth: 1, obstacles: 0 })), half = plan(roadVariant(track, { roadWidth: 1, obstacles: 0.5 }));
  assert.equal(none.el.hazards.length, 0);
  assert.ok(none.el.rings.length > courses[14].el.rings.length && half.el.hazards.length <= courses[14].el.hazards.length);
});

test('pacing: the whole line in a row is worth more; a ring missed on the way is not made up for', () => {
  const track = courses[0].track;
  const fly = (skip) => {
    const race = createRace(track, createRaceConfig({ laps: 1, aiCount: 0, raceSeed: 1, ghostEnabled: false, playerSpec: createJetSpec() }), {});
    const c = race.racers[0], a = race.aux[0], el = race.jetElements, line = el.rings.filter((r) => r.line === el.rings[0].line), got = [];
    while (race.time < 0) race.step(null);
    race.drainEvents(() => {});
    c.capacitor = 20;
    for (let n = 0; n < 40 / FIXED_DT && a.s < (line[line.length - 1].t * track.length) + 5; n++) {
      const next = line.find((r) => r.t * track.length > a.s);
      if (next) { c.x = next.x + (skip && next === line[1] ? 8 : 0); c.y = next.y; a.psiV = 0; a.jet.gamma = 0; }
      race.step(createInputState());
      race.drainEvents((e) => { if (e.type === 'ring') got.push(e.detail); });
    }
    return { got, n: line.length };
  };
  const all = fly(false), one = fly(true);
  assert.deepEqual(all.got, [...new Array(all.n - 1).fill(''), 'line']);
  assert.deepEqual(one.got, new Array(one.n - 1).fill(''));
});
