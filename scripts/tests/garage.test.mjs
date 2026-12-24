// The garage's pure modules: part table and resolver, liveries and loadouts, the figures of the performance panel
// (Stage 3 prompt sections 6.1 to 6.3; anchors measured with the reference run-garage.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createVehicleSpec, validateVehicleSpec, createPartLoadoutHooks, DEFAULT_CAR_SPEC, VEHICLE_SPEC_RANGES, VEHICLE_SPEC_OPTIONAL_RANGES,
} from '../../src/contracts.js';
import { SLOTS, PARTS, PART_IDS, AERO_BALANCE, DEFAULT_PARTS, sanitizeKit, partsOf, resolveSpec, allBuilds, fastestTopSpeed, fits, partsFor, ownPart, fallbackPart, fitParts, comesWith, partsWith } from '../../src/garage/carParts.js';
import {
  LIVERIES, LIVERY_IDS, METALLIC_IDS, GLOWS, GLOW_IDS, PAINT, DEFAULT_LOADOUT, STARTER, liveryOf, glowOf, sanitizeLoadout, sameLoadout,
  toStored, fromStored, rivalLoadouts, DEFAULT_LOOK,
} from '../../src/garage/loadouts.js';
import {
  STATS, TRAITS, BAR_FLOOR, PART_TEXT, SLOT_LABEL, gripAt, sprintTime, deriveStats, statRanges, barLength, compareStats, traits,
  partEffects, gripCharacter,
} from '../../src/garage/garageStats.js';

const base = createVehicleSpec();
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} (expected ${b})`);
const keyOf = (parts) => SLOTS.map((s) => parts[s]).join('|');
const FAST = { chassis: 'basilisk_xp', wheels: 'vortex_blades', reactor: 'hex_drive', wing: 'swan_neck_wing' };      // the green prototype with its own parts

// ------------------------------------------------------------------------------------------------ carParts.js
test('the catalog: four slots of five parts (the five modelled cars and their own), 325 builds in a fixed order, frozen', () => {
  assert.deepEqual(SLOTS, ['chassis', 'wheels', 'reactor', 'wing']);
  assert.equal(PART_IDS.length, 20);
  for (const slot of SLOTS) assert.equal(partsOf(slot).length, 5, slot);
  assert.deepEqual(partsOf('wing'), ['active_canards', 'swan_neck_wing', 'longtail_fin', 'clubsport_wing', 'gilt_blade']);
  assert.deepEqual(partsOf('chassis'), ['interceptor_v8', 'basilisk_xp', 'argent_lt', 'riptide_rs', 'obsidian_r']);
  for (const slot of SLOTS) assert.equal(partsOf(slot)[0], DEFAULT_PARTS[slot], `${slot}: the white car's part first`);
  for (const id of ['dart_mk1', 'titan_rig', 'drift_slicks', 'mag_claws', 'overdrive_turbine', 'slipstream_siphon', 'low_drag_fin', 'tri_wing_downforce']) assert.ok(!Object.hasOwn(PARTS, id), `${id} is retired`);
  assert.deepEqual(PART_IDS.map((id) => PARTS[id].name), ['Vesper GT', 'Basilisk XP', 'Argent LT', 'Riptide RS', 'Obsidian R', 'Halo Spokes', 'Vortex Blades', 'Aero Discs', 'Drift Forged', 'Diamond Cuts',
    'Gemini Core', 'Hex Drive', 'Tri-Port Siphon', 'Quad Pulse', 'Delta Burners', 'Active Wing', 'Swan-Neck Wing', 'Longtail Fin', 'Clubsport Wing', 'Gilt Blade']);
  for (const slot of SLOTS) assert.equal(PARTS[DEFAULT_PARTS[slot]].slot, slot);
  const builds = allBuilds();
  assert.equal(builds.length, 325, 'four open cars with five wheel sets, four reactors and four wings; the silver car with five wheel sets');
  assert.equal(new Set(builds.map(keyOf)).size, 325);
  assert.equal(keyOf(builds[0]), keyOf(DEFAULT_PARTS));
  assert.ok(builds.some((b) => keyOf(b) === keyOf(FAST)));
  assert.deepEqual(builds.slice(160, 165).map(keyOf), partsOf('wheels').map((w) => `argent_lt|${w}|triport_siphon|longtail_fin`), 'the silver car: its own reactor and tail, any wheels');
  assert.equal(keyOf(builds[324]), 'obsidian_r|diamond_cuts|delta_burners|gilt_blade');
  assert.ok(Object.isFrozen(PARTS) && Object.isFrozen(SLOTS) && Object.isFrozen(DEFAULT_PARTS));
  assert.deepEqual(Object.keys(AERO_BALANCE), partsOf('wing'));
  const fields = new Set([...Object.keys(VEHICLE_SPEC_RANGES), ...Object.keys(VEHICLE_SPEC_OPTIONAL_RANGES)]);
  for (const id of PART_IDS) for (const k of [...Object.keys(PARTS[id].mul || {}), ...Object.keys(PARTS[id].set || {})]) assert.ok(fields.has(k), `${id}: ${k} is a spec field`);
});

