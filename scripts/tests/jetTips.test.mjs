// Wingtip vapour (Stage 4 prompt 8.2): the load rule, a ribbon about 17 m long at any frame rate (points by distance,
// not by frame), its own pool, and no glow flag.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, Matrix4, Vector3 } from 'three';
import { TUNING } from '../../src/engine/tuning.js';
import { createTipRibbons, tipLoad, TIPS } from '../../src/render/jetTips.js';

const J = TUNING.jet;

test('load: the bank at 65 degrees and 110 m/s is 1; on from 0.55 or in a barrel roll', () => {
  assert.ok(Math.abs(tipLoad({ barrelTimer: 0, steer: 0, roll: J.BANK_MAX, speed: 110 }) - 1) < 1e-12);
  assert.ok(Math.abs(tipLoad({ barrelTimer: 0.2, steer: -1, roll: 0, speed: 110 }) - 1) < 1e-12, 'a roll counts as full bank');
  assert.equal(tipLoad({ barrelTimer: 0, steer: 1, roll: 0, speed: 150 }), 0);
  assert.ok(tipLoad({ barrelTimer: 0, steer: 0, roll: 0.5, speed: 110 }) < TIPS.on);
});

/** One jet flying along -z at `speed`, banked, for `seconds` at `fps`; returns the drawn length of its right ribbon. */
function fly(fps, speed = 120, seconds = 1.5) {
  const parent = new Group(), m = new Matrix4(), tips = [new Vector3(-2.1, 0, 0.5), new Vector3(2.1, 0, 0.5)];
  const ships = { getTips: () => tips, getMatrix: () => m };
  const fx = createTipRibbons({ parent, ships });
  const st = { id: 0, barrelTimer: 0, steer: 1, roll: J.BANK_MAX, speed, respawnTimer: 0 };
  const race = { jetRace: true, racers: [st] }, view = { racers: [{ roll: J.BANK_MAX }] };
  const dt = 1 / fps;
  for (let k = 0; k * dt < seconds; k++) { m.makeTranslation(0, 10, -speed * k * dt); fx.update(race, view, dt); }
  // the drawn ribbon: vertices whose colour is not black, the right tip's ribbon is slot 1 (the second acquired)
  const pos = fx.pool.mesh.geometry.attributes.position.array, col = fx.pool.mesh.geometry.attributes.color.array;
  let z0 = Infinity, z1 = -Infinity, n = 0;
  for (let v = 0; v < pos.length / 3; v++) {
    if (col[v * 3] + col[v * 3 + 1] + col[v * 3 + 2] <= 0 || pos[v * 3] < 0) continue;
    z0 = Math.min(z0, pos[v * 3 + 2]); z1 = Math.max(z1, pos[v * 3 + 2]); n++;
  }
  const glow = fx.pool.mesh.material.userData.glow, count = parent.children.length;
  fx.dispose();
  return { length: z1 - z0, n, glow, count };
}

test('ribbons: about 17 m long at 30, 60 and 144 frames a second; their own pool; vapour, not light', () => {
  const runs = [30, 60, 144].map((fps) => fly(fps));
  for (const r of runs) {
    assert.ok(r.length > 13 && r.length < 17.5, `ribbon ${r.length.toFixed(2)} m`);
    assert.equal(r.glow, false); assert.equal(r.count, 1);
  }
  assert.ok(Math.max(...runs.map((r) => r.length)) - Math.min(...runs.map((r) => r.length)) < 1.3, runs.map((r) => r.length.toFixed(2)).join(', '));
});

test('ribbons: none below the load, none for a car race', () => {
  const parent = new Group(), m = new Matrix4(), tips = [new Vector3(-2, 0, 0), new Vector3(2, 0, 0)];
  const fx = createTipRibbons({ parent, ships: { getTips: () => tips, getMatrix: () => m } });
  const st = { barrelTimer: 0, steer: 0, roll: 0.1, speed: 120, respawnTimer: 0 };
  for (let k = 0; k < 60; k++) { m.makeTranslation(0, 0, -2 * k); fx.update({ jetRace: true, racers: [st] }, null, 1 / 60); }
  const col = fx.pool.mesh.geometry.attributes.color.array;
  assert.equal(col.reduce((a, b) => a + b, 0), 0);
  st.roll = J.BANK_MAX;
  for (let k = 0; k < 60; k++) { m.makeTranslation(0, 0, -2 * k); fx.update({ jetRace: false, racers: [st] }, null, 1 / 60); }
  assert.equal(col.reduce((a, b) => a + b, 0), 0);
  fx.dispose();
});
