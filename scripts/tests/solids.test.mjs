// scripts/tests/solids.test.mjs — cars against solid obstacles (engine/solids.js): the footprints are the models', a turret
// and a crusher stop a car, a crusher that comes down holds it, no car is ever inside one, and no car stays stuck.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXED_DT, FRAME_COUNT, createInputState, createRaceConfig } from '../../src/contracts.js';
import { TUNING } from '../../src/engine/tuning.js';
import { createBody } from '../../src/engine/contact.js';
import { footprint } from '../../src/engine/solids.js';
import { createRace } from '../../src/engine/race.js';
import { blockedIntervals } from '../../src/engine/obstacles.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { OBSTACLE_PIECES, PIECE_BOX, MSTRIDE, MAX_MODEL_PARTS, MODEL_POSE, obstacleModelParts } from '../../src/render/obstacleModels.js';
import { FLAG } from '../../src/render/obstaclePose.js';
import { recipeV1 } from '../lib/synthTracks.mjs';
import { readModels } from '../model-info.mjs';
import { rigRace, crash, closingRuns, lostSeconds } from '../lib/impactChecks.mjs';

const S = TUNING.solid, I = TUNING.impact, DT = FIXED_DT, HALF = TUNING.bump.LEN / 2;
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const of = (r, type) => r.events.filter((e) => e.type === type);
const did = (r) => r.events.map((e) => (e.detail ? `${e.type}:${e.detail}` : e.type)).filter((t) => /^(hit|impact|shield|wreck|respawn|obstacle)/.test(t));
const full = () => { const i = createInputState(); i.throttle = 1; return i; };

test('a footprint is where the model stands', async () => {
  const W = 30, out = new Float32Array(MAX_MODEL_PARTS * MSTRIDE), iv = [0, 0, 0, 0], b = createBody();
  for (const [kind, widthRatio] of [['pylon', 0.14], ['pylon', 0.1], ['barrier_low', 0.28], ['crusher', 0.3]]) {
    const def = { id: 0, kind, lane: 0, widthRatio, frequency: 0, phaseOffset: 0 };
    assert.equal(blockedIntervals(def, W, 0, iv), 1);
    footprint(kind, 100, iv[0], iv[1], b);
    let z0 = Infinity, z1 = -Infinity, top = 0;
    for (let p = 0, n = obstacleModelParts(def, W, 0, 'asphalt', out); p < n; p++) {
      const o = p * MSTRIDE, id = OBSTACLE_PIECES[out[o]], box = PIECE_BOX[id];
      if (id.startsWith('truss') || id === 'crusher_ram' || out[o + 9] & FLAG.TRANSIT) continue;      // the gantry stands beside and above the road
      top = Math.max(top, out[o + 2] + box[3] * out[o + 5]);
      if (id === 'turret_head') continue;                                                             // turns above the island
      z0 = Math.min(z0, box[4] * out[o + 6]); z1 = Math.max(z1, box[5] * out[o + 6]);
    }
    assert.ok(near(b.s - b.hl, 100 + z0, 0.03) && near(b.s + b.hl, 100 + z1, 0.03), `${kind}: ${b.s - b.hl - 100} to ${b.s + b.hl - 100}, drawn ${z0} to ${z1}`);
    assert.ok(near(b.x - b.hw, iv[0]) && near(b.x + b.hw, iv[1]));
    const high = S.FOOT[kind].height * (S.FOOT[kind].len ? iv[1] - iv[0] : 1);
    assert.ok(high <= top + 0.1 && high > top - 0.6, `${kind}: ${high} m high, drawn ${top}`);
  }
  // the island's corners are cut: its model fills the footprint to the corners and no further
  const g = (await readModels()).find((m) => m.id === 'turret_island').shape.body.attributes.position, box = PIECE_BOX.turret_island;
  footprint('pylon', 0, box[0], box[1], b);
  const over = (z, x) => Math.max(Math.abs(z) - b.hl, Math.abs(x) - b.hw, (Math.abs(z) - (b.hl - b.cutL)) / b.cutL + (Math.abs(x) - b.hw) / b.cutW);
  let most = -Infinity;
  for (let k = 0; k < g.count; k++) most = Math.max(most, over(g.getZ(k), g.getX(k)));
  assert.ok(near(most, 0, 0.02), `${most}`);
  assert.ok(MODEL_POSE.barricadeHeight * PIECE_BOX.barricade_slats[3] >= S.FOOT.barrier_low.height - 0.05);
});

