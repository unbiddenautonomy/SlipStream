// The jet build without three.js: what fits what (jetParts.js), the build and its stored form (jetLoadouts.js), what
// the garage lists for a jet (jetCatalog.js) and the table of model files with its loader (jetFiles.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { JET_PART_SLOTS, JET_PART_NONE, JET_KIT_SLOTS, JET_KIT_REMOVABLE, JET_LOOK_SLOTS, JET_ENGINE_SHAPES, KIT_STOCK, KIT_NONE } from '../../src/contracts.js';
import {
  JET_PARTS, JET_PART_IDS, DEFAULT_JET_PARTS, JET_PART_TEXT, JET_SLOT_LABEL, JET_KITS, JET_KIT_LABEL, jetTakes, jetFits, jetPartsFor, jetOwnPart, jetFallback, fitJetParts, jetBuilds,
  jetKitOfPieces, jetKitOptions, sanitizeJetKit,
} from '../../src/garage/jetParts.js';
import {
  DEFAULT_JET_LOADOUT, DEFAULT_JET_LOOK, JET_STORED_VERSION, isJetLoadout, sanitizeJetLoadout, sanitizeJetLook, sameJetLoadout, copyJetLoadout, jetToStored, jetFromStored, jetPaintOf, jetTrailOf,
  describeJet, rivalJetLoadouts,
} from '../../src/garage/jetLoadouts.js';
import { JET_CATALOG, jetItemsOf, jetCurrent, jetWithItem, jetNameOf, jetBuildName } from '../../src/garage/jetCatalog.js';
import { JET_DIR, AIRFRAME_FILES, AIRFRAME_FAR_FILES, JET_PART_FILES, JET_PART_FAR_FILES, jetFiles, fetchJetFiles } from '../../src/garage/jetFiles.js';
import { adoptedAirframe, adoptedJetPart, dropAirframe, dropJetPart } from '../../src/garage/jetStandard.js';
import { DEFAULT_LOADOUT, LIVERIES, GLOWS, LIVERY_IDS, GLOW_IDS, LOOKS, RIVAL_LIVERY_IDS, STARTER, paintOf } from '../../src/garage/loadouts.js';
import { testAirframe, testWing, testNozzle, testFin } from '../lib/testJets.mjs';

// three airframes that differ where the rules do: Alpha takes everything, Beta has no fins and takes only its own
// wings (which go nowhere else), Gamma has blended wings and no nozzle of its own
const T = Object.freeze({
  alpha: { slot: 'airframe', name: 'Alpha', takes: ['wings', 'nozzle', 'fins'], shape: 'round' },
  alpha_w: { slot: 'wings', of: 'alpha', name: 'Alpha Wings' }, alpha_n: { slot: 'nozzle', of: 'alpha', name: 'Alpha Cans', shape: 'round' }, alpha_f: { slot: 'fins', of: 'alpha', name: 'Alpha Fins' },
  beta: { slot: 'airframe', name: 'Beta', takes: ['wings', 'nozzle'], shape: 'rect', ownOnly: ['wings'] },
  beta_w: { slot: 'wings', of: 'beta', name: 'Beta Wings', ownOnly: true }, beta_n: { slot: 'nozzle', of: 'beta', name: 'Beta Slots', shape: 'rect' },
  gamma: { slot: 'airframe', name: 'Gamma', takes: ['nozzle', 'fins'], shape: 'rect' },
  gamma_f: { slot: 'fins', of: 'gamma', name: 'Gamma Fins' },
});
const TD = { airframe: 'alpha', wings: 'alpha_w', nozzle: 'alpha_n', fins: 'alpha_f' };