test('resolveSpec: factors of all slots multiply, set values win, the result is clamped, the base is never written', () => {
  const s = resolveSpec(FAST, base);
  near(s.topSpeed, 100 * 1.015 * 0.97, 1e-9, 'top speed');
  near(s.lateralGrip, 1.03 * 1.16, 1e-12, 'lateral grip');
  assert.equal(s.surfaceGripFactor, 0.30);
  near(s.mass, 984, 1e-9); near(s.capacitorMax, 80, 1e-9); near(s.magDownforce, 27.36, 1e-9); near(s.bankedGrip, 1.28, 1e-12);
  assert.equal(s.type, 'car');
  assert.notEqual(s, base);
  assert.deepEqual(base, createVehicleSpec(), 'the base is untouched');
  assert.equal(Object.isFrozen(resolveSpec(DEFAULT_PARTS, DEFAULT_CAR_SPEC)), false, 'a frozen base gives a fresh spec');
  // the contract's stock loadout, unknown ids and a part in the wrong slot contribute nothing
  assert.deepEqual(resolveSpec({}, base), base);
  assert.deepEqual(resolveSpec(createPartLoadoutHooks().getDefaultLoadout().parts, base), base);
  assert.deepEqual(resolveSpec({ chassis: 'vortex_blades', wheels: 'nope', reactor: 'constructor', wing: '__proto__' }, base), base);
  // a factor that would leave the range stops at the limit
  const wild = { big: { slot: 'chassis', mul: { topSpeed: 5, mass: 0.01 } } };
  const w = resolveSpec({ chassis: 'big' }, base, wild);
  assert.equal(w.topSpeed, VEHICLE_SPEC_RANGES.topSpeed[1]); assert.equal(w.mass, VEHICLE_SPEC_RANGES.mass[0]);
});

test('all 325 builds resolve to valid specs strictly inside every range; the default build is the reference', () => {
  const R = { ...VEHICLE_SPEC_RANGES, ...VEHICLE_SPEC_OPTIONAL_RANGES };
  let top = 0;
  for (const parts of allBuilds()) {
    const s = resolveSpec(parts, base);
    assert.deepEqual(validateVehicleSpec(s), [], keyOf(parts));
    for (const k of Object.keys(R)) assert.ok(s[k] > R[k][0] && s[k] < R[k][1], `${keyOf(parts)}: ${k} = ${s[k]}`);
    top = Math.max(top, s.topSpeed);
  }
  near(top, 103.525, 1e-9, 'fastest top speed: the silver car, its reactor (x 1.01) and tail (x 1.025)');
  assert.ok(top < fastestTopSpeed(base), 'under the design speed: no track is laid out anew');
  const d = resolveSpec(DEFAULT_PARTS, base);
  near(d.topSpeed, 100.5, 1e-9); near(d.lateralGrip, 1.01, 1e-12); near(d.passiveRecharge, 3.375, 1e-12); near(d.airPitchAuthority, 1.96, 1e-12);
});

// ------------------------------------------------------------------------------------------------ loadouts.js
test('fastestTopSpeed: the design speed stays the 104.0375 m/s the tracks were laid out for; a faster build raises it', () => {
  near(fastestTopSpeed(base), 104.0375, 1e-9);
  assert.equal(fastestTopSpeed(base), 100 * 1.015 * 1.025, 'to the bit what the first catalog gave: the rows of every track depend on it');
  near(fastestTopSpeed(createVehicleSpec({ topSpeed: 80 })), 0.8 * 104.0375, 1e-9);
  const table = { ...PARTS, rocket: { slot: 'reactor', mul: { topSpeed: 1.2 } } };
  near(fastestTopSpeed(base, table), 120, 1e-9, 'another table has no floor: its own fastest build');
});

