// Cars that look alike in one race (src/garage/lookAlikes.js) and the card that offers the player another colour
// (src/ui/paintCard.js, its text only: the card itself is checked in a browser).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALIKE, looksAlike, sharedPieces, paintDistance, twinsOf, settleGrid, paintChoices, repaint } from '../../src/garage/lookAlikes.js';
import { DEFAULT_LOADOUT, DEFAULT_LOOK, LIVERIES, LIVERY_IDS, METALLIC_IDS, RIVAL_LIVERY_IDS, STARTER, LOOKS, DAILY_BASIS, paintOf, rivalLoadouts, rivalBasis, sanitizeLoadout } from '../../src/garage/loadouts.js';
import { KITS, allBuilds, resolveSpec } from '../../src/garage/carParts.js';
import { createVehicleSpec, completeVehicleSpec, CAR_KIT_SLOTS } from '../../src/contracts.js';
import { DEFAULT_SETTINGS } from '../../src/engine/storage.js';
import { paintCardText } from '../../src/ui/paintCard.js';

const car = (liveryId, parts = {}, more = {}) => sanitizeLoadout({ parts: { ...DEFAULT_LOADOUT.parts, ...parts }, liveryId, glowId: 'ice', look: { ...DEFAULT_LOOK }, ...more });
const OTHER = { chassis: 'basilisk_xp', wheels: 'vortex_blades', reactor: 'hex_drive', wing: 'swan_neck_wing' };
const pairs = (list) => list.flatMap((a, i) => list.slice(i + 1).map((b) => [a, b]));
const anyTwins = (grid) => pairs(grid).some(([a, b]) => looksAlike(a, b));

test('look-alikes: same chassis, 80 % of the other pieces, and a colour that looks the same', () => {
  const a = car('racing_red');
  assert.ok(looksAlike(a, car('racing_red')));
  // the pieces are three parts and six body kit pieces: one part may differ (8 of 9), two may not (7 of 9)
  assert.equal(sharedPieces(a, car('racing_red', { wing: OTHER.wing })), 8 / 9);
  assert.ok(looksAlike(a, car('racing_red', { wing: OTHER.wing })) && looksAlike(a, car('racing_red', { wheels: OTHER.wheels })));
  assert.ok(!looksAlike(a, car('racing_red', { wing: OTHER.wing, reactor: OTHER.reactor })));
  // a body kit piece counts like a part
  const slot = CAR_KIT_SLOTS.find((s) => KITS.interceptor_v8[s].length > 1), piece = KITS.interceptor_v8[slot].find((id) => id !== 'stock');
  assert.ok(looksAlike(a, car('racing_red', {}, { kit: { [slot]: piece } })));
  assert.ok(!looksAlike(a, car('racing_red', { wing: OTHER.wing }, { kit: { [slot]: piece } })));
  // everything the same but the chassis, or the colour
  assert.ok(!looksAlike(a, car('racing_red', { chassis: OTHER.chassis }))); assert.ok(!looksAlike(a, car('cobalt_blue')));
  // the finish and the small details do not make another colour
  assert.ok(looksAlike(a, car('racing_red', {}, { look: { ...DEFAULT_LOOK, finish: 'matte', rims: 'gold' } })));
});

test('look-alikes: colours are compared by how they look, not by their names', () => {
  const near = pairs(LIVERY_IDS).filter(([a, b]) => paintDistance(a, b) < ALIKE.PAINT).map((p) => p.join(' ')).sort();
  assert.deepEqual(near, ['arctic_silver ceramic_white', 'arctic_silver pearl_white', 'british_green emerald_green', 'pearl_white ceramic_white']);
  assert.equal(paintDistance('racing_red', 'racing_red'), 0); assert.equal(paintDistance('nope', 'ceramic_white'), 0);
});

test('metallics: clear of every other paint, in the player\'s hands for nothing, never dealt to a rival', () => {
  assert.equal(METALLIC_IDS.length, 8); assert.equal(new Set(METALLIC_IDS).size, 8);
  for (const id of METALLIC_IDS) {
    assert.ok(LIVERIES[id] && STARTER.livery.includes(id) && !RIVAL_LIVERY_IDS.includes(id), id);
    for (const other of LIVERY_IDS) if (other !== id) assert.ok(paintDistance(id, other) >= 0.09, `${id} ${other}`);
  }
  // the rivals' paints are the eight they were, in their order: the grids of a seed do not move
  assert.deepEqual(RIVAL_LIVERY_IDS, ['arctic_silver', 'graphite', 'racing_red', 'cobalt_blue', 'british_green', 'sunset_orange', 'pearl_white', 'midnight_violet']);
  // in gloss, gold is only yellow: a metallic brings its finish, any other paint keeps the one the car has
  const f = LOOKS.finish.metallic, p = paintOf(repaint(DEFAULT_LOADOUT, 'solar_gold'));
  assert.deepEqual([p.primary, p.metalness, p.roughness], [LIVERIES.solar_gold.primary, f.metalness, f.roughness]);
  assert.equal(repaint(DEFAULT_LOADOUT, 'emerald_green').look.finish, 'gloss'); assert.equal(DEFAULT_LOADOUT.look.finish, 'gloss');
});