test('the jet catalog: the built-in jet, the silver delta and the blue twin boom, each one airframe and its three parts', () => {
  assert.deepEqual(Object.keys(DEFAULT_JET_PARTS), [...JET_PART_SLOTS]);
  for (const [slot, id] of Object.entries(DEFAULT_JET_PARTS)) { assert.equal(JET_PARTS[id].slot, slot); assert.ok(jetFits(DEFAULT_JET_PARTS.airframe, slot, id)); }
  for (const id of JET_PART_IDS) {
    const p = JET_PARTS[id];
    assert.ok(JET_PART_SLOTS.includes(p.slot) && typeof p.name === 'string' && p.name && typeof JET_PART_TEXT[id] === 'string' && JET_PART_TEXT[id], id);
    assert.ok(!('mul' in p) && !('set' in p) && !('price' in p), 'a jet part changes the look only');
    if (p.slot === 'airframe') { assert.ok(Array.isArray(p.takes) && p.takes.every((s) => s !== 'airframe' && JET_PART_SLOTS.includes(s)) && JET_ENGINE_SHAPES.includes(p.shape)); assert.ok((p.ownOnly || []).every((s) => p.takes.includes(s))); }
    else { assert.equal(JET_PARTS[p.of].slot, 'airframe', id + ' is made for an airframe'); assert.ok(jetTakes(p.of, p.slot), id + ' has a mount on its own airframe'); }
    if (p.slot === 'nozzle') assert.equal(p.shape, JET_PARTS[p.of].shape, 'a nozzle has the shape of its own airframe\'s engines');
  }
  assert.deepEqual(Object.keys(JET_SLOT_LABEL), [...JET_PART_SLOTS]); assert.deepEqual(Object.keys(JET_KIT_LABEL), [...JET_KIT_SLOTS]);
  // three airframes: each takes any wing and any fin; a nozzle goes on engine faces of its own shape only (round on the
  // built-in jet: 3 x 1 x 3 builds; box faces on the two modelled jets, which share their nozzles: 3 x 2 x 3 builds each)
  const builds = jetBuilds(); assert.deepEqual(builds[0], DEFAULT_JET_PARTS); assert.equal(builds.length, 45);
  assert.equal(new Set(builds.map((b) => JET_PART_SLOTS.map((s) => b[s]).join())).size, builds.length);
  for (const b of builds) for (const slot of JET_PART_SLOTS) assert.ok(jetFits(b.airframe, slot, b[slot]), `${b.airframe} ${slot} ${b[slot]}`);
  assert.deepEqual(jetPartsFor('silver_delta', 'nozzle'), ['silver_delta_nozzle', 'blue_twin_boom_nozzle']); assert.deepEqual(jetPartsFor('blue_twin_boom', 'nozzle'), ['silver_delta_nozzle', 'blue_twin_boom_nozzle']); assert.deepEqual(jetPartsFor('talon_vg', 'nozzle'), ['talon_nozzle']);
  assert.deepEqual(fitJetParts({ ...DEFAULT_JET_PARTS, airframe: 'silver_delta' }), { airframe: 'silver_delta', wings: 'talon_wings', nozzle: 'silver_delta_nozzle', fins: 'talon_fins' }, 'the wings and fins stay, the round nozzle gives way');
  // every airframe lists its body pieces: its own first, 'none' only where a piece may come off
  for (const [id, kit] of Object.entries(JET_KITS)) {
    assert.equal(JET_PARTS[id].slot, 'airframe');
    for (const [slot, ids] of Object.entries(kit)) { assert.ok(JET_KIT_SLOTS.includes(slot) && ids[0] === KIT_STOCK); if (ids.includes(KIT_NONE)) assert.ok(JET_KIT_REMOVABLE.includes(slot)); }
  }
});

