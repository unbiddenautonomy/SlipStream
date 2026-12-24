// scripts/tests/contact.test.mjs — the shape mathematics of a touch (engine/contact.js): which face two boxes meet at, how
// deep, where, and that a mirrored or swapped scene gives the mirrored or swapped answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBody, createTouch, touch } from '../../src/engine/contact.js';
import { mulberry32 } from '../../src/engine/prng.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
/** A box at (s, x) turned by `yaw`; (ds, dx) is what it moved in the last step. */
const box = (s, x, yaw = 0, { hl = 2.1, hw = 0.9, ds = 0, dx = 0, cut = [0, 0] } = {}) => Object.assign(createBody(), {
  s, x, cos: Math.cos(yaw), sin: Math.sin(yaw), cos0: Math.cos(yaw), sin0: Math.sin(yaw), hl, hw, s0: s - ds, x0: x - dx, cutL: cut[0], cutW: cut[1],
});
const at = (a, b) => { const o = createTouch(); return touch(a, b, o) ? o : null; };
const BLOCK = { hl: 3.3, hw: 2.1 };

test('apart is no touch; the front of a block is met by a nose, its side by a side', () => {
  assert.equal(at(box(-6, 0, 0, { ds: 0.75 }), box(0, 0, 0, BLOCK)), null);
  assert.equal(at(box(-5.4, 0), box(0, 0, 0, BLOCK)), null, 'touching exactly is not a touch');
  const front = at(box(-5, 0, 0, { ds: 0.75 }), box(0, 0, 0, BLOCK));
  assert.ok(front.ns === -1 && near(front.nx, 0) && near(front.depth, 0.4) && near(front.x, 0) && near(front.share, 1.8));
  const side = at(box(0, -2.9, 0, { ds: 0.75, dx: 0.2 }), box(0, 0, 0, BLOCK));
  assert.ok(near(side.ns, 0) && side.nx === -1 && near(side.depth, 0.1) && near(side.x, -2.05, 0.01));
});

test('the face is the one the bodies met at, however deep the step took them', () => {
  // 3 m into the block in one step and only 0.2 m over its corner: still its front
  const deep = at(box(-2.4, -2.8, 0, { ds: 3.1 }), box(0, 0, 0, BLOCK));
  assert.ok(deep.ns === -1 && near(deep.depth, 3));
  // the same place reached from the side: its side
  const flank = at(box(-2.4, -2.8, 0, { dx: 0.3 }), box(0, 0, 0, BLOCK));
  assert.ok(flank.nx === -1 && near(flank.depth, 0.2));
  // put there, without a way in: the shortest way out
  const put = at(box(-2.4, -2.8), box(0, 0, 0, BLOCK));
  assert.ok(put.nx === -1 && near(put.depth, 0.2));
});

test('a cut corner is met aslant, and a car beside it is clear', () => {
  const island = box(0, 0, 0, { hl: 3.3, hw: 2.1, cut: [1.3, 1.05] });
  const o = at(box(-4.6, -2.4, 0, { ds: 0.75 }), island);
  assert.ok(o && o.ns < -0.5 && o.nx < -0.5 && near(Math.hypot(o.ns, o.nx), 1));
  assert.equal(at(box(-5.2, -2.4, 0, { ds: 0.75 }), island), null);
  assert.ok(at(box(-5.2, -2.4, 0, { ds: 0.75 }), box(0, 0, 0, BLOCK)), 'a full corner is met there');
});

test('two cars: rub, slam into the back, a nose into a flank', () => {
  const rub = at(box(1, -1.75, 0, { dx: 0.1 }), box(0, 0));
  assert.ok(rub.nx === -1 && near(rub.depth, 0.05) && rub.share > 3);
  const back = at(box(-4, 0.4, 0, { ds: 0.3 }), box(0, 0));
  assert.ok(back.ns === -1 && near(back.depth, 0.2) && near(back.share, 1.4) && near(back.x, 0.2, 0.01));
  const flank = at(box(-2.9, 0, 0, { ds: 0.3 }), box(0, 0.5, Math.PI / 2));
  assert.ok(near(flank.ns, -1) && near(flank.nx, 0, 1e-9) && near(flank.depth, 0.1));
});

test('10,000 random pairs: mirrored scenes mirror, moving out along the normal clears them, nothing is non-finite', () => {
  const rng = mulberry32(5), u = (lo, hi) => lo + (hi - lo) * rng();
  let hits = 0, worst = 0, left = 0;
  for (let k = 0; k < 10000; k++) {
    const p = [u(-5, 5), u(-3, 3), u(-0.8, 0.8), u(-0.8, 0.8), u(-0.15, 0.15)], q = [0, 0, u(-0.8, 0.8)], solid = k % 2 === 0;
    const other = (sign) => (solid ? box(0, 0, 0, { hl: 3.3, hw: 2.1, cut: k % 4 === 0 ? [1.3, 1.05] : [0, 0] }) : box(q[0], q[1], sign * q[2]));
    const a = box(p[0], p[1], p[2], { ds: p[3], dx: p[4] }), b = other(1), am = box(p[0], -p[1], -p[2], { ds: p[3], dx: -p[4] }), bm = other(-1);
    const o = at(a, b), m = at(am, bm);
    assert.equal(!!o, !!m, `pair ${k}`);
    if (!o) continue;
    hits++;
    for (const v of Object.values(o)) assert.ok(typeof v === 'boolean' || Number.isFinite(v), `pair ${k}`);
    assert.ok(near(Math.hypot(o.ns, o.nx), 1, 1e-9) && o.depth > 0 && o.share >= 0);
    assert.ok(near(o.ns, m.ns, 1e-9) && near(o.nx, -m.nx, 1e-9) && near(o.depth, m.depth, 1e-9) && near(o.s, m.s, 1e-6) && near(o.x, -m.x, 1e-6) && near(o.share, m.share, 1e-9), `pair ${k}: ${JSON.stringify([o, m])}`);
    a.s += o.ns * o.depth; a.x += o.nx * o.depth;
    const rest = at(a, b); if (rest) { left++; worst = Math.max(worst, rest.depth); }
  }
  assert.ok(hits > 3000, `${hits}`);
  assert.equal(left, 0, `${left} still overlap, by up to ${worst} m`);
});
