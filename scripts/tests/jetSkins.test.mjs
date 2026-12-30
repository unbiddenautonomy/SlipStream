// What a jet flies through, drawn (Stage 4 prompt 8.5 and 10.2): every hazard's drawn box is its blocked box, every
// ring stands where the plan puts it, the instance counts are the plan's, the scenery rule leaves nothing drawn inside
// the corridor, and update allocates nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';
import { Matrix4, Vector3 } from 'three';
import { AERIAL_KINDS, createTrackFrame, createJetSpec, createRaceConfig } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { buildCourse, getJetRecipe } from '../../src/tracks/jetCourses.js';
import { createRace } from '../../src/engine/race.js';
import { jetToWorld } from '../../src/engine/jetPhysics.js';
import { aerialBox } from '../../src/engine/jetElements.js';
import { TUNING } from '../../src/engine/tuning.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { createJetElementSkins } from '../../src/render/jetElementSkins.js';
import { measureCorridorScenery } from '../lib/artMeasure.mjs';

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');
const J = TUNING.jet;
const IDS = ['jet-cyber_grid-pro-01', 'jet-solar_ruins-hyper-01', 'cyber_grid-pro-03', 'arctic_overdrive-hyper-01'];
const cache = new Map();
function setup(id) {
  if (cache.has(id)) return cache.get(id);
  const recipe = getJetRecipe(id) || getRecipe(id), track = getJetRecipe(id) ? buildCourse(recipe) : buildTrack(recipe);
  const race = createRace(track, createRaceConfig({ laps: 3, aiCount: 0, raceSeed: 1, ghostEnabled: false, playerSpec: createJetSpec() }));
  const skins = createJetElementSkins({ track, def: THEME_DEFS[recipe.themeId] });
  skins.setRace(race.jetElements, race.tk.jet);
  const s = { recipe, track, race, skins };
  cache.set(id, s);
  return s;
}

const M = new Matrix4(), C = new Vector3(), D = new Vector3();
/** The plain-frame box [x0, x1, y0, y1] of the unit-box instances `parts` around frame `fr`, grown into `out`. */
function drawnBox(parts, fr, out) {
  out[0] = out[2] = Infinity; out[1] = out[3] = -Infinity;
  for (const p of parts) {
    p.mesh.getMatrixAt(p.index, M);
    for (let k = 0; k < 8; k++) {
      C.set(k & 1 ? 0.5 : -0.5, k & 2 ? 0.5 : -0.5, k & 4 ? 0.5 : -0.5).applyMatrix4(M);
      D.subVectors(C, fr.position);
      const x = D.dot(fr.binormal), y = D.dot(fr.normal);
      out[0] = Math.min(out[0], x); out[1] = Math.max(out[1], x); out[2] = Math.min(out[2], y); out[3] = Math.max(out[3], y);
    }
  }
  return out;
}

test('hazards: the drawn box of each hazard is its blocked box, clipped to the flyable space, at 16 phases', () => {
  const seen = new Set(), fr = createTrackFrame(), drawn = [0, 0, 0, 0], want = [0, 0, 0, 0];
  for (const id of IDS) {
    const { track, race, skins } = setup(id), N = track.frames.length, jt = race.tk.jet;
    const byHazard = new Map();
    for (const p of skins.hitParts) { if (!byHazard.has(p.hazard)) byHazard.set(p.hazard, []); byHazard.get(p.hazard).push(p); }
    assert.equal(byHazard.size, race.jetElements.hazards.length, `${id}: every hazard has parts`);
    for (const h of race.jetElements.hazards) {
      seen.add(h.kind);
      const i = Math.round(h.t * N) % N, xs = jt.xs[i], side = xs + J.SIDE_MARGIN, top = jt.yh[i] + (J.HARD_UP - J.Y_MAX);
      track.getFrameAt(i / N, fr);
      for (let k = 0; k < 16; k++) {
        const time = h.frequency ? k / (16 * h.frequency) : k * 0.37;
        skins.update({ time }, null, 0);
        drawnBox(byHazard.get(h), fr, drawn);
        aerialBox(h, xs, time, want);
        // both clipped to the space a jet can be in at that plane: between the hard walls, deck to hard ceiling
        const clip = (b) => [Math.max(b[0], -side), Math.min(b[1], side), Math.max(b[2], 0), Math.min(b[3], top)];
        const a = clip(drawn), b = clip(want);
        for (let c = 0; c < 4; c++) assert.ok(Math.abs(a[c] - b[c]) < 0.05, `${id} hazard ${h.id} (${h.kind}) phase ${k}: drawn [${a.map((v) => v.toFixed(3))}] blocked [${b.map((v) => v.toFixed(3))}]`);
      }
    }
  }
  for (const kind of AERIAL_KINDS) assert.ok(seen.has(kind), `${kind} was checked`);
});