test('what fits what: mounts, own_only on either side, and the shape of the engine faces', () => {
  assert.equal(jetTakes('alpha', 'fins', T), true); assert.equal(jetTakes('beta', 'fins', T), false); assert.equal(jetTakes('gamma', 'wings', T), false);
  assert.equal(jetTakes('alpha_w', 'wings', T), false); assert.equal(jetTakes('nobody', 'wings', T), false); assert.equal(jetTakes('alpha', 'airframe', T), true);
  // a slot without a mount takes nothing, and only nothing
  assert.equal(jetFits('beta', 'fins', JET_PART_NONE, T), true); assert.equal(jetFits('beta', 'fins', 'alpha_f', T), false); assert.equal(jetFits('alpha', 'fins', JET_PART_NONE, T), false);
  // own_only: on the airframe's slot, or on the part
  assert.equal(jetFits('beta', 'wings', 'alpha_w', T), false); assert.equal(jetFits('alpha', 'wings', 'beta_w', T), false); assert.equal(jetFits('beta', 'wings', 'beta_w', T), true);
  // a nozzle goes where the engine faces have its shape; on its own airframe always
  assert.equal(jetFits('alpha', 'nozzle', 'beta_n', T), false); assert.equal(jetFits('gamma', 'nozzle', 'beta_n', T), true); assert.equal(jetFits('gamma', 'nozzle', 'alpha_n', T), false);
  assert.equal(jetFits('gamma', 'fins', 'alpha_f', T), true); assert.equal(jetFits('alpha', 'fins', 'gamma_f', T), true);
  // not a part of that slot, not an airframe
  assert.equal(jetFits('alpha', 'wings', 'alpha_f', T), false); assert.equal(jetFits('alpha', 'wings', 'nope', T), false); assert.equal(jetFits('alpha_w', 'wings', 'alpha_w', T), false);
  assert.equal(jetFits('alpha', 'airframe', 'alpha', T), true); assert.equal(jetFits('alpha', 'airframe', 'beta', T), false);
  assert.deepEqual(jetPartsFor('alpha', 'wings', T), ['alpha_w']); assert.deepEqual(jetPartsFor('gamma', 'fins', T), ['alpha_f', 'gamma_f']); assert.deepEqual(jetPartsFor('beta', 'fins', T), []);
  assert.deepEqual(jetPartsFor(null, 'airframe', T), ['alpha', 'beta', 'gamma']);
  assert.equal(jetOwnPart('gamma', 'nozzle', T), null); assert.equal(jetOwnPart('beta', 'wings', T), 'beta_w');
  // the fallback: its own part, else the default where that fits, else the first that fits, else none
  assert.equal(jetFallback('beta', 'nozzle', T, TD), 'beta_n'); assert.equal(jetFallback('gamma', 'fins', T, TD), 'gamma_f'); assert.equal(jetFallback('gamma', 'nozzle', T, TD), 'beta_n');
  assert.equal(jetFallback('gamma', 'wings', T, TD), JET_PART_NONE); assert.equal(jetFallback('beta', 'airframe', T, TD), 'alpha');
  const noOwn = { ...T, delta: { slot: 'airframe', takes: ['fins'], shape: 'round' } }; assert.equal(jetFallback('delta', 'fins', noOwn, TD), 'alpha_f');
  assert.deepEqual(fitJetParts({ airframe: 'beta', wings: 'alpha_w', nozzle: 'alpha_n', fins: 'alpha_f' }, T), { airframe: 'beta', wings: 'beta_w', nozzle: 'beta_n', fins: JET_PART_NONE });
  assert.deepEqual(fitJetParts({ airframe: 'alpha', wings: 'alpha_w', nozzle: 'alpha_n', fins: 'gamma_f' }, T), { airframe: 'alpha', wings: 'alpha_w', nozzle: 'alpha_n', fins: 'gamma_f' });
  const odd = { airframe: 'nobody', wings: 'x' }; assert.deepEqual(fitJetParts(odd, T), odd); assert.notEqual(fitJetParts(odd, T), odd);
  const all = jetBuilds(T);
  assert.equal(all.length, 2 + 1 + 2); assert.equal(new Set(all.map((b) => JSON.stringify(b))).size, all.length);
  for (const b of all) for (const slot of JET_PART_SLOTS) assert.ok(jetFits(b.airframe, slot, b[slot], T), JSON.stringify(b));
});

