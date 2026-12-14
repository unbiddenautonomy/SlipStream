// Render quality levels (Stage 2 prompt section 6.1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { QUALITY_LEVELS } from '../../src/contracts.js';
import { QUALITY_PROFILES, MSAA_PIXEL_LIMIT, resolveQuality, nextQuality, effectivePixelRatio, effectiveSamples } from '../../src/render/quality.js';

test('quality: the seven worked cases of 6.1', () => {
  const P = QUALITY_PROFILES;
  const cases = [
    // level, dpr, cssW, cssH, ratio, samples
    ['LOW', 2, 1920, 1080, 1.0, 0],
    ['MEDIUM', 2, 1920, 1080, 1.5, 2],
    ['HIGH', 2, 1920, 1080, 2.0, 2],
    ['HIGH', 2, 2560, 1440, 1.5005, 2],
    ['HIGH', 1, 3840, 2160, 1.0, 2],
    ['MEDIUM', 1, 3840, 2160, 0.7528, 2],
    ['LOW', 1, 7680, 4320, 0.5, 0],
  ];
  for (const [level, dpr, w, h, ratio, samples] of cases) {
    const pr = effectivePixelRatio(P[level], dpr, w, h);
    assert.ok(Math.abs(pr - ratio) < 1e-4, `${level} dpr ${dpr} ${w}x${h}: ratio ${pr}`);
    const drawn = Math.floor(w * pr) * Math.floor(h * pr);
    assert.equal(effectiveSamples(P[level], drawn), samples, `${level} dpr ${dpr} ${w}x${h}: samples`);
  }
  // MEDIUM at 1920x1080 and dpr 2 draws 4.67 million pixels; HIGH draws 8.29 million and drops to 2 samples
  assert.ok(Math.abs(2880 * 1620 / 1e6 - 4.67) < 0.01);
  assert.equal(effectiveSamples(P.HIGH, MSAA_PIXEL_LIMIT), 4);
  assert.equal(effectiveSamples(P.HIGH, MSAA_PIXEL_LIMIT + 1), 2);
});

test('quality: resolveQuality, nextQuality and the level table', () => {
  assert.equal(resolveQuality('low'), 'LOW');
  assert.equal(resolveQuality('HIGH'), 'HIGH');
  assert.equal(resolveQuality(undefined), 'MEDIUM');
  assert.equal(resolveQuality('x'), 'MEDIUM');
  assert.equal(resolveQuality(null), 'MEDIUM');
  let q = 'LOW';
  const seen = [];
  for (let k = 0; k < 3; k++) { q = nextQuality(q); seen.push(q); }
  assert.deepEqual(seen, ['MEDIUM', 'HIGH', 'LOW']);
  assert.deepEqual(Object.keys(QUALITY_PROFILES), [...QUALITY_LEVELS]);
  for (const id of QUALITY_LEVELS) assert.equal(QUALITY_PROFILES[id].id, id);
});