test('liveries and glow palettes: eighteen two-tone paints, six palettes', () => {
  assert.equal(LIVERY_IDS.length, 18); assert.equal(GLOW_IDS.length, 6);
  assert.deepEqual(PAINT, { metalness: 0.85, roughness: 0.22 });
  for (const id of LIVERY_IDS) { const l = liveryOf(id); assert.ok(Number.isInteger(l.primary) && Number.isInteger(l.secondary) && l.primary !== l.secondary, id); assert.equal(l.metalness, 0.85); assert.equal(l.roughness, 0.22); }
  assert.deepEqual(liveryOf('stock'), { ...LIVERIES.ceramic_white, ...PAINT });
  assert.equal(glowOf('stock'), GLOWS.ice.color); assert.equal(glowOf('ember'), 0xff5a3c);
  assert.deepEqual(STARTER, { part: Object.values(DEFAULT_PARTS), livery: ['ceramic_white', 'arctic_silver', 'emerald_green', ...METALLIC_IDS], glow: ['ice'] });
});

/** A build as sanitizeLoadout returns it: with the default looks and body kit where the test names none. */
const full = (l) => ({ look: { ...DEFAULT_LOOK }, kit: sanitizeKit(null, l.parts.chassis), ...l });

test('sanitizeLoadout: a valid loadout from anything, locked items fall back to the starter set', () => {
  for (const raw of [undefined, null, 7, 'x', [], {}, { parts: null }, createPartLoadoutHooks().getDefaultLoadout()]) assert.deepEqual(sanitizeLoadout(raw), { ...DEFAULT_LOADOUT, parts: { ...DEFAULT_PARTS } });
  assert.deepEqual(sanitizeLoadout({ parts: { chassis: 'vortex_blades', wheels: '__proto__', reactor: 'toString', wing: 'nope' }, liveryId: 'constructor', glowId: 7 }), { ...DEFAULT_LOADOUT, parts: { ...DEFAULT_PARTS } });
  const mine = { parts: { ...FAST }, liveryId: 'racing_red', glowId: 'ember' };
  const clean = sanitizeLoadout(mine);
  assert.deepEqual(clean, full(mine)); assert.notEqual(clean, mine); assert.notEqual(clean.parts, mine.parts);
  // everything locked: only the starter items survive, and those can never be locked
  assert.deepEqual(sanitizeLoadout(mine, () => false), full({ parts: { ...DEFAULT_PARTS }, liveryId: 'ceramic_white', glowId: 'ice' }));
  const seen = [];
  const some = sanitizeLoadout(mine, (kind, id) => { seen.push(kind); return id !== 'hex_drive' && id !== 'racing_red'; });
  assert.deepEqual(some, full({ parts: { ...FAST, reactor: 'capacitor_bank' }, liveryId: 'ceramic_white', glowId: 'ember' }));
  assert.deepEqual([...new Set(seen)].sort(), ['glow', 'livery', 'part']);
  assert.ok(sameLoadout(clean, mine)); assert.ok(!sameLoadout(some, mine));
});

test('the stored loadout: { v: 1, loadout } and back; another version or a damaged value gives the default', () => {
  const mine = { parts: { ...FAST }, liveryId: 'cobalt_blue', glowId: 'lime' };
  const stored = toStored(mine);
  assert.equal(stored.v, 1); assert.deepEqual(stored.loadout, full(mine)); assert.notEqual(stored.loadout.parts, mine.parts);
  assert.deepEqual(fromStored(JSON.parse(JSON.stringify(stored))), full(mine));
  assert.deepEqual(fromStored({ v: 1, loadout: mine }), full(mine), 'a build stored before the looks existed keeps its parts and paint');
  for (const bad of [null, undefined, {}, { v: 2, loadout: mine }, { v: 1 }, { v: 1, loadout: 'x' }]) assert.deepEqual(fromStored(bad), { ...DEFAULT_LOADOUT, parts: { ...DEFAULT_PARTS } });
  // a build stored when the catalog had the code-drawn parts: a retired part gives way to the default of its slot, the rest stays
  const old = { parts: { chassis: 'dart_mk1', wheels: 'hybrid_tread', reactor: 'slipstream_siphon', wing: 'swan_neck_wing' }, liveryId: 'cobalt_blue', glowId: 'lime' };
  assert.deepEqual(fromStored({ v: 1, loadout: old }), full({ ...old, parts: { ...DEFAULT_PARTS, wing: 'swan_neck_wing' } }));
});

