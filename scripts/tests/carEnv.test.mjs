// carEnv.js: the three light panels the cars reflect in a race (Stage 3 prompt 6.14).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Color } from 'three';
import { CAR_ENV, carEnvPanels } from '../../src/render/carEnv.js';

test('carEnv: three panels at the positions and sizes of 6.14, powers 1.15, 0.8, 0.8', () => {
  const p = carEnvPanels({ sunColor: 0xffffff });
  assert.equal(p.length, 3);
  assert.deepEqual(p.map((x) => x.pos), [[0, 9, 0], [-11, 2.5, 0], [11, 2.5, 0]]);
  assert.deepEqual(p.map((x) => x.size), [[16, 0.2, 16], [0.2, 2.0, 18], [0.2, 2.0, 18]]);
  assert.deepEqual(p.map((x) => x.power), [1.15, 0.8, 0.8]);
  assert.deepEqual({ ...CAR_ENV }, { intensity: 1.0, top: 1.15, side: 0.8, tint: 0.5 });
});

test('carEnv: the colour is white mixed halfway toward the theme sun colour', () => {
  for (const sun of [0xff8040, 0x4060ff, 0x000000, 0xffffff]) {
    const want = new Color(0xffffff).lerp(new Color(sun), 0.5).getHex();
    for (const x of carEnvPanels({ sunColor: sun })) assert.equal(x.color, want);
  }
  assert.equal(carEnvPanels({ sunColor: 0x000000 })[0].color, new Color(0xffffff).lerp(new Color(0x000000), 0.5).getHex());
});