test('body pieces: listed per airframe; a build keeps only what its airframe offers', () => {
  const kit = jetKitOfPieces(['belly', 'nose', 'airbrake', 'spoiler']);
  assert.deepEqual(kit, { nose: [KIT_STOCK], airbrake: [KIT_STOCK], belly: [KIT_STOCK, KIT_NONE] });
  assert.deepEqual(Object.keys(jetKitOfPieces([...JET_KIT_SLOTS])), [...JET_KIT_SLOTS]);
  const table = { x: kit };
  assert.deepEqual(sanitizeJetKit({ belly: KIT_NONE, nose: KIT_NONE, cover: KIT_NONE }, 'x', table), { nose: KIT_STOCK, airbrake: KIT_STOCK, belly: KIT_NONE });
  assert.deepEqual(sanitizeJetKit('junk', 'x', table), { nose: KIT_STOCK, airbrake: KIT_STOCK, belly: KIT_STOCK }); assert.deepEqual(sanitizeJetKit({ belly: KIT_NONE }, 'nobody', table), {});
  assert.deepEqual(jetKitOptions('x', 'belly', table), [KIT_STOCK, KIT_NONE]); assert.deepEqual(jetKitOptions('x', 'cover', table), []);
  assert.deepEqual(sanitizeJetKit(null, 'talon_vg'), { airbrake: KIT_STOCK }, 'the built-in jet has an air brake and nothing that comes off');
});

test('the jet build: its default, what sanitizing repairs, and its stored form', () => {
  const D = DEFAULT_JET_LOADOUT;
  assert.deepEqual(D, { vehicle: 'jet', parts: DEFAULT_JET_PARTS, liveryId: 'arctic_silver', glowId: 'ice', look: DEFAULT_JET_LOOK, kit: { airbrake: KIT_STOCK } });
  assert.ok(STARTER.livery.includes(D.liveryId) && STARTER.glow.includes(D.glowId), 'the starter jet\'s paint and glow are never locked');
  assert.deepEqual(Object.keys(DEFAULT_JET_LOOK), [...JET_LOOK_SLOTS]); assert.equal(DEFAULT_JET_LOOK.finish, 'satin'); assert.equal(DEFAULT_JET_LOOK.trail, 'match'); assert.equal('rims' in DEFAULT_JET_LOOK, false);
  assert.equal(isJetLoadout(D), true); assert.equal(isJetLoadout(DEFAULT_LOADOUT), false); assert.equal(isJetLoadout(null), false); assert.equal(isJetLoadout({ vehicle: 'jet' }), false); assert.equal(isJetLoadout('jet'), false);
  // anything gives a valid build
  for (const junk of [null, undefined, 7, 'x', [], {}, { parts: 3 }, { parts: { airframe: 'talon_wings' } }, { vehicle: 'jet', parts: { airframe: 'basilisk_xp', wings: 'swan_neck_wing' } }]) assert.deepEqual(sanitizeJetLoadout(junk), DEFAULT_JET_LOADOUT);
  assert.deepEqual(sanitizeJetLoadout(DEFAULT_LOADOUT).parts, DEFAULT_JET_PARTS, 'a car\'s build names no jet part');
  assert.deepEqual(sanitizeJetLoadout(null), D); assert.deepEqual(sanitizeJetLoadout(D), D); assert.notEqual(sanitizeJetLoadout(D), D);
  const fixed = sanitizeJetLoadout({ parts: { airframe: 'talon_vg', wings: 'talon_fins', nozzle: 5, fins: JET_PART_NONE }, liveryId: 'nope', glowId: 'amber', look: { finish: 'gloss', tint: 'x', rims: 'gold' }, kit: { airbrake: KIT_NONE, nose: KIT_NONE } });
  assert.deepEqual(fixed.parts, DEFAULT_JET_PARTS); assert.equal(fixed.liveryId, 'arctic_silver'); assert.equal(fixed.glowId, 'amber');
  assert.deepEqual(fixed.look, { ...DEFAULT_JET_LOOK, finish: 'gloss' }); assert.deepEqual(fixed.kit, { airbrake: KIT_STOCK });
  // a table with more jets: a part that does not fit gives way to the airframe's own
  assert.deepEqual(sanitizeJetLoadout({ parts: { airframe: 'beta', wings: 'alpha_w', nozzle: 'beta_n', fins: 'alpha_f' } }, undefined, T).parts, { airframe: 'beta', wings: 'beta_w', nozzle: 'beta_n', fins: JET_PART_NONE });
  // a locked paint or glow is replaced; a starter id never is
  const locked = LIVERY_IDS.find((id) => !STARTER.livery.includes(id)), lockedGlow = GLOW_IDS.find((id) => !STARTER.glow.includes(id));
  assert.equal(sanitizeJetLoadout({ liveryId: locked }, () => false).liveryId, 'arctic_silver'); assert.equal(sanitizeJetLoadout({ liveryId: locked }, (kind, id) => kind === 'livery' && id === locked).liveryId, locked);
  if (lockedGlow) assert.equal(sanitizeJetLoadout({ glowId: lockedGlow }, () => false).glowId, 'ice');
  assert.equal(sanitizeJetLoadout({ liveryId: 'emerald_green' }, () => false).liveryId, 'emerald_green');
  assert.deepEqual(sanitizeJetLook({ accent: 'red', decal: 'twin_stripes', trail: 'amber' }), { ...DEFAULT_JET_LOOK, accent: 'red', decal: 'twin_stripes', trail: 'amber' });
  // same, copy, stored
  const mine = sanitizeJetLoadout({ ...D, liveryId: 'racing_red', look: { ...D.look, decal: 'centre_stripe' } }), copy = copyJetLoadout(mine);
  assert.deepEqual(copy, mine); assert.ok(copy !== mine && copy.parts !== mine.parts && copy.look !== mine.look && copy.kit !== mine.kit);
  assert.equal(sameJetLoadout(mine, copy), true); assert.equal(sameJetLoadout(mine, D), false); assert.equal(sameJetLoadout(mine, { ...copy, look: { ...copy.look, tint: 'cobalt' } }), false);
  const stored = jetToStored(mine);
  assert.deepEqual(stored, { v: JET_STORED_VERSION, loadout: mine }); assert.deepEqual(jetFromStored(JSON.parse(JSON.stringify(stored))), mine);
  assert.deepEqual(jetFromStored({ v: JET_STORED_VERSION + 1, loadout: mine }), D); assert.deepEqual(jetFromStored(null), D); assert.deepEqual(jetFromStored(stored, () => false), { ...mine, liveryId: 'arctic_silver' });
});