test('rivalLoadouts: seven distinct builds and paints, deterministic in seed and raceSeed', () => {
  const grid = rivalLoadouts({ seed: 0x51c0ffee, raceSeed: 3 });
  assert.deepEqual(grid.map((l) => `${keyOf(l.parts)} ${l.liveryId} ${l.glowId}`), [
    'interceptor_v8|drift_forged|capacitor_bank|swan_neck_wing midnight_violet ember',
    'basilisk_xp|aero_discs|hex_drive|gilt_blade graphite violet',
    'obsidian_r|hybrid_tread|quad_pulse|gilt_blade british_green ion_blue',
    'argent_lt|vortex_blades|triport_siphon|longtail_fin cobalt_blue amber',
    'riptide_rs|diamond_cuts|quad_pulse|clubsport_wing sunset_orange lime',
    'basilisk_xp|diamond_cuts|delta_burners|swan_neck_wing racing_red ice',
    'obsidian_r|hybrid_tread|capacitor_bank|active_canards pearl_white ember',
  ]);
  assert.deepEqual(rivalLoadouts({ seed: 0x51c0ffee, raceSeed: 3 }), grid);
  assert.notDeepEqual(rivalLoadouts({ seed: 0x51c0ffee, raceSeed: 4 }), grid);
  assert.notDeepEqual(rivalLoadouts({ seed: 0x51c0ffef, raceSeed: 3 }), grid);
  const builds = allBuilds(), chassis = partsOf('chassis');
  for (let n = 0; n < 650; n++) {
    const player = { ...DEFAULT_LOADOUT, parts: builds[n % 325], liveryId: LIVERY_IDS[n % 8] };
    const g = rivalLoadouts({ seed: 1000 + n, raceSeed: n % 5, player }), keys = g.map((l) => keyOf(l.parts));
    assert.equal(g.length, 7);
    assert.equal(new Set(keys).size, 7, `race ${n}: distinct builds`);
    assert.ok(!keys.includes(keyOf(player.parts)), `race ${n}: no copy of the player's build`);
    assert.equal(new Set([player.liveryId, ...g.map((l) => l.liveryId)]).size, 8, `race ${n}: eight paints`);
    for (const l of g) assert.deepEqual(sanitizeLoadout(l), l);
    const count = {}; for (const l of g) for (const slot of SLOTS) count[l.parts[slot]] = (count[l.parts[slot]] || 0) + 1;
    for (const id of chassis) assert.ok(count[id] === 1 || count[id] === 2, `race ${n}: ${id} on ${count[id]} of seven cars`);      // five cars dealt in turn; the other slots follow the chassis
    for (const l of g) for (const slot of SLOTS) assert.ok(fits(l.parts.chassis, l.parts[slot]), `race ${n}: ${keyOf(l.parts)}`);
    assert.equal(count.triport_siphon, count.argent_lt); assert.equal(count.longtail_fin, count.argent_lt);
  }
});

test('rivalLoadouts: a shorter grid, and a restricted part pool still gives distinct builds', () => {
  const three = rivalLoadouts({ seed: 1, raceSeed: 1, count: 3 });
  assert.equal(three.length, 3);
  for (const slot of SLOTS) assert.equal(new Set(three.map((l) => l.parts[slot])).size, 3, `${slot}: three different parts on a grid of three`);
  assert.equal(new Set(three.map((l) => keyOf(l.parts))).size, 3);
  assert.deepEqual(rivalLoadouts({ seed: 1, raceSeed: 1, count: 0 }), []);
  const oneCar = rivalLoadouts({ seed: 9, raceSeed: 2, allow: (kind, id) => kind !== 'part' || PARTS[id].slot !== 'chassis' || id === 'basilisk_xp' });
  assert.ok(oneCar.every((l) => l.parts.chassis === 'basilisk_xp'));
  assert.equal(new Set(oneCar.map((l) => keyOf(l.parts))).size, 7, 'seven of the 80 builds of one chassis');
});

// ------------------------------------------------------------------------------------------------ what fits what
/** The catalog with one more car that takes only its own reactor and wing, and whose wing goes on no other car (its reactor may). */
const FIN = { ...PARTS, fin_car: { slot: 'chassis', name: 'Fin Car', ownOnly: ['reactor', 'wing'], mul: { mass: 0.9 } }, fin_wheel: { slot: 'wheels', of: 'fin_car', mul: {} },
  fin_reactor: { slot: 'reactor', of: 'fin_car', mul: {} }, fin_wing: { slot: 'wing', of: 'fin_car', ownOnly: true, mul: {} } };

