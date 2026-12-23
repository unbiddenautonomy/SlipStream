// The garage's pure modules: part table and resolver, liveries and loadouts, the figures of the performance panel
// (Stage 3 prompt sections 6.1 to 6.3; anchors measured with the reference run-garage.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createVehicleSpec, validateVehicleSpec, createPartLoadoutHooks, DEFAULT_CAR_SPEC, VEHICLE_SPEC_RANGES, VEHICLE_SPEC_OPTIONAL_RANGES,
} from '../../src/contracts.js';
import { SLOTS, PARTS, PART_IDS, AERO_BALANCE, DEFAULT_PARTS, sanitizeKit, partsOf, resolveSpec, allBuilds, fastestTopSpeed } from '../../src/garage/carParts.js';
import {
  LIVERIES, LIVERY_IDS, GLOWS, GLOW_IDS, PAINT, DEFAULT_LOADOUT, STARTER, liveryOf, glowOf, sanitizeLoadout, sameLoadout,
  toStored, fromStored, rivalLoadouts, DEFAULT_LOOK,
} from '../../src/garage/loadouts.js';
import {
  STATS, TRAITS, BAR_FLOOR, PART_TEXT, SLOT_LABEL, gripAt, sprintTime, deriveStats, statRanges, barLength, compareStats, traits,
  partEffects, gripCharacter,
} from '../../src/garage/garageStats.js';

