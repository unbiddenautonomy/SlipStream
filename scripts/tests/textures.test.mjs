// Procedural road textures (Stage 2 prompt 6.5 and 8.2). Run at size 64 so the test takes milliseconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deckLayers, trimLayers, bake, makeLayers, paint, valueNoise, fbm } from '../../src/render/proceduralTextures.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';

const SIZE = 64;
const LAYER_KEYS = ['albedo', 'height', 'rough', 'metal', 'emissive'];
const sameBytes = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;

for (const [name, gen] of [['deck', deckLayers], ['trim', trimLayers]]) {
  test(`textures: ${name}Layers is deterministic, in range, and bakes to four RGBA8 images`, () => {
    for (const def of Object.values(THEME_DEFS)) {
      const style = def[name], a = gen(SIZE, style), b = gen(SIZE, style), c = gen(SIZE, { ...style, seed: style.seed + 1 });
      for (const k of LAYER_KEYS) assert.ok(sameBytes(a[k], b[k]), `${def.id} ${name} ${k}: same style, same bytes`);
      assert.ok(!sameBytes(a.albedo, c.albedo), `${def.id} ${name}: another seed, other bytes`);
      for (const k of LAYER_KEYS) {
        let lo = Infinity, hi = -Infinity;
        for (const v of a[k]) { if (v < lo) lo = v; if (v > hi) hi = v; }
        assert.ok(lo >= 0 && hi <= 1, `${def.id} ${name} ${k} in [${lo}, ${hi}]`);
      }
      const baked = bake(a, name === 'deck' ? 2.5 : 2.0);
      assert.equal(baked.size, SIZE);
      for (const k of ['albedo', 'normal', 'orm', 'emissive']) {
        assert.ok(baked[k] instanceof Uint8ClampedArray, `${k} is a Uint8ClampedArray`);
        assert.equal(baked[k].length, SIZE * SIZE * 4, `${k} length`);
      }
      const N = baked.normal;
      let worst = 0;
      for (let i = 0; i < N.length; i += 4) {
        const x = N[i] / 255 * 2 - 1, y = N[i + 1] / 255 * 2 - 1, z = N[i + 2] / 255 * 2 - 1;
        worst = Math.max(worst, Math.abs(Math.hypot(x, y, z) - 1));
      }
      assert.ok(worst <= 0.02, `${def.id} ${name}: normal map off unit by ${worst}`);
    }
  });
}

test('textures: the deck glows only on the edge lines and lane lines, the trim not on lip top and outer wall', () => {
  for (const def of Object.values(THEME_DEFS)) {
    const d = deckLayers(SIZE, def.deck), cols = new Set();
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const i = (y * SIZE + x) * 3;
      if (d.emissive[i] + d.emissive[i + 1] + d.emissive[i + 2] > 0) cols.add(x);
    }
    assert.deepEqual([...cols].sort((p, q) => p - q), [1, 21, 42, 62], `${def.id} deck emissive columns`);
    const t = trimLayers(SIZE, def.trim);
    for (let y = 0; y < SIZE; y++) for (let x = 8; x <= 23; x++) {
      const i = (y * SIZE + x) * 3;
      assert.equal(t.emissive[i] + t.emissive[i + 1] + t.emissive[i + 2], 0, `${def.id} trim emissive at column ${x}`);
    }
  }
});

test('textures: noise is tileable and paint visits every texel once', () => {
  for (const [u, v] of [[0.13, 0.71], [0.5, 0.02]]) {
    assert.ok(Math.abs(valueNoise(u, v, 8, 5) - valueNoise(u + 1, v, 8, 5)) < 1e-12);
    assert.ok(Math.abs(valueNoise(u, v, 8, 5) - valueNoise(u, v + 1, 8, 5)) < 1e-12);
    const f = fbm(u, v, 8, 5);
    assert.ok(f >= 0 && f <= 1);
  }
  const L = makeLayers(8);
  let n = 0;
  paint(L, (u, v, p) => { n++; p.h = u; });
  assert.equal(n, 64);
  assert.ok(Math.abs(L.height[7] - 15 / 16) < 1e-6);
});
