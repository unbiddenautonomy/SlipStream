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

// ---- phones (mobile plan 8.3) ---------------------------------------------------------------------------------
test('quality on a phone: LOW is sharp there, the other levels and every computer are as before', async () => {
  const { PHONE_LOW, profileFor } = await import('../../src/render/quality.js');
  for (const level of QUALITY_LEVELS) assert.equal(profileFor(level), QUALITY_PROFILES[level]);
  assert.equal(profileFor('MEDIUM', true), QUALITY_PROFILES.MEDIUM); assert.equal(profileFor('HIGH', true), QUALITY_PROFILES.HIGH);
  assert.equal(profileFor('low', true), PHONE_LOW); assert.equal(PHONE_LOW.id, 'LOW');
  for (const k of ['msaaSamples', 'density', 'speedStreaks', 'anisotropy']) assert.equal(PHONE_LOW[k], QUALITY_PROFILES.LOW[k], k);
  // an iPhone 13 held sideways: 844 x 390 CSS pixels at a ratio of 3
  const was = effectivePixelRatio(QUALITY_PROFILES.LOW, 3, 844, 390), now = effectivePixelRatio(PHONE_LOW, 3, 844, 390);
  assert.equal(was, 1); assert.ok(now > 1.9 && now <= 2);
  assert.ok(844 * 390 * now * now <= 1.2e6 + 1, 'inside the budget');
  assert.equal(effectivePixelRatio(PHONE_LOW, 2, 640, 312), 2, 'a small screen draws every pixel it has, up to 2');
  assert.ok(Math.abs(effectivePixelRatio(PHONE_LOW, 3, 844, 390, 0.6) - 0.6 * now) < 1e-9); assert.equal(effectivePixelRatio(PHONE_LOW, 1, 844, 390, 0.2), 0.5);
});

test('automatic resolution: down when slow, back up at most twice, never swinging, and off when it does not help', async () => {
  const { AUTO_RES: A, createResolutionState, resolutionStep } = await import('../../src/render/quality.js');
  const run = (s, fps, seconds) => { let k = s.scale; for (let t = 0; t < seconds * 60; t++) k = resolutionStep(s, typeof fps === 'function' ? fps(s.scale) : fps, 1 / 60); return k; };
  let s = createResolutionState();
  assert.equal(run(s, 60, 60), 1, 'a race that runs well is never touched');
  assert.equal(run(s, 45, 2.9), 1, 'a short dip is not enough'); run(s, 55, 0.1); assert.equal(run(s, 45, 2.9), 1, 'the dip must be unbroken');
  assert.ok(Math.abs(run(s, 45, 0.2) - A.STEP) < 1e-9);
  // a phone whose speed follows the pixel count: 40 fps at full size
  s = createResolutionState(); const speed = (k) => Math.min(60, 40 / (k * k));
  const seen = []; for (let t = 0; t < 120; t++) { run(s, speed, 1); seen.push(s.scale); }
  assert.ok(seen.at(-1) < 1 && seen.at(-1) >= A.FLOOR); assert.equal(s.off, false);
  let turns = 0; for (let k = 2; k < seen.length; k++) if ((seen[k] - seen[k - 1]) * (seen[k - 1] - seen[k - 2]) < 0) turns++;
  assert.ok(turns <= 2 * A.UPS && s.ups <= A.UPS, `it swung ${turns} times`);
  assert.equal(seen.at(-1), seen.at(-30), 'and settles');
  // a display in a 30 Hz power-saving mode: fewer pixels change nothing, so the full size comes back and stays
  s = createResolutionState(); const low = []; for (let t = 0; t < 40; t++) { run(s, 30, 1); low.push(s.scale); }
  assert.ok(Math.min(...low) === A.FLOOR, 'it tries'); assert.equal(s.scale, 1); assert.equal(s.off, true); assert.equal(run(s, 20, 30), 1);
  // slow, and fewer pixels help, but not enough: it stays at the floor
  s = createResolutionState(); run(s, (k) => 30 / k, 40); assert.equal(s.scale, A.FLOOR); assert.equal(s.off, false);
});
