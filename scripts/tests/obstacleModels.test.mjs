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