test('a jet build\'s paint, flame colour and the colours the rig asks for', () => {
  const mine = sanitizeJetLoadout({ liveryId: 'racing_red', glowId: 'amber', look: { finish: 'gloss', decal: 'centre_stripe' } });
  assert.deepEqual(jetPaintOf(mine), paintOf({ liveryId: 'racing_red', look: mine.look })); assert.equal(jetPaintOf(mine).primary, LIVERIES.racing_red.primary);
  assert.notDeepEqual(jetPaintOf(mine), jetPaintOf({ ...mine, look: { ...mine.look, finish: 'satin' } }), 'the finish reaches the paint');
  assert.equal(jetPaintOf(null).primary, LIVERIES.arctic_silver.primary);
  assert.equal(jetTrailOf(mine), GLOWS.amber.color); assert.equal(jetTrailOf({ ...mine, look: { ...mine.look, trail: 'violet' } }), GLOWS.violet.color);
  assert.deepEqual(describeJet(mine), { body: LIVERIES.racing_red.primary, glow: GLOWS.amber.color, trail: GLOWS.amber.color });
  assert.deepEqual(describeJet({ ...mine, look: { ...mine.look, trail: 'lime' } }), { body: LIVERIES.racing_red.primary, glow: GLOWS.amber.color, trail: GLOWS.lime.color });
  assert.deepEqual(describeJet(null), { body: LIVERIES.arctic_silver.primary, glow: GLOWS.ice.color, trail: GLOWS.ice.color });
});