const base = createVehicleSpec();
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} (expected ${b})`);
const keyOf = (parts) => SLOTS.map((s) => parts[s]).join('|');
const FAST = { chassis: 'dart_mk1', wheels: 'mag_claws', reactor: 'overdrive_turbine', wing: 'low_drag_fin' };

// ------------------------------------------------------------------------------------------------ carParts.js
test('the catalog: four slots of three parts, 81 builds in a fixed order, frozen', () => {
  assert.deepEqual(SLOTS, ['chassis', 'wheels', 'reactor', 'wing']);
  assert.equal(PART_IDS.length, 12);
  for (const slot of SLOTS) assert.equal(partsOf(slot).length, 3, slot);
  assert.deepEqual(partsOf('wing'), ['low_drag_fin', 'tri_wing_downforce', 'active_canards']);
  for (const slot of SLOTS) assert.equal(PARTS[DEFAULT_PARTS[slot]].slot, slot);
  const builds = allBuilds();
  assert.equal(builds.length, 81);
  assert.equal(new Set(builds.map(keyOf)).size, 81);
  assert.equal(keyOf(builds[0]), 'dart_mk1|drift_slicks|overdrive_turbine|low_drag_fin');
  assert.equal(keyOf(builds[80]), 'titan_rig|hybrid_tread|slipstream_siphon|active_canards');
  assert.ok(Object.isFrozen(PARTS) && Object.isFrozen(SLOTS) && Object.isFrozen(DEFAULT_PARTS));
  assert.deepEqual(Object.keys(AERO_BALANCE), partsOf('wing'));
  const fields = new Set([...Object.keys(VEHICLE_SPEC_RANGES), ...Object.keys(VEHICLE_SPEC_OPTIONAL_RANGES)]);
  for (const id of PART_IDS) for (const k of [...Object.keys(PARTS[id].mul || {}), ...Object.keys(PARTS[id].set || {})]) assert.ok(fields.has(k), `${id}: ${k} is a spec field`);
});

test('resolveSpec: factors of all slots multiply, set values win, the result is clamped, the base is never written', () => {
  const s = resolveSpec(FAST, base);
  near(s.topSpeed, 100 * 1.015 * 1.025, 1e-9, 'top speed');
  near(s.lateralGrip, 1.03 * 1.16, 1e-12, 'lateral grip');
  assert.equal(s.surfaceGripFactor, 0.30);
  near(s.mass, 984, 1e-9); near(s.capacitorMax, 80, 1e-9); near(s.magDownforce, 22.56, 1e-9); near(s.bankedGrip, 1.28, 1e-12);
  assert.equal(s.type, 'car');
  assert.notEqual(s, base);
  assert.deepEqual(base, createVehicleSpec(), 'the base is untouched');
  assert.equal(Object.isFrozen(resolveSpec(DEFAULT_PARTS, DEFAULT_CAR_SPEC)), false, 'a frozen base gives a fresh spec');
  // the contract's stock loadout, unknown ids and a part in the wrong slot contribute nothing
  assert.deepEqual(resolveSpec({}, base), base);
  assert.deepEqual(resolveSpec(createPartLoadoutHooks().getDefaultLoadout().parts, base), base);
  assert.deepEqual(resolveSpec({ chassis: 'mag_claws', wheels: 'nope', reactor: 'constructor', wing: '__proto__' }, base), base);
  // a factor that would leave the range stops at the limit
  const wild = { big: { slot: 'chassis', mul: { topSpeed: 5, mass: 0.01 } } };
  const w = resolveSpec({ chassis: 'big' }, base, wild);
  assert.equal(w.topSpeed, VEHICLE_SPEC_RANGES.topSpeed[1]); assert.equal(w.mass, VEHICLE_SPEC_RANGES.mass[0]);
});

test('all 81 builds resolve to valid specs strictly inside every range; the default build is the reference', () => {
  const R = { ...VEHICLE_SPEC_RANGES, ...VEHICLE_SPEC_OPTIONAL_RANGES };
  let top = 0;
  for (const parts of allBuilds()) {
    const s = resolveSpec(parts, base);
    assert.deepEqual(validateVehicleSpec(s), [], keyOf(parts));
    for (const k of Object.keys(R)) assert.ok(s[k] > R[k][0] && s[k] < R[k][1], `${keyOf(parts)}: ${k} = ${s[k]}`);
    top = Math.max(top, s.topSpeed);
  }
  near(top, 104.0375, 1e-9, 'fastest top speed');
  const d = resolveSpec(DEFAULT_PARTS, base);
  near(d.topSpeed, 100.5, 1e-9); near(d.lateralGrip, 1.01, 1e-12); near(d.passiveRecharge, 3.375, 1e-12); near(d.airPitchAuthority, 1.96, 1e-12);
});

// ------------------------------------------------------------------------------------------------ loadouts.js
test('fastestTopSpeed: the turbine with the low-drag fin, 104.0375 m/s on the default car', () => {
  near(fastestTopSpeed(base), 104.0375, 1e-9);
  near(fastestTopSpeed(createVehicleSpec({ topSpeed: 80 })), 0.8 * 104.0375, 1e-9);
  assert.equal(fastestTopSpeed(base), resolveSpec(FAST, base).topSpeed);
});

test('liveries and glow palettes: ten two-tone paints, six palettes', () => {
  assert.equal(LIVERY_IDS.length, 10); assert.equal(GLOW_IDS.length, 6);
  assert.deepEqual(PAINT, { metalness: 0.85, roughness: 0.22 });
  for (const id of LIVERY_IDS) { const l = liveryOf(id); assert.ok(Number.isInteger(l.primary) && Number.isInteger(l.secondary) && l.primary !== l.secondary, id); assert.equal(l.metalness, 0.85); assert.equal(l.roughness, 0.22); }
  assert.deepEqual(liveryOf('stock'), { ...LIVERIES.ceramic_white, ...PAINT });
  assert.equal(glowOf('stock'), GLOWS.ice.color); assert.equal(glowOf('ember'), 0xff5a3c);
  assert.deepEqual(STARTER, { part: Object.values(DEFAULT_PARTS), livery: ['ceramic_white', 'arctic_silver', 'emerald_green'], glow: ['ice'] });
});

/** A build as sanitizeLoadout returns it: with the default looks and body kit where the test names none. */
const full = (l) => ({ look: { ...DEFAULT_LOOK }, kit: sanitizeKit(null, l.parts.chassis), ...l });

test('sanitizeLoadout: a valid loadout from anything, locked items fall back to the starter set', () => {
  for (const raw of [undefined, null, 7, 'x', [], {}, { parts: null }, createPartLoadoutHooks().getDefaultLoadout()]) assert.deepEqual(sanitizeLoadout(raw), { ...DEFAULT_LOADOUT, parts: { ...DEFAULT_PARTS } });
  assert.deepEqual(sanitizeLoadout({ parts: { chassis: 'mag_claws', wheels: '__proto__', reactor: 'toString', wing: 'nope' }, liveryId: 'constructor', glowId: 7 }), { ...DEFAULT_LOADOUT, parts: { ...DEFAULT_PARTS } });
  const mine = { parts: { ...FAST }, liveryId: 'racing_red', glowId: 'ember' };
  const clean = sanitizeLoadout(mine);
  assert.deepEqual(clean, full(mine)); assert.notEqual(clean, mine); assert.notEqual(clean.parts, mine.parts);
  // everything locked: only the starter items survive, and those can never be locked
  assert.deepEqual(sanitizeLoadout(mine, () => false), full({ parts: { ...DEFAULT_PARTS }, liveryId: 'ceramic_white', glowId: 'ice' }));
  const seen = [];
  const some = sanitizeLoadout(mine, (kind, id) => { seen.push(kind); return id !== 'overdrive_turbine' && id !== 'racing_red'; });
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
});

test('rivalLoadouts: seven distinct builds and paints, deterministic in seed and raceSeed', () => {
  const grid = rivalLoadouts({ seed: 0x51c0ffee, raceSeed: 3 });
  assert.deepEqual(grid.map((l) => `${keyOf(l.parts)} ${l.liveryId} ${l.glowId}`), [
    'dart_mk1|mag_claws|overdrive_turbine|low_drag_fin midnight_violet ember',
    'interceptor_v8|hybrid_tread|slipstream_siphon|tri_wing_downforce graphite violet',
    'titan_rig|drift_slicks|capacitor_bank|active_canards british_green ion_blue',
    'dart_mk1|mag_claws|slipstream_siphon|active_canards cobalt_blue amber',
    'interceptor_v8|drift_slicks|overdrive_turbine|low_drag_fin sunset_orange lime',
    'titan_rig|hybrid_tread|capacitor_bank|tri_wing_downforce racing_red ice',
    'titan_rig|mag_claws|overdrive_turbine|active_canards pearl_white ember',
  ]);
  assert.deepEqual(rivalLoadouts({ seed: 0x51c0ffee, raceSeed: 3 }), grid);
  assert.notDeepEqual(rivalLoadouts({ seed: 0x51c0ffee, raceSeed: 4 }), grid);
  assert.notDeepEqual(rivalLoadouts({ seed: 0x51c0ffef, raceSeed: 3 }), grid);
  for (let n = 0; n < 200; n++) {
    const player = { ...DEFAULT_LOADOUT, parts: allBuilds()[n % 81], liveryId: LIVERY_IDS[n % 8] };
    const g = rivalLoadouts({ seed: 1000 + n, raceSeed: n % 5, player }), keys = g.map((l) => keyOf(l.parts));
    assert.equal(g.length, 7);
    assert.equal(new Set(keys).size, 7, `race ${n}: distinct builds`);
    assert.ok(!keys.includes(keyOf(player.parts)), `race ${n}: no copy of the player's build`);
    assert.equal(new Set([player.liveryId, ...g.map((l) => l.liveryId)]).size, 8, `race ${n}: eight paints`);
    for (const l of g) assert.deepEqual(sanitizeLoadout(l), l);
  }
});