test('fit: the silver car takes only its own reactor and tail, which go on no other car; everything else goes everywhere', () => {
  const chassis = partsOf('chassis'), OPEN = ['interceptor_v8', 'basilisk_xp', 'riptide_rs', 'obsidian_r'], BOUND = ['triport_siphon', 'longtail_fin'];
  assert.deepEqual(chassis.map((c) => PARTS[c].ownOnly || []), [[], [], ['reactor', 'wing'], [], []]);
  assert.deepEqual(PART_IDS.filter((id) => PARTS[id].ownOnly === true), BOUND);
  for (const id of PART_IDS) { const p = PARTS[id]; if (p.slot === 'chassis') continue; assert.ok(chassis.includes(p.of), `${id} was made for a chassis`); assert.ok(fits(p.of, id), `${id} on its own car`); for (const c of OPEN) assert.equal(fits(c, id), !BOUND.includes(id), `${id} on ${c}`); }
  for (const c of chassis) for (const slot of SLOTS) { assert.ok(partsFor(c, slot).length > 0, `${c} has a ${slot} that fits`); if (slot !== 'chassis') assert.equal(PARTS[ownPart(c, slot)].of, c); }
  for (const c of OPEN) for (const slot of ['reactor', 'wing']) assert.deepEqual(partsFor(c, slot), partsOf(slot).filter((id) => !BOUND.includes(id)), `${c}: every ${slot} but the silver car's`);
  assert.deepEqual(partsFor('argent_lt', 'reactor'), ['triport_siphon']); assert.deepEqual(partsFor('argent_lt', 'wing'), ['longtail_fin']); assert.deepEqual(partsFor('argent_lt', 'wheels'), partsOf('wheels'));
  assert.deepEqual(fitParts({ ...FAST, chassis: 'argent_lt' }), { chassis: 'argent_lt', wheels: 'vortex_blades', reactor: 'triport_siphon', wing: 'longtail_fin' }, 'choosing the silver car keeps the wheels and brings its reactor and tail');
  assert.deepEqual(fitParts({ chassis: 'riptide_rs', wheels: 'aero_discs', reactor: 'triport_siphon', wing: 'longtail_fin' }), { chassis: 'riptide_rs', wheels: 'aero_discs', reactor: 'capacitor_bank', wing: 'active_canards' }, 'leaving it: the default parts take their place');
  // what comes with a car is not sold apart
  assert.deepEqual(PART_IDS.filter((id) => comesWith(id)), BOUND); assert.equal(comesWith('triport_siphon'), 'argent_lt'); assert.equal(comesWith('aero_discs'), null); assert.equal(comesWith('argent_lt'), null); assert.equal(comesWith('nope'), null);
  assert.deepEqual(partsWith('argent_lt'), BOUND); assert.deepEqual(partsWith('riptide_rs'), []);
  assert.deepEqual(partsFor('basilisk_xp', 'chassis'), chassis);
  assert.equal(fits('interceptor_v8', 'basilisk_xp'), false); assert.equal(fits('interceptor_v8', 'interceptor_v8'), true); assert.equal(fits('nope', 'hybrid_tread'), false); assert.equal(fits('hybrid_tread', 'hybrid_tread'), false);
  for (const b of allBuilds()) assert.deepEqual(fitParts(b), b);
});