test('rings: each ring instance stands at jetToWorld of its plan entry, facing along the track', () => {
  const P = new Vector3(), Q = new Vector3(), fr = createTrackFrame();
  for (const id of IDS) {
    const { track, race, skins } = setup(id), im = skins.meshes;
    for (const r of race.jetElements.rings) {
      for (const mesh of [im.ring, im.line]) {
        mesh.getMatrixAt(r.id, M); P.setFromMatrixPosition(M);
        jetToWorld(track, r.t, r.x, r.y, Q, fr);
        assert.ok(P.distanceTo(Q) < 1e-3, `${id} ring ${r.id}: ${P.distanceTo(Q)} m`);     // float32 instance matrices
        D.set(0, 0, 1).transformDirection(M);
        assert.ok(D.dot(fr.tangent) > 1 - 1e-9, `${id} ring ${r.id} faces along the track`);
      }
    }
  }
});

test('counts: the instances drawn are the plan', () => {
  for (const id of IDS) {
    const { race, skins } = setup(id), im = skins.meshes, el = race.jetElements;
    const n = (k) => el.hazards.filter((h) => h.kind === k).length;
    assert.equal(im.ring.count, el.rings.length); assert.equal(im.line.count, el.rings.length);
    assert.equal(im.post.count, 2 * el.hazards.length); assert.equal(im.mark.count, el.hazards.length);
    assert.equal(im.bar.count, n('sky_net')); assert.equal(im.sheet.count, n('drone_curtain'));
    assert.equal(im.slab.count, n('debris_block')); assert.equal(im.shutter.count, n('shutter'));
    assert.equal(im.danger.count, n('sky_net') + 2 * n('drone_curtain') + 4 * n('debris_block') + 2 * n('shutter'), 'every hazard has its outline');
    assert.equal(im.drone.count, 9 * n('drone_curtain')); assert.equal(im.stripe.count, 2 * n('shutter'));
    assert.equal(im.gate.count, el.gates.length); assert.equal(im.gateLine.count, el.gates.length);
    assert.deepEqual(skins.counts, { gates: el.gates.length, rings: el.rings.length, hazards: el.hazards.length, parts: Object.values(im).reduce((a, m) => a + m.count, 0) });
  }
});

test('scenery: nothing is drawn inside the corridor after the rule', () => {
  for (const id of IDS) {
    const { recipe, track, race } = setup(id);
    const m = measureCorridorScenery(track, THEME_DEFS[recipe.themeId], race.tk.jet);
    assert.equal(m.after, 0, `${id}: ${m.after} of ${m.before} still drawn`);
  }
});

test('update creates nothing: 2 000 frames of moving parts, next rings, pulses and grids keep the same objects and memory', () => {
  // the convention of alloc.test.mjs: what is kept, after a forced collection (the engine's own frame queries leave
  // short-lived numbers to the young generation, which this does not count)
  const { track, race, skins } = setup('jet-cyber_grid-pro-01'), N = track.frames.length, jt = race.tk.jet;
  const p = race.racers[0], view = { player: { jet: true, t: 0, x: 0, y: 0 }, corridor: race.tk };
  const frame = (k) => {
    const i = (k * 7) % N;
    p.t = i / N; view.player.t = p.t; view.player.x = jt.xs[i] - 3; view.player.y = jt.yh[i] - 2;   // near the ceiling and the right side
    race.time = k / 60;
    if (k % 50 === 0) skins.onEvent({ type: 'ring', racerId: 0, value: 0 });
    skins.update(race, view, 1 / 60);
  };
  const objects = () => [...skins.group.children, ...skins.group.children.map((o) => o.geometry), ...skins.group.children.map((o) => o.geometry.attributes.position.array), ...Object.values(skins.meshes).map((m) => m.instanceMatrix.array)];
  for (let k = 0; k < 2000; k++) frame(k);
  const kept = objects();
  gc(); gc();
  const before = process.memoryUsage().heapUsed;
  for (let k = 2000; k < 4000; k++) frame(k);
  gc(); gc();
  const growth = process.memoryUsage().heapUsed - before;
  assert.deepEqual(objects().map((o, k) => o === kept[k]), kept.map(() => true), 'the same meshes, geometries and buffers');
  assert.ok(growth < 64 * 1024, `heap grew ${(growth / 1024).toFixed(1)} kB in 2 000 frames`);
});