test('rivalLoadouts: a shorter grid, and a restricted part pool still gives distinct builds', () => {
  const three = rivalLoadouts({ seed: 1, raceSeed: 1, count: 3 });
  assert.equal(three.length, 3);
  for (const slot of SLOTS) assert.equal(new Set(three.map((l) => l.parts[slot])).size, 3, `${slot}: each part once on a grid of three`);
  assert.deepEqual(rivalLoadouts({ seed: 1, raceSeed: 1, count: 0 }), []);
  const onlyDart = rivalLoadouts({ seed: 9, raceSeed: 2, allow: (kind, id) => kind !== 'part' || PARTS[id].slot !== 'chassis' || id === 'dart_mk1' });
  assert.ok(onlyDart.every((l) => l.parts.chassis === 'dart_mk1'));
  assert.equal(new Set(onlyDart.map((l) => keyOf(l.parts))).size, 7);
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
  assert.equal(gripCharacter(resolveSpec({ ...DEFAULT_PARTS, wheels: 'drift_slicks' }, base)).id, 'tyre');
});

test('stat ranges over the 81 builds, and bars that run from the floor at the worst build to 1 at the best', () => {
  const R = statRanges(base);
  const want = { topSpeed: [349.2, 374.535], overdrive: [412.056, 454.0862], sprint: [2.3837, 2.5589], grip: [2.973, 3.749], gripFast: [2.7433, 3.749],
    gripWall: [2.2914, 4.18], driftCharge: [1.4815, 2.3529], overdriveTime: [4.3478, 8.4375], recharge: [2.5, 3.375], air: [85, 140] };
  for (const st of STATS) { near(R[st.id][0], want[st.id][0], 1e-4, `${st.id} worst or lowest`); near(R[st.id][1], want[st.id][1], 1e-4, `${st.id} highest`); }
  assert.equal(BAR_FLOOR, 0.14);
  const top = STATS.find((s) => s.id === 'topSpeed'), sprint = STATS.find((s) => s.id === 'sprint');
  assert.equal(barLength(top, R.topSpeed[0], R), BAR_FLOOR); assert.equal(barLength(top, R.topSpeed[1], R), 1);
  assert.equal(barLength(sprint, R.sprint[0], R), 1, 'a shorter sprint is a longer bar'); assert.equal(barLength(sprint, R.sprint[1], R), BAR_FLOOR);
  assert.equal(barLength(top, 9999, R), 1); assert.equal(barLength(top, 0, R), BAR_FLOOR);
});