test('fit: a car that takes only its own part in a slot, and a part that goes only on its own car', () => {
  assert.equal(fits('fin_car', 'active_canards', FIN), false, 'the car takes only its own wing');
  assert.equal(fits('fin_car', 'capacitor_bank', FIN), false); assert.equal(fits('fin_car', 'fin_reactor', FIN), true); assert.equal(fits('fin_car', 'hybrid_tread', FIN), true, 'its wheel mounts are open');
  assert.equal(fits('interceptor_v8', 'fin_wing', FIN), false, 'the wing goes only on its own car'); assert.equal(fits('interceptor_v8', 'fin_reactor', FIN), true, 'its reactor may go elsewhere');
  assert.deepEqual(partsFor('fin_car', 'wing', FIN), ['fin_wing']); assert.deepEqual(partsFor('interceptor_v8', 'wing', FIN), ['active_canards', 'swan_neck_wing', 'clubsport_wing', 'gilt_blade']);
  assert.deepEqual(partsFor('fin_car', 'wheels', FIN), [...partsOf('wheels'), 'fin_wheel']);
  assert.equal(comesWith('fin_reactor', FIN), 'fin_car', 'its car takes nothing else there, so it comes with the car although it may go elsewhere'); assert.deepEqual(partsWith('fin_car', FIN), ['fin_reactor', 'fin_wing']); assert.equal(comesWith('fin_wheel', FIN), null); assert.equal(ownPart('fin_car', 'wing', FIN), 'fin_wing'); assert.equal(ownPart('nope', 'wing', FIN), null);
  assert.equal(fallbackPart('fin_car', 'wing', FIN), 'fin_wing'); assert.equal(fallbackPart('fin_car', 'wheels', FIN), 'hybrid_tread', 'the default part where it fits'); assert.equal(fallbackPart('fin_car', 'chassis', FIN), 'interceptor_v8');
  const builds = allBuilds(FIN);
  assert.equal(builds.length, 4 * 6 * 5 * 4 + 6 + 6, 'four open cars with six wheel sets, five reactors and four wings; the silver car and the fin car with six wheel sets');
  for (const b of builds) for (const slot of SLOTS) assert.ok(fits(b.chassis, b[slot], FIN));
  // another chassis keeps what fits it and swaps the rest
  assert.deepEqual(fitParts({ chassis: 'fin_car', wheels: 'vortex_blades', reactor: 'hex_drive', wing: 'active_canards' }, FIN), { chassis: 'fin_car', wheels: 'vortex_blades', reactor: 'fin_reactor', wing: 'fin_wing' });
  assert.deepEqual(fitParts({ chassis: 'interceptor_v8', wheels: 'fin_wheel', reactor: 'fin_reactor', wing: 'fin_wing' }, FIN), { chassis: 'interceptor_v8', wheels: 'fin_wheel', reactor: 'fin_reactor', wing: 'active_canards' });
  assert.deepEqual(fitParts({ chassis: 'nope', wing: 'fin_wing' }, FIN), { chassis: 'nope', wing: 'fin_wing' }, 'an unknown chassis changes nothing');
  // a stored build: a part that does not fit gives way; where a car takes only its own part, that part comes with the car
  const stored = { parts: { chassis: 'fin_car', wheels: 'vortex_blades', reactor: 'hex_drive', wing: 'swan_neck_wing' }, liveryId: 'graphite', glowId: 'ice' };
  assert.deepEqual(sanitizeLoadout(stored, () => true, FIN).parts, { chassis: 'fin_car', wheels: 'vortex_blades', reactor: 'fin_reactor', wing: 'fin_wing' });
  assert.deepEqual(sanitizeLoadout(stored, (kind, id) => id === 'fin_car', FIN).parts, { chassis: 'fin_car', wheels: 'hybrid_tread', reactor: 'fin_reactor', wing: 'fin_wing' });
  assert.deepEqual(sanitizeLoadout({ ...stored, parts: { ...stored.parts, chassis: 'basilisk_xp', wing: 'fin_wing' } }, () => true, FIN).parts, { chassis: 'basilisk_xp', wheels: 'vortex_blades', reactor: 'hex_drive', wing: 'active_canards' });
  // the bars of a card: fitting the fin car swaps reactor and wing with it
  assert.ok(partEffects(DEFAULT_PARTS, 'fin_car', base, statRanges(base, FIN), 9, FIN).some((e) => e.label === 'Air control'), 'the default wing goes, and its air control with it');
});

test('fit: rivals drive only builds that fit, still seven different ones, and today\'s grids are untouched', () => {
  for (let n = 0; n < 400; n++) {
    const args = { seed: 77 + n * 7919, raceSeed: n % 17, table: FIN }, g = rivalLoadouts(args), keys = g.map((l) => keyOf(l.parts));
    for (const l of g) for (const slot of SLOTS) assert.ok(fits(l.parts.chassis, l.parts[slot], FIN), `race ${n}: ${keyOf(l.parts)}`);
    assert.equal(new Set(keys).size, 7, `race ${n}: distinct builds`); assert.ok(!keys.includes(keyOf(DEFAULT_PARTS)), `race ${n}: no copy of the player's build`);
    assert.deepEqual(rivalLoadouts(args), g);
  }
  assert.ok([0, 1, 2, 3, 4].some((n) => rivalLoadouts({ seed: 77 + n * 7919, raceSeed: n, table: FIN }).some((l) => l.parts.chassis === 'fin_car')), 'the restricted car is on the grids');
});

