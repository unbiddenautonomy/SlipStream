import test from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32, hash32, hashStep, fnv1a, uniform, randInt, pick, weightedIndex, clamp, lerp, smoothstep, smootherstep } from '../../src/engine/prng.js';

test('mulberry32 golden vectors', () => {
  const a = mulberry32(1);
  assert.equal(a(), 0.6270739405881613);
  assert.equal(a(), 0.002735721180215478);
  assert.equal(a(), 0.5274470399599522);
  const b = mulberry32(0xDEADBEEF);
  assert.equal(b(), 0.9413696140982211);
  assert.equal(b(), 0.26719574979506433);
});

test('hash golden vectors', () => {
  assert.equal(hash32(1, 2, 3), 2034659765);
  assert.equal(hash32(0), 1268118805);
  assert.equal(hash32(0x5117, 7, 29), 3260509543);
  assert.equal(hashStep(hashStep(hashStep(0x811c9dc5, 1), 2), 3), 2034659765);
  assert.equal(fnv1a('slipstream'), 2610882371);
  assert.equal(fnv1a('2026-12-12'), 3223395551);
  assert.equal(fnv1a(''), 2166136261);
});

test('each helper consumes exactly one draw', () => {
  const count = (fn) => {
    let n = 0; const base = mulberry32(7);
    const rng = () => { n++; return base(); };
    fn(rng); return n;
  };
  assert.equal(count((r) => uniform(r, 2, 5)), 1);
  assert.equal(count((r) => randInt(r, 10)), 1);
  assert.equal(count((r) => pick(r, ['a', 'b', 'c'])), 1);
  assert.equal(count((r) => weightedIndex(r, [1, 2, 3])), 1);
  // and the values follow the definitions
  const r1 = mulberry32(1), r2 = mulberry32(1);
  assert.equal(uniform(r1, 2, 5), 2 + 3 * r2());
  assert.equal(randInt(mulberry32(1), 10), Math.min(9, Math.floor(0.6270739405881613 * 10)));
  assert.equal(weightedIndex(() => 0.999999, [1, 0, 0]), 0);
  assert.equal(weightedIndex(() => 0.5, [1, 1]), 0);
  assert.equal(weightedIndex(() => 0.75, [1, 1]), 1);
});

test('pure helpers', () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-1, 0, 3), 0);
  assert.equal(lerp(2, 4, 0.5), 3);
  assert.equal(smoothstep(0.5), 0.5);
  assert.equal(smootherstep(0), 0);
  assert.equal(smootherstep(1), 1);
});