test('a turret head on: the nose stops at its face, the wreck is seen, the drone sets the car down past it', () => {
  const free = crash({ square: null, secs: 5 }), r = crash({ square: 1, secs: 5 }), hitAt = of(r, 'impact')[0].time;
  assert.deepEqual(did(r), ['hit:pylon', 'impact:pylon', 'wreck:crash', 'respawn']);
  assert.ok(near(r.vBefore, 90, 1) && r.vAfter === 0 && r.deep === 0);
  assert.ok(near(r.reach, -S.FOOT.pylon.len * 4.2, 0.01), `its nose came to ${r.reach} m`);
  assert.ok(near(of(r, 'wreck')[0].time - hitAt, S.CRASH_HOLD, 0.02));
  assert.ok(near(r.damage, I.BY_KIND.pylon.damage / TUNING.hit.DURABILITY) && r.car.damage === 0, 'the drone brings a whole car');
  const lost = lostSeconds(r, free);
  assert.ok(lost > 1.2 && lost < 2.3, `lost ${lost}`);
  // it stood back from the face meanwhile, and the drone put it past the row, facing on
  const { race, aux, row, car } = rigRace({ speed: 90 });
  let back = -Infinity, landed = null;
  for (let k = 0; k < 5 / DT; k++) { race.step(full()); race.drainEvents((e) => { if (e.type === 'respawn') landed = aux.s; }); if (car.speed === 0 && car.respawnTimer === 0 && landed === null) back = aux.s; }
  assert.ok(back < row.s - S.FOOT.pylon.len * 4.2 - HALF - 0.5, `thrown back to ${row.s - back} m before the row`);
  assert.ok(near(landed, row.s + S.RESPAWN_AFTER, 0.2), `${landed - row.s} m past it`);
});

test('slower than a crash it bounces off, moves to the open side and drives on by itself', () => {
  const free = crash({ square: null, secs: 6 });
  for (const speed of [40, 30, 15]) for (const fromLeft of [true, false]) {
    const r = crash({ square: 0.7, speed, secs: 6, fromLeft });
    assert.deepEqual(did(r), ['hit:pylon', 'impact:pylon'], `${speed} m/s`);
    assert.ok(r.deep < 1e-6 && r.vEnd > 60 && Math.sign(r.xEnd) === (fromLeft ? -1 : 1), `${speed} m/s: ${r.vEnd} m/s at ${r.xEnd} m`);
    assert.ok(lostSeconds(r, free) < 5);
  }
});

test('less than half the front on it: the car slides off the corner, more slowly the more of it hit', () => {
  const speeds = [0.02, 0.1, 0.2, 0.35, 0.49].map((square) => { const r = crash({ square }); assert.deepEqual(did(r), ['hit:pylon', 'impact:pylon'], `${square}`); assert.ok(r.deep < 1e-6); return r.vAfter; });
  for (let k = 1; k < speeds.length; k++) assert.ok(speeds[k] < speeds[k - 1], speeds.join());
  assert.ok(speeds[0] > 75 && speeds.at(-1) < 40, speeds.join());
});

test('the flank of a turret is a rail that ends: a car steering into it slides along and leaves', () => {
  const { race, car, aux, row, hi } = rigRace({ speed: 60, lead: 9, x: 0 });
  car.x = hi + TUNING.bump.WID / 2 + 0.6; aux.psiV = 0; race.place(0);
  const input = full(); input.steer = -1;
  const ev = []; let deep = 0, slowest = Infinity;
  for (let k = 0; k < 0.6 / DT; k++) { race.step(input); race.drainEvents((e) => ev.push(e)); deep = Math.max(deep, race.solids.overlap(0)); slowest = Math.min(slowest, car.speed); }
  assert.ok(!ev.some((e) => e.type === 'hit' || e.type === 'wreck'), ev.map((e) => e.type).join());
  assert.ok(deep < 0.02 && slowest > 45 && aux.s > row.s + 5, `${deep} ${slowest}`);
});

test('two turrets with a gap too narrow: the car is never wedged, the drone clears it', () => {
  const defs = [-1, 0].map((lane) => ({ kind: 'pylon', lane, widthRatio: 0.29 }));      // 8.7 m each on lanes 10 m apart: 1.3 m between
  const { race, car, aux, row } = rigRace({ defs, speed: 30, x: -5, lead: 20 });
  let deep = 0;
  for (let k = 0; k < 9 / DT; k++) { race.step(full()); deep = Math.max(deep, race.solids.overlap(0)); }
  assert.ok(aux.s > row.s + 10 && car.speed > 20 && deep < 0.02, `${aux.s - row.s} ${car.speed} ${deep}`);
});