test('the rivals\' jets: the same grid for the same race, no two in one paint, none in the player\'s', () => {
  const mine = sanitizeJetLoadout({ liveryId: RIVAL_LIVERY_IDS[2] }), grid = rivalJetLoadouts({ seed: 1234, raceSeed: 9, count: 7, player: mine });
  assert.equal(grid.length, 7);
  for (const l of grid) { assert.deepEqual(sanitizeJetLoadout(l), l, 'a rival flies a valid build'); assert.ok(RIVAL_LIVERY_IDS.includes(l.liveryId) && l.liveryId !== mine.liveryId); assert.equal(l.look.trail, 'match'); }
  assert.equal(new Set(grid.map((l) => l.liveryId)).size, 7); assert.ok(new Set(grid.map((l) => l.glowId)).size >= Math.min(6, GLOW_IDS.length));
  assert.deepEqual(rivalJetLoadouts({ seed: 1234, raceSeed: 9, count: 7, player: mine }), grid);
  assert.notDeepEqual(rivalJetLoadouts({ seed: 1234, raceSeed: 10, count: 7, player: mine }), grid); assert.notDeepEqual(rivalJetLoadouts({ seed: 1235, raceSeed: 9, count: 7, player: mine }), grid);
  // a daily race is drawn around nobody: the same grid whatever the player flies
  const daily = rivalJetLoadouts({ seed: 5, raceSeed: 5, count: 7, player: null });
  assert.deepEqual(rivalJetLoadouts({ seed: 5, raceSeed: 5, count: 7 }), daily); assert.equal(new Set(daily.map((l) => l.liveryId)).size, 7);
  assert.deepEqual(rivalJetLoadouts({ seed: 5, raceSeed: 5, count: 3 }), daily.slice(0, 3).map((l, i) => ({ ...l, liveryId: daily[i].liveryId })), 'a shorter grid is the start of the longer one');
  assert.deepEqual(rivalJetLoadouts({ seed: 5, count: 0 }), []);
  // a catalog with more jets: every airframe flies, about equally often, and every build fits
  const many = rivalJetLoadouts({ seed: 77, raceSeed: 1, count: 12, table: T }), count = (id) => many.filter((l) => l.parts.airframe === id).length;
  assert.deepEqual(['alpha', 'beta', 'gamma'].map(count), [4, 4, 4]);
  for (const l of many) for (const slot of JET_PART_SLOTS) assert.ok(jetFits(l.parts.airframe, slot, l.parts[slot], T), JSON.stringify(l.parts));
  const seen = new Set(); for (let s = 0; s < 40; s++) for (const l of rivalJetLoadouts({ seed: s, count: 6, table: T })) if (l.parts.airframe === 'alpha') seen.add(l.parts.fins);
  assert.deepEqual([...seen].sort(), ['alpha_f', 'gamma_f'], 'sometimes a rival flies another jet\'s part that fits');
});