// ------------------------------------------------------------------------------------------------ garageStats.js
test('the figures come from the solver: grip of the default car 30.345 m/s^2 on the level, 24.48 on a wall', () => {
  near(gripAt(base), 30.345, 1e-9); near(gripAt(base, 0), 24.48, 1e-9);
  near(sprintTime(base, 200 / 3.6), 2.40916, 1e-5);
  assert.equal(STATS.length, 10); assert.equal(TRAITS.length, 13);
  assert.equal(new Set(STATS.map((s) => s.id)).size, 10);
  for (const st of STATS) assert.ok(st.better === 1 || st.better === -1, st.id);
  for (const id of PART_IDS) assert.ok(typeof PART_TEXT[id] === 'string' && PART_TEXT[id].length > 40 && PART_TEXT[id].length < 200, id);
  assert.deepEqual(Object.keys(SLOT_LABEL), SLOTS);
});

test('the default build: 362 km/h, 3.12 g, drift boost in 1.82 s, 6.25 s of Overdrive', () => {
  const d = deriveStats(resolveSpec(DEFAULT_PARTS, base));
  near(d.topSpeed, 361.8, 1e-9); near(d.overdrive, 426.924, 1e-9); near(d.sprint, 2.40579, 1e-5); near(d.grip, 3.12420, 1e-5);
  near(d.gripFast, 3.12420, 1e-5); near(d.gripWall, 2.52037, 1e-5); near(d.driftCharge, 1.81818, 1e-5); near(d.overdriveTime, 6.25, 1e-12);
  near(d.recharge, 3.375, 1e-12); near(d.air, 140, 1e-9);
  assert.equal(gripCharacter(resolveSpec(DEFAULT_PARTS, base)).id, 'balanced');
  assert.equal(gripCharacter(resolveSpec(FAST, base)).id, 'magnet');
});

test('stat ranges over the 325 builds, and bars that run from the floor at the worst build to 1 at the best', () => {
  const R = statRanges(base);
  const want = { topSpeed: [345.708, 372.69], overdrive: [407.9354, 443.011], sprint: [2.2555, 2.4768], grip: [3.0414, 3.749], gripFast: [2.7373, 3.8296],
    gripWall: [2.321, 4.18], driftCharge: [1.4815, 2.3529], overdriveTime: [4.3478, 8.4375], recharge: [2.5, 3.375], air: [85, 140] };
  for (const st of STATS) { near(R[st.id][0], want[st.id][0], 1e-4, `${st.id} worst or lowest`); near(R[st.id][1], want[st.id][1], 1e-4, `${st.id} highest`); }
  assert.equal(BAR_FLOOR, 0.14);
  const top = STATS.find((s) => s.id === 'topSpeed'), sprint = STATS.find((s) => s.id === 'sprint');
  assert.equal(barLength(top, R.topSpeed[0], R), BAR_FLOOR); assert.equal(barLength(top, R.topSpeed[1], R), 1);
  assert.equal(barLength(sprint, R.sprint[0], R), 1, 'a shorter sprint is a longer bar'); assert.equal(barLength(sprint, R.sprint[1], R), BAR_FLOOR);
  assert.equal(barLength(top, 9999, R), 1); assert.equal(barLength(top, 0, R), BAR_FLOOR);
});

test('compareStats: hovering the Swan-Neck Wing on the default build', () => {
  const R = statRanges(base), a = resolveSpec(DEFAULT_PARTS, base), b = resolveSpec({ ...DEFAULT_PARTS, wing: 'swan_neck_wing' }, base);
  const rows = Object.fromEntries(compareStats(a, b, R).map((r) => [r.id, r]));
  assert.deepEqual([rows.topSpeed.text, rows.topSpeed.deltaText, rows.topSpeed.verdict], ['351', '−11', -1]);
  assert.deepEqual([rows.grip.text, rows.grip.deltaText, rows.grip.verdict], ['3.48', '+0.35', 1]);
  assert.deepEqual([rows.sprint.text, rows.sprint.deltaText, rows.sprint.verdict], ['2.43', '+0.02', -1], 'a longer sprint is worse');
  assert.deepEqual([rows.air.text, rows.air.deltaText, rows.air.verdict], ['100', '−40', -1]);
  assert.deepEqual([rows.recharge.deltaText, rows.recharge.verdict, rows.recharge.from, rows.recharge.to], ['', 0, 1, 1]);
  near(rows.topSpeed.from, 0.6529, 5e-4); near(rows.topSpeed.to, 0.3070, 5e-4); near(rows.grip.from, 0.2406, 5e-4); near(rows.grip.to, 0.6694, 5e-4);
  // no candidate: the equipped build against itself changes nothing
  for (const r of compareStats(a, a, R)) { assert.equal(r.verdict, 0); assert.equal(r.deltaText, ''); assert.equal(r.from, r.to); }
});