test('a gap just wide enough: a car that fishtails or spins in it is held straight, never pushed into either side', () => {
  for (const kinds of [['pylon', 'crusher'], ['pylon', 'pylon']]) for (const gap of [2.1, 2.6, 3.2]) for (const speed of [45, 90]) for (const [x, vis, vel, spin] of [[5, 0.3, 0, 0], [5.3, 0, -4, 0], [4.7, 0, 0, 1], [5.6, 0, 0, -1]]) {
    const defs = kinds.map((kind, lane) => ({ kind, lane, widthRatio: (10 - gap) / 30 }));            // lanes 10 m apart
    const { race, car, aux, row } = rigRace({ defs, speed, x }), what = `${kinds} ${gap} m at ${speed} m/s, x ${x}`;
    aux.spinVis = vis; aux.spinVel = vel; if (spin) { car.spinTimer = 1.1; aux.spinDir = spin; }
    let deep = 0;
    for (let k = 0; k < 8 / DT; k++) { race.step(full()); deep = Math.max(deep, race.solids.overlap(0)); }
    assert.ok(deep < 0.02, `${what}: ${deep} m inside`);
    assert.ok(aux.s > row.s + 10 && car.speed > 20 && car.spinTimer === 0 && Math.abs(car.yawSlip) < 0.1, `${what}: ${aux.s - row.s} m past it, ${car.speed} m/s, turned ${car.yawSlip}`);
  }
});

test('a crusher that comes down: a car under it is held and then cleared, one nearly out slips out, nobody is lost', () => {
  const r = closingRuns({ speeds: [15, 60] });
  assert.ok(r.pinned >= 10 && r.knocked >= 10 && r.clear >= 10, JSON.stringify(r));
  assert.ok(r.lost === 0 && r.deep < 0.01 && r.jump < S.NIP + 90 * DT + 0.05, JSON.stringify(r));
});

test('shield and protection keep a car whole, not a ghost: it still stops at a solid', () => {
  for (const setup of [(c) => { c.aegisTimer = 3; }, (c) => { c.invulnTimer = 0.5; }]) {
    const r = crash({ square: 1, setup });
    assert.ok(!did(r).some((t) => /hit|impact|wreck/.test(t)) && r.vMin < 5 && r.deep === 0 && r.car.damage === 0, did(r).join());
  }
});

test('with breakables off a barricade is as solid as a turret', () => {
  const r = crash({ kind: 'barrier_low', square: 1, breakables: false, secs: 3 });
  assert.deepEqual(did(r), ['hit:barrier_low', 'impact:barrier_low', 'wreck:crash', 'respawn']);
  assert.ok(near(r.reach, -S.FOOT.barrier_low.front, 0.01) && r.race.panelsDown[0] === 0);
});

test('an airborne car clears what it is above', () => {
  const over = (y) => { const { race, car, aux } = rigRace({ speed: 60, lead: 9 }); car.isAirborne = true; car.y = y; car.vy = 4; aux.hop = false; const ev = []; for (let k = 0; k < 0.2 / DT; k++) { race.step(full()); race.drainEvents((e) => ev.push(e.type)); } return ev; };
  assert.ok(!over(6).includes('hit') && over(0.5).includes('hit'));
});

test('the contact record: where the car was hit, which way it faces, how hard', () => {
  const r = crash({ square: 1 }), c = r.race.contact[0], imp = of(r, 'impact')[0];
  assert.ok(near(c.time, imp.time) && c.ns === -1 && c.strength > 85 && c.strength < 95);
  const clip = crash({ square: 0.1 }).race.contact[0];
  assert.ok(clip.strength > 5 && clip.strength < 30 && clip.x > -2.2 && clip.x < -1, JSON.stringify(clip));
});

test('all-AI races: every car finishes, none is ever inside a solid, no reset puts a car on another', () => {
  for (const [id, seed] of [['solar_ruins-hyper-02', 3], ['cyber_grid-pro-03', 4]]) {
    const track = buildTrack(recipeV1(id)), race = createRace(track, createRaceConfig({ laps: 2, aiCount: 7, raceSeed: seed, ghostEnabled: false }), { playerAutopilot: true });
    let deep = 0, crashes = 0, close = Infinity;
    while (!race.results && race.time < 400) {
      race.step(null);
      race.drainEvents((e) => {
        if (e.type === 'wreck' && e.detail === 'crash') crashes++;
        if (e.type !== 'respawn') return;
        const a = race.aux[e.racerId];
        for (const c of race.racers) if (c.id !== e.racerId && c.respawnTimer <= 0) {
          let d = Math.abs(race.aux[c.id].s - a.s) % track.length; d = Math.min(d, track.length - d);
          if (Math.abs(c.x - race.racers[e.racerId].x) < 2) close = Math.min(close, d);
        }
      });
      for (const c of race.racers) deep = Math.max(deep, race.solids.overlap(c.id));
    }
    assert.ok(race.results && race.racers.every((c) => c.finished), `${id} did not finish`);
    assert.ok(deep < 0.05, `${id}: ${deep} m inside a solid`);
    assert.ok(close > S.RESPAWN_ROOM - 1.5, `${id}: reset ${close} m from another car`);
    assert.ok(track.frames.length === FRAME_COUNT && crashes >= 0);
  }
});