test('settleGrid: the later rival of a pair is repainted, the player never, nothing but paint changes', () => {
  const grid = [car('ceramic_white'), car('racing_red', OTHER), car('pearl_white', { wing: OTHER.wing }), car('racing_red', { ...OTHER, wing: 'active_canards' }), car('cobalt_blue')];
  const before = JSON.stringify(grid), out = settleGrid(grid, 5);
  assert.equal(JSON.stringify(grid), before, 'the input is left alone');
  assert.deepEqual([0, 1, 4].map((k) => out[k] === grid[k]), [true, true, true]);
  for (const k of [2, 3]) {
    assert.ok(METALLIC_IDS.includes(out[k].liveryId), `car ${k}`); assert.equal(out[k].look.finish, 'metallic');
    assert.deepEqual([out[k].parts, out[k].kit, out[k].glowId], [grid[k].parts, grid[k].kit, grid[k].glowId]);
  }
  assert.notEqual(out[2].liveryId, out[3].liveryId); assert.ok(!anyTwins(out));
  assert.deepEqual(settleGrid(grid, 5), out, 'the same grid and seed, the same colours');
  assert.ok(new Set(Array.from({ length: 40 }, (_, s) => settleGrid(grid, s)[2].liveryId)).size >= 6, 'the seed varies the colour');
  // eight copies of one car: eight colours
  const same = settleGrid(Array.from({ length: 8 }, () => car('graphite')), 1);
  assert.equal(new Set(same.map((l) => l.liveryId)).size, 8); assert.equal(same[0].liveryId, 'graphite');
  assert.deepEqual(settleGrid([], 1), []); assert.equal(settleGrid([grid[0]], 1)[0], grid[0]);
});

test('real grids: no look-alikes are left, single race or daily, and the specs are those dealt', () => {
  const base = completeVehicleSpec(createVehicleSpec()), builds = allBuilds();
  let met = 0, repainted = 0;
  for (let n = 0; n < 640; n++) {
    const player = sanitizeLoadout({ ...DEFAULT_LOADOUT, parts: builds[n % builds.length], liveryId: LIVERY_IDS[(n * 7) % LIVERY_IDS.length] }), daily = n % 4 === 0;
    const grid = [player, ...rivalLoadouts({ seed: 1000 + n, raceSeed: n, count: 7, player: rivalBasis(player, daily) })], out = settleGrid(grid, n);
    if (twinsOf(grid, 0).length) met++;
    repainted += out.filter((l, k) => l !== grid[k]).length;
    assert.ok(!anyTwins(out), `grid ${n}`); assert.equal(out[0], player);
    out.forEach((l, k) => { if (l !== grid[k]) assert.deepEqual(resolveSpec(l.parts, base), resolveSpec(grid[k].parts, base)); });
    // whatever the player picks on the card is like no car on the grid, and theirs to wear
    const picks = paintChoices(grid);
    assert.ok(picks.length >= 7 && picks.every((id) => STARTER.livery.includes(id)), `${picks.length} choices`);
    for (const id of picks) assert.deepEqual(twinsOf([repaint(player, id), ...grid.slice(1)], 0), []);
  }
  assert.ok(met > 5 && repainted > met, `the rule has work to do, less of it with four body shapes than with two: ${met} players, ${repainted} rivals`);
});

test('a metallic pick is not asked about again: no rival is ever dealt one', () => {
  for (const id of METALLIC_IDS) for (let n = 0; n < 60; n++) {
    const player = repaint(sanitizeLoadout({ ...DEFAULT_LOADOUT, parts: allBuilds()[(n * 7) % allBuilds().length] }), id);
    for (const daily of [false, true]) assert.deepEqual(twinsOf([player, ...rivalLoadouts({ seed: n, raceSeed: 3, count: 7, player: rivalBasis(player, daily) })], 0), []);
  }
});

test('the choices: owned paints and the metallics, never one that a car on the grid nearly wears', () => {
  const grid = [car('ceramic_white'), car('pearl_white'), car('british_green', OTHER)];
  assert.deepEqual(paintChoices(grid), METALLIC_IDS, 'silver is too near to white, emerald to the dark green');
  assert.deepEqual(paintChoices(grid, (kind, id) => kind === 'livery' && id === 'racing_red'), ['racing_red', ...METALLIC_IDS]);
  assert.deepEqual(paintChoices([repaint(grid[0], 'bronze'), grid[1]]), ['emerald_green', ...METALLIC_IDS.filter((id) => id !== 'bronze')]);
  assert.equal(DEFAULT_SETTINGS.keptPaint, ''); assert.ok(!LIVERY_IDS.includes(''));
  assert.match(paintCardText(1), /^A rival .* the rival is repainted\.$/); assert.match(paintCardText(2), /^2 rivals .* they are repainted\.$/);
  assert.ok(DAILY_BASIS.liveryId === 'arctic_silver');
});
