// scripts/tests/obstacleSkins.test.mjs — the obstacle kit draws every shown obstacle, except one that the breaking switch
// has down at that moment (race.brokenUntil, impact pass 8.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { createObstacleSkins } from '../../src/render/obstacleSkins.js';

const track = buildTrack(getRecipe('cyber_grid-pro-06'));
const make = () => { const k = createObstacleSkins({ track, def: THEME_DEFS.cyber_grid }); k.setObstacles(track.obstacles); return k; };

test('an obstacle that is down is not drawn, and is drawn again from the moment it is back', () => {
  const kit = make(), tau = 12, down = new Float64Array(track.obstacles.length);
  kit.update(tau);
  const all = kit.parts;
  kit.update(tau, down);
  assert.equal(kit.parts, all, 'with every obstacle standing nothing is hidden');

  const id = track.obstacles.find((o) => o.kind === 'pylon').id;
  const alone = make(); alone.setObstacles(track.obstacles.filter((o) => o.id === id)); alone.update(tau);
  assert.ok(alone.parts > 0);
  down[id] = tau + 3;
  kit.update(tau, down);
  assert.equal(kit.parts, all - alone.parts, 'only its own parts are gone');

  const others = make(); others.setObstacles(track.obstacles.filter((o) => o.id !== id)); others.update(tau);
  assert.deepEqual(kit.group.children.map((m) => m.count), others.group.children.map((m) => m.count));

  down[id] = tau;
  kit.update(tau, down);
  assert.equal(kit.parts, all, 'back at brokenUntil');
  for (const k of [kit, alone, others]) k.dispose();
});

test('the Studio preview passes no brokenUntil and draws everything', () => {
  const kit = make(), down = new Float64Array(track.obstacles.length).fill(1e9);
  kit.update(5); const all = kit.parts;
  kit.update(5, down); assert.equal(kit.parts, 0);
  kit.update(5, null); assert.equal(kit.parts, all);
  kit.dispose();
});