test('what the garage lists for a jet, and what picking a card does', () => {
  const D = DEFAULT_JET_LOADOUT, C = JET_CATALOG;
  assert.equal(C.vehicle, 'jet'); assert.deepEqual([...C.tabs], ['airframe', 'wings', 'nozzle', 'fins', 'body', 'livery', 'glow']);
  for (const tab of C.tabs) { assert.equal(typeof C.tabLabel[tab], 'string'); for (const slot of C.sections[tab] || [tab]) assert.equal(typeof C.sectionLabel[slot], 'string', slot); }
  assert.deepEqual([...C.modes], []); assert.equal(C.stats, false); assert.equal(C.test, false); assert.deepEqual(C.kind, { livery: 'livery', glow: 'glow' });
  assert.equal(C.isPart('wings'), true); assert.equal(C.isPart('livery'), false); assert.equal(C.isKit('belly'), true); assert.equal(C.isKit('wings'), false);
  // the lists
  assert.deepEqual(jetItemsOf(D, 'airframe'), ['talon_vg', 'silver_delta', 'blue_twin_boom']); assert.deepEqual(jetItemsOf(D, 'wings'), ['talon_wings', 'silver_delta_wings', 'blue_twin_boom_wings']); assert.deepEqual(jetItemsOf(D, 'nozzle'), ['talon_nozzle']); assert.deepEqual(jetItemsOf(D, 'fins'), ['talon_fins', 'silver_delta_fins', 'blue_twin_boom_fins']);
  assert.equal(jetItemsOf(D, 'livery'), LIVERY_IDS); assert.equal(jetItemsOf(D, 'glow'), GLOW_IDS); assert.deepEqual(jetItemsOf(D, 'finish'), Object.keys(LOOKS.finish)); assert.deepEqual(jetItemsOf(D, 'trail'), Object.keys(LOOKS.trail));
  for (const slot of JET_KIT_SLOTS) assert.deepEqual(jetItemsOf(D, slot), [], 'a body piece with one choice is not listed');
  // the fitted item of each
  assert.equal(jetCurrent(D, 'airframe'), 'talon_vg'); assert.equal(jetCurrent(D, 'fins'), 'talon_fins'); assert.equal(jetCurrent(D, 'livery'), 'arctic_silver'); assert.equal(jetCurrent(D, 'glow'), 'ice');
  assert.equal(jetCurrent(D, 'finish'), 'satin'); assert.equal(jetCurrent(D, 'airbrake'), KIT_STOCK); assert.equal(jetCurrent(D, 'belly'), undefined);
  assert.equal(jetCurrent({ ...D, look: {} }, 'trail'), 'match');
  // picking
  assert.equal(jetWithItem(D, 'livery', 'racing_red').liveryId, 'racing_red'); assert.equal(jetWithItem(D, 'glow', 'amber').glowId, 'amber');
  assert.deepEqual(jetWithItem(D, 'decal', 'twin_stripes').look, { ...D.look, decal: 'twin_stripes' }); assert.deepEqual(jetWithItem(D, 'belly', KIT_NONE).kit, { ...D.kit, belly: KIT_NONE });
  assert.deepEqual(jetWithItem(D, 'fins', 'other').parts, { ...D.parts, fins: 'other' });
  const swapped = jetWithItem({ ...D, parts: { ...D.parts, fins: 'other' }, liveryId: 'racing_red' }, 'airframe', 'talon_vg');
  assert.deepEqual(swapped.parts, DEFAULT_JET_PARTS, 'an airframe arrives with its own wings, nozzles and fins'); assert.equal(swapped.liveryId, 'racing_red'); assert.deepEqual(swapped.kit, { airbrake: KIT_STOCK });
  for (const [slot, id] of [['livery', 'racing_red'], ['glow', 'amber'], ['tint', 'cobalt'], ['wings', 'talon_wings']]) { const next = jetWithItem(D, slot, id); assert.notEqual(next, D); assert.deepEqual(sanitizeJetLoadout(next), next); }
  assert.ok(Object.isFrozen(D) && D.liveryId === 'arctic_silver', 'the build it was given is not changed');
  // names and notes
  assert.equal(jetNameOf('airframe', 'talon_vg'), 'Talon VG'); assert.equal(jetNameOf('fins', JET_PART_NONE), 'None'); assert.equal(jetNameOf('livery', 'racing_red'), LIVERIES.racing_red.name);
  assert.equal(jetNameOf('glow', 'amber'), GLOWS.amber.name); assert.equal(jetNameOf('tint', 'cobalt'), 'Cobalt'); assert.equal(jetNameOf('belly', KIT_NONE), 'None'); assert.equal(jetNameOf('airbrake', KIT_STOCK), 'Stock');
  assert.equal(jetBuildName(D), 'Talon VG'); assert.equal(C.buildName, jetBuildName);
  assert.equal(C.partText('talon_wings'), JET_PART_TEXT.talon_wings); assert.equal(C.partText('nope'), ''); assert.deepEqual(C.partChips(D, 'talon_wings'), []);
  assert.match(C.note(D, 'airframe', ['talon_vg']), /Every jet flies the same/); assert.equal(C.note(D, 'wings', ['talon_wings']), 'No other wings fit the Talon VG yet.'); assert.equal(C.note(D, 'nozzle', ['a', 'b']), ''); assert.equal(C.note(D, 'livery', ['x']), '');
  assert.equal(C.empty(D, 'body'), 'The Talon VG has no body pieces to change.'); assert.equal(C.empty(D, 'fins'), 'The Talon VG has no separate tail fins.'); assert.equal(C.empty(D, 'livery'), '');
});

