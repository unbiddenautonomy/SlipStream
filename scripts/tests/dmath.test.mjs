// Port of plan reference run-dmath.mjs: accuracy against the engine's own Math, exact identities, and one fingerprint
// of 1.4 million results that must be the same number on every JavaScript engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32, hashStep } from '../../src/engine/prng.js';
import { dsin, dcos, datan, datan2, dasin, dacos, dexp, dlog, dhypot, droot4, dwrapPi, PI, TAU, HALF_PI } from '../../src/engine/dmath.js';

test('dmath: fingerprint, accuracy within 8 ulp, 28 identities', () => {
  const dv = new DataView(new ArrayBuffer(8));
  let fp = 0x811c9dc5;
  const fold = (v) => { dv.setFloat64(0, v, true); fp = hashStep(hashStep(fp, dv.getUint32(0, true)), dv.getUint32(4, true)); };
  const ulp = (v) => {
    const a = Math.abs(v); if (a === 0) return 5e-324;
    dv.setFloat64(0, a, true); const lo = dv.getUint32(0, true), hi = dv.getUint32(4, true);
    dv.setUint32(0, (lo + 1) >>> 0, true); if (lo === 0xffffffff) dv.setUint32(4, hi + 1, true);
    return dv.getFloat64(0, true) - a;
  };
  const rng = mulberry32(0xD3A7);
  const N = 200000;
  const worst = {};
  const cmp = (name, got, ref) => { const e = Math.abs(got - ref) / ulp(ref); if (!(e <= (worst[name] || 0))) worst[name] = e; };

  for (let i = 0; i < N; i++) {
    const a = (rng() * 2 - 1) * 40;
    const s = dsin(a), c = dcos(a); fold(s); fold(c); cmp('sin', s, Math.sin(a)); cmp('cos', c, Math.cos(a));
    const t = (rng() * 2 - 1) * (rng() < 0.5 ? 1 : 50);
    const at = datan(t); fold(at); cmp('atan', at, Math.atan(t));
    const y = (rng() * 2 - 1) * 500, x = (rng() * 2 - 1) * 500;
    const a2 = datan2(y, x); fold(a2); cmp('atan2', a2, Math.atan2(y, x));
    const u = rng() * 2 - 1;
    const as = dasin(u), ac = dacos(u); fold(as); fold(ac); cmp('asin', as, Math.asin(u)); cmp('acos', ac, Math.acos(u));
    const e = -rng() * 30 + rng() * 5;
    const ex = dexp(e); fold(ex); cmp('exp', ex, Math.exp(e));
    const l = rng() < 0.5 ? rng() * 4 + 1e-3 : rng() * 1e4 + 1e-3;
    const lg = dlog(l); fold(lg); cmp('log', lg, Math.log(l));
    const w = dwrapPi(a); fold(w);
  }
  for (let i = 0; i < N; i++) { const d2 = rng() * 2000 + 1e-6; fold(droot4(d2)); cmp('root4', droot4(d2), Math.pow(d2, 0.25)); fold(dhypot(d2, rng() * 100)); }

  const exact = [
    ['dsin(0)', dsin(0), 0], ['dcos(0)', dcos(0), 1], ['datan(0)', datan(0), 0], ['dexp(0)', dexp(0), 1], ['dlog(1)', dlog(1), 0],
    ['datan2(1,0)', datan2(1, 0), HALF_PI], ['datan2(0,-1)', datan2(0, -1), PI], ['datan2(-0,-1)', datan2(-0, -1), -PI],
    ['datan2(0,1)', datan2(0, 1), 0], ['datan2(0,0)', datan2(0, 0), 0], ['dasin(1)', dasin(1), HALF_PI], ['dasin(-1)', dasin(-1), -HALF_PI],
    ['dacos(-1)', dacos(-1), PI], ['dacos(1)', dacos(1), 0], ['dsin(PI/2)', dsin(HALF_PI), 1], ['dcos(PI)', dcos(PI), -1], ['droot4(16)', droot4(16), 2],
    ['dhypot(3,4)', dhypot(3, 4), 5], ['dexp(-800)', dexp(-800), 0], ['dlog(0)', dlog(0), -Infinity],
  ];
  const close = [
    ['datan(1)*4', datan(1) * 4, PI], ['dexp(1)', dexp(1), Math.E], ['dlog(2)', dlog(2), Math.LN2], ['dsin(TAU)', dsin(TAU), 0], ['dsin(PI)', dsin(PI), 0],
    ['dcos(PI/2)', dcos(HALF_PI), 0], ['dlog(dexp(-7.25))', dlog(dexp(-7.25)), -7.25 + 0], ['dwrapPi(7)', dwrapPi(7), 7 - TAU],
  ];
  assert.equal(exact.length, 20);
  assert.equal(exact.length + close.length, 28);
  for (const [name, got, want] of exact) { fold(got); assert.ok(Object.is(got, want), `identity ${name}: got ${got}, want ${want}`); }
  for (const [name, got, want] of close) { fold(got); assert.ok(Math.abs(got - want) <= 4e-16 * Math.max(1, Math.abs(want)), `identity ${name}: got ${got}, want about ${want}`); }
  for (const [name, w] of Object.entries(worst)) assert.ok(w <= 8, `${name} worst ${w} ulp`);
  assert.equal(fp >>> 0, 3784374368);
});