test('compareStats: hovering the Tri-Wing on the default build', () => {
  const R = statRanges(base), a = resolveSpec(DEFAULT_PARTS, base), b = resolveSpec({ ...DEFAULT_PARTS, wing: 'tri_wing_downforce' }, base);
  const rows = Object.fromEntries(compareStats(a, b, R).map((r) => [r.id, r]));
  assert.deepEqual([rows.topSpeed.text, rows.topSpeed.deltaText, rows.topSpeed.verdict], ['351', '−11', -1]);
  assert.deepEqual([rows.grip.text, rows.grip.deltaText, rows.grip.verdict], ['3.48', '+0.35', 1]);
  assert.deepEqual([rows.sprint.text, rows.sprint.deltaText, rows.sprint.verdict], ['2.43', '+0.02', -1], 'a longer sprint is worse');
  assert.deepEqual([rows.air.text, rows.air.deltaText, rows.air.verdict], ['100', '−40', -1]);
  assert.deepEqual([rows.recharge.deltaText, rows.recharge.verdict, rows.recharge.from, rows.recharge.to], ['', 0, 1, 1]);
  near(rows.topSpeed.from, 0.568, 5e-4); near(rows.topSpeed.to, 0.199, 5e-4); near(rows.grip.from, 0.308, 5e-4); near(rows.grip.to, 0.699, 5e-4);
  // no candidate: the equipped build against itself changes nothing
  for (const r of compareStats(a, a, R)) { assert.equal(r.verdict, 0); assert.equal(r.deltaText, ''); assert.equal(r.from, r.to); }
});

test('traits list what the bars do not show, the grip character first', () => {
  assert.deepEqual(traits(resolveSpec(DEFAULT_PARTS, base)).map((t) => [t.label, t.text, t.verdict]),
    [['Balanced grip', '', 0], ['Limp Mode', '1.6 s', 1], ['Drift rotation', '+35%', 1], ['Landing window', '+15%', 1], ['Flow gain', '+15%', 1]]);
  assert.deepEqual(traits(resolveSpec(FAST, base)).map((t) => [t.label, t.text, t.verdict]),
    [['Magnet-led grip', '', 0], ['Mass', '984 kg', 0], ['Capacitor', '−20%', -1], ['Limp Mode', '2.8 s', -1], ['Coasting drag', '−15%', 1]]);
  assert.deepEqual(traits(base).map((t) => t.id), ['gripCharacter']);
  for (const t of traits(resolveSpec(FAST, base))) assert.ok(typeof t.note === 'string' && t.note.length > 10);
});

test('partEffects: the four largest changes a part would make to the equipped build', () => {
  const R = statRanges(base), fx = (id) => partEffects(DEFAULT_PARTS, id, base, R).map((e) => `${e.label} ${e.text}`.trim() + (e.verdict > 0 ? ' (good)' : e.verdict < 0 ? ' (bad)' : ''));
  assert.deepEqual(fx('tri_wing_downforce'), ['Air control −40% (bad)', 'Cornering grip +0.35 g (good)', 'Top speed −11 km/h (bad)', 'Landing boost +40% (good)']);
  assert.deepEqual(fx('titan_rig'), ['0 to 200 km/h +0.13 s (bad)', 'Overdrive time +2.2 s (good)', 'Wall scrape drain −40% (good)', 'Capacitor +35% (good)']);
  assert.deepEqual(fx('mag_claws'), ['Drift boost charge +0.53 s (bad)', 'Wall and banking grip +1.04 g (good)', 'Magnet-led grip', 'Cornering grip +0.13 g (good)']);
  assert.deepEqual(fx('slipstream_siphon'), ['Drafting recharge +120% (good)', 'Recharge −0.88 /s (bad)', 'Limp Mode +54% (bad)', 'Pad recharge +20% (good)']);
  for (const id of Object.values(DEFAULT_PARTS)) assert.deepEqual(fx(id), [], `${id} is fitted: nothing to show`);
  assert.deepEqual(partEffects(DEFAULT_PARTS, 'nope', base, R), []);
  assert.equal(partEffects(DEFAULT_PARTS, 'low_drag_fin', base, R, 2).length, 2);
});