test('traits list what the bars do not show, the grip character first', () => {
  assert.deepEqual(traits(resolveSpec(DEFAULT_PARTS, base)).map((t) => [t.label, t.text, t.verdict]),
    [['Balanced grip', '', 0], ['Limp Mode', '1.6 s', 1], ['Drift rotation', '+35%', 1], ['Landing window', '+15%', 1], ['Flow gain', '+15%', 1]]);
  assert.deepEqual(traits(resolveSpec(FAST, base)).map((t) => [t.label, t.text, t.verdict]),
    [['Magnet-led grip', '', 0], ['Mass', '984 kg', 0], ['Capacitor', '−20%', -1], ['Limp Mode', '2.8 s', -1], ['Landing boost', '+40%', 1]]);
  assert.deepEqual(traits(base).map((t) => t.id), ['gripCharacter']);
  for (const t of traits(resolveSpec(FAST, base))) assert.ok(typeof t.note === 'string' && t.note.length > 10);
});

test('partEffects: the four largest changes a part would make to the equipped build', () => {
  const R = statRanges(base), fx = (id) => partEffects(DEFAULT_PARTS, id, base, R).map((e) => `${e.label} ${e.text}`.trim() + (e.verdict > 0 ? ' (good)' : e.verdict < 0 ? ' (bad)' : ''));
  assert.deepEqual(fx('swan_neck_wing'), ['Air control −40% (bad)', 'Cornering grip +0.35 g (good)', 'Landing boost +40% (good)', 'Top speed −11 km/h (bad)']);
  assert.deepEqual(fx('obsidian_r'), ['0 to 200 km/h +0.05 s (bad)', 'Overdrive time +0.6 s (good)', 'Capacitor +10% (good)', 'Cornering grip +0.06 g (good)']);
  assert.deepEqual(fx('delta_burners'), ['Recharge −0.88 /s (bad)', '0 to 200 km/h −0.08 s (good)', 'Limp Mode +31% (bad)', 'Top speed −5 km/h (bad)']);
  assert.deepEqual(fx('argent_lt'), ['Drafting recharge +120% (good)', 'Recharge −0.88 /s (bad)', 'Air control −55% (bad)', 'Limp Mode +54% (bad)'], 'the silver car brings its reactor and tail: the card shows the whole change');
  assert.deepEqual(fx('riptide_rs'), ['0 to 200 km/h −0.07 s (good)', 'Overdrive time −0.6 s (bad)', 'Drift rotation +10% (good)', 'Mass −10%']);
  assert.deepEqual(fx('drift_forged'), ['Drift boost charge −0.34 s (good)', 'High-speed grip −0.39 g (bad)', 'Tyre-led grip', 'Drift angle +20%']);
  assert.deepEqual(fx('basilisk_xp'), ['Overdrive time −1.3 s (bad)', 'Capacitor −20% (bad)', 'Mass −18%', 'Cornering grip +0.09 g (good)']);
  assert.deepEqual(fx('vortex_blades'), ['Drift boost charge +0.53 s (bad)', 'Wall and banking grip +1.04 g (good)', 'Magnet-led grip', 'Cornering grip +0.13 g (good)']);
  assert.deepEqual(fx('hex_drive'), ['Recharge −0.88 /s (bad)', 'Limp Mode +54% (bad)', 'Overdrive speed +16 km/h (good)', 'Overdrive time −0.8 s (bad)']);
  for (const id of Object.values(DEFAULT_PARTS)) assert.deepEqual(fx(id), [], `${id} is fitted: nothing to show`);
  assert.deepEqual(partEffects(DEFAULT_PARTS, 'nope', base, R), []);
  assert.equal(partEffects(DEFAULT_PARTS, 'swan_neck_wing', base, R, 2).length, 2);
});
