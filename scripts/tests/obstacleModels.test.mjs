// The five hazards drawn with the modelled obstacle set (render/obstacleModels.js): the piece table matches the files,
// every kind's pieces exist, and nothing a car could touch stands outside the engine's blocked intervals.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MODEL_INFO } from '../../src/render/modelKit.js';
import { OBSTACLE_PIECES, PIECE_BOX, KIND_PIECES, MSTRIDE, MAX_MODEL_PARTS, MODEL_POSE, obstacleModelParts, keepsPart, partExtent } from '../../src/render/obstacleModels.js';
import { ROLE, FLAG } from '../../src/render/obstaclePose.js';
import { blockedIntervals } from '../../src/engine/obstacles.js';
import { buildCatalog, CATALOG_MASTER_SEED } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { FRAME_COUNT } from '../../src/contracts.js';
import { readModels } from '../model-info.mjs';

test('obstacle models: the pieces and their bounds match the files', async () => {
  const files = new Map((await readModels()).map((m) => [m.id, m]));
  for (const id of OBSTACLE_PIECES) {
    assert.ok(MODEL_INFO[id] && MODEL_INFO[id].kind === 'obstacle', `${id} is an obstacle piece`);
    const g = files.get(id).shape.body; g.computeBoundingBox();
    const { min, max } = g.boundingBox, b = PIECE_BOX[id];
    [min.x, max.x, min.y, max.y, min.z, max.z].forEach((v, k) => assert.ok(Math.abs(v - b[k]) < 0.02, `${id}: bound ${k} ${v.toFixed(3)} vs ${b[k]}`));
  }
  for (const ids of Object.values(KIND_PIECES)) for (const id of ids) assert.ok(OBSTACLE_PIECES.includes(id));
});

test('obstacle models: nothing at car height stands outside a blocked interval; gantry legs clear the road', () => {
  const cat = buildCatalog(CATALOG_MASTER_SEED, {}), out = new Float32Array(MAX_MODEL_PARTS * MSTRIDE), iv = [0, 0, 0, 0];
  const seen = {}; let poses = 0;
  for (const rec of cat.filter((c) => c.vehicle !== 'jet').slice(0, 40)) {
    const tr = buildTrack(rec); if (tr.error) continue;
    for (const d of tr.obstacles) {
      const W = tr.frames[Math.round(d.t * FRAME_COUNT) % FRAME_COUNT].width, period = d.frequency > 0 ? 1 / d.frequency : 1;
      for (let k = 0; k < 48; k++) {
        const time = 2.3 + period * k / 48, nb = blockedIntervals(d, W, time, iv);
        for (const skin of ['asphalt', 'neon']) {
          const n = obstacleModelParts(d, W, time, skin, out); poses++;
          assert.ok(n > 0 && n <= MAX_MODEL_PARTS, `${d.kind}: ${n} pieces`);
          seen[d.kind] = true;
          for (let p = 0; p < n; p++) {
            const o = p * MSTRIDE;
            for (let q = 1; q < MSTRIDE; q++) assert.ok(Number.isFinite(out[o + q]));
            if (out[o + 9] & FLAG.TRANSIT) continue;
            const [lo, hi, bottom] = partExtent(out, o);
            if (OBSTACLE_PIECES[out[o]] === 'truss_leg') assert.ok(Math.abs(lo) >= W / 2 && Math.abs(hi) >= W / 2 && Math.sign(lo) === Math.sign(hi), 'a leg stands off the road');
            if (bottom < 2.0 && hi > -W / 2 + 1e-6 && lo < W / 2 - 1e-6) {
              let inside = false;
              for (let b = 0; b < nb; b++) if (lo >= iv[2 * b] - 0.05 && hi <= iv[2 * b + 1] + 0.05) inside = true;
              assert.ok(inside, `${d.kind} ${OBSTACLE_PIECES[out[o]]} at time ${time.toFixed(2)}: [${lo.toFixed(2)}, ${hi.toFixed(2)}] from ${bottom.toFixed(2)} m`);
            }
          }
        }
      }
    }
  }
  assert.deepEqual(Object.keys(seen).sort(), Object.keys(KIND_PIECES).sort(), 'every kind was posed');
  assert.ok(poses > 1000);
  assert.ok(MODEL_POSE.legOut > PIECE_BOX.truss_leg[1] * MODEL_POSE.legScale);
});

test('obstacle models: box bodies give way, lights and curtains stay', () => {
  for (const kind of Object.keys(KIND_PIECES)) assert.equal(keepsPart(kind, ROLE.BODY, 'asphalt'), false);
  assert.equal(keepsPart('laser_sweep', ROLE.DANGER, 'asphalt'), true);
  assert.equal(keepsPart('pulse_ring', ROLE.WARN, 'neon'), true);
  assert.equal(keepsPart('barrier_low', ROLE.FIELD, 'neon'), true);
  assert.equal(keepsPart('barrier_low', ROLE.FIELD, 'asphalt'), false, 'no energy curtain over a realistic barricade');
  assert.equal(keepsPart('pylon', ROLE.DANGER, 'neon'), false);
});

test('obstacle models: a broken obstacle is not drawn while it is broken', async () => {
  const { adoptModel, disposeModels } = await import('../../src/render/modelKit.js');
  const { createObstacleModels } = await import('../../src/render/obstacleModels.js');
  const { THEME_DEFS } = await import('../../src/themes/themeManager.js');
  const { Matrix4 } = await import('three');
  const files = new Map((await readModels()).map((m) => [m.id, m])), IDENT = new Matrix4();
  for (const id of OBSTACLE_PIECES) {
    const m = files.get(id);
    adoptModel(id, { updateWorldMatrix() {}, traverse(fn) { fn({ isMesh: true, geometry: m.shape.body, material: { name: m.shape.surfaces[0] }, matrixWorld: IDENT }); } });
  }
  const defs = [{ id: 1, t: 0.2, lane: 0, kind: 'pylon', widthRatio: 0.14, frequency: 0, phaseOffset: 0 }, { id: 2, t: 0.4, lane: 1, kind: 'barrier_low', widthRatio: 0.28, frequency: 0, phaseOffset: 0 }];
  const models = createObstacleModels({ track: { obstacles: defs }, def: THEME_DEFS.cyber_grid });
  const frames = new Float32Array(2 * 13);
  for (let i = 0; i < 2; i++) frames.set([0, 0, i * 50, 1, 0, 0, 0, 1, 0, 0, 0, 1, 24], i * 13);
  models.setObstacles(defs, frames);
  const drawn = () => models.group.children.reduce((s, im) => s + im.count, 0);
  models.update(1); const all = drawn();
  assert.ok(all >= 4, `both drawn (${all} pieces)`);
  models.update(1, { 1: 5 }); assert.equal(drawn(), all - 3, 'the broken pylon (island, base, head) is gone');
  models.update(6, { 1: 5 }); assert.equal(drawn(), all, 'and back once the time has passed');
  models.dispose(); disposeModels();
});