test('the model files: every listed file is a catalog part; the loader adopts what it is given and reports what failed', async () => {
  // the shipped tables agree with the catalog (jetStandard.test.mjs reads the files themselves)
  const listed = jetFiles();
  for (const f of listed) { assert.equal(JET_PARTS[f.id].slot, f.slot, f.file); assert.match(f.file, /\.glb$/); }
  for (const id of Object.keys(AIRFRAME_FAR_FILES)) assert.ok(AIRFRAME_FILES[id]); for (const slot of Object.keys(JET_PART_FAR_FILES)) for (const id of Object.keys(JET_PART_FAR_FILES[slot])) assert.ok(JET_PART_FILES[slot][id]);
  assert.deepEqual(Object.keys(JET_PART_FILES), ['wings', 'nozzle', 'fins']); assert.equal(JET_DIR, 'jets/');
  for (const id of Object.keys(AIRFRAME_FILES)) assert.ok(JET_KITS[id], id + ' lists its body pieces');
  // nothing listed: nothing fetched, and no loader made
  assert.deepEqual(await fetchJetFiles([], 'x/', { loadAsync() { throw new Error('not called'); } }), { loaded: [], failed: [] });
  // a table of four files and two reduced copies, read by a loader that hands over scenes built here
  const files = jetFiles({ tf_frame: 'frame.glb', tf_broken: 'broken.glb' }, { tf_frame: 'frame.far.glb' }, { wings: { tf_w: 'w.glb' }, nozzle: { tf_n: 'n.glb', tf_gone: 'gone.glb' }, fins: { tf_f: 'f.glb' } }, { wings: { tf_w: 'w.far.glb' }, fins: { tf_f: 'f.far.glb' } });
  assert.deepEqual(files.map((f) => `${f.slot}:${f.id}:${f.file}:${f.far}`), ['airframe:tf_frame:frame.glb:frame.far.glb', 'airframe:tf_broken:broken.glb:null', 'wings:tf_w:w.glb:w.far.glb', 'nozzle:tf_n:n.glb:null', 'nozzle:tf_gone:gone.glb:null', 'fins:tf_f:f.glb:f.far.glb']);
  const scenes = {
    'frame.glb': () => testAirframe(), 'frame.far.glb': () => testAirframe(), 'broken.glb': () => testAirframe({ engines: [] }),
    'w.glb': () => testWing(), 'w.far.glb': () => testWing({ chord: 1.0 }),      // not the same wing: the copy is refused, the wing stays
    'n.glb': () => testNozzle(), 'f.glb': () => testFin(), 'f.far.glb': () => testFin(),
  };
  const asked = [], loader = { async loadAsync(url) { asked.push(url); const name = url.replace('base/', ''); if (!scenes[name]) throw new Error('404'); return { scene: scenes[name]() }; } };
  const warn = console.warn, warned = []; console.warn = (m) => warned.push(m);
  let out; try { out = await fetchJetFiles(files, 'base/', loader); } finally { console.warn = warn; }
  assert.deepEqual(out.loaded.sort(), ['airframe:tf_frame', 'fins:tf_f', 'nozzle:tf_n', 'wings:tf_w']); assert.deepEqual(out.failed.sort(), ['airframe:tf_broken', 'nozzle:tf_gone', 'wings:tf_w:far']);
  assert.equal(warned.length, 3); assert.ok(asked.every((u) => u.startsWith('base/')));
  assert.ok(adoptedAirframe('tf_frame').far && adoptedJetPart('fins', 'tf_f').far && adoptedJetPart('wings', 'tf_w') && adoptedJetPart('wings', 'tf_w').far === null && adoptedJetPart('nozzle', 'tf_n'));
  assert.equal(adoptedAirframe('tf_broken'), null); assert.equal(adoptedJetPart('nozzle', 'tf_gone'), null);
  // a second call fetches only what is not adopted yet
  asked.length = 0; console.warn = () => {};
  try { out = await fetchJetFiles(files, 'base/', loader); } finally { console.warn = warn; }
  assert.deepEqual(asked.sort(), ['base/broken.glb', 'base/gone.glb']); assert.equal(out.loaded.length, 4);
  dropAirframe('tf_frame'); for (const [slot, id] of [['wings', 'tf_w'], ['nozzle', 'tf_n'], ['fins', 'tf_f']]) dropJetPart(slot, id);
});
