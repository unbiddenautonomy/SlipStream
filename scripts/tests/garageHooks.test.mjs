// garageHooks.js: the PartLoadoutHooks implementation, the fitted build and its storage, the two kits (Stage 3 prompt
// section 6.13). Runs without a DOM and without WebGL: the models are built, never drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STORAGE_KEYS, CONTRACT_VERSION, KEYMAP, DEFAULT_CAR_SPEC, VEHICLE_SPEC_OPTIONAL_RANGES, createVehicleSpec, validateVehicleSpec,
  createPartLoadoutHooks, createStageHooks,
} from '../../src/contracts.js';
import { createStorage } from '../../src/engine/storage.js';
import { allBuilds, DEFAULT_PARTS, sanitizeKit } from '../../src/garage/carParts.js';
import { DEFAULT_LOADOUT, DEFAULT_LOOK, LIVERIES, GLOWS, sameLoadout } from '../../src/garage/loadouts.js';
import { createGarageHooks, kitLevel } from '../../src/garage/garageHooks.js';
import { DEFAULT_JET_LOADOUT, isJetLoadout } from '../../src/garage/jetLoadouts.js';
import { adoptTestWheel } from '../lib/testParts.mjs';

adoptTestWheel();      // gives the builds with the green car's wheels a shape of their own (see testParts.mjs)

function fakeLocalStorage() {
  const m = new Map();
  return { map: m, writes: 0, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem(k, v) { this.writes++; m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
/** A garage on a fresh fake storage. `calls` collects onLoadoutChanged. The storage's own probe write is not counted. */
function rig(opts = {}) {
  const ls = opts.ls || fakeLocalStorage(), storage = createStorage(ls), calls = [];
  const garage = createGarageHooks({ storage, onLoadoutChanged: (spec, loadout) => calls.push({ spec, loadout }), ...opts.deps });
  return { ls, storage, calls, garage, hooks: garage.hooks, writes0: ls.writes };
}
const FAST = { parts: { chassis: 'basilisk_xp', wheels: 'vortex_blades', reactor: 'hex_drive', wing: 'swan_neck_wing' }, liveryId: 'racing_red', glowId: 'amber' };      // the green prototype with its own parts
const request = (role, quality, loadout = DEFAULT_LOADOUT, more = {}) => ({ vehicleType: 'car', role, body: 0xffffff, glow: 0x4ad8ff, loadout, quality, ...more });
const stored = (r) => JSON.parse(r.ls.map.get(STORAGE_KEYS.garage));

/** A build as the garage returns it: with the default looks and body kit where the test names none. */
const full = (l) => ({ look: { ...DEFAULT_LOOK }, kit: sanitizeKit(null, l.parts.chassis), ...l });

test('contract set 4: version 3, the garage key and storage key, three new hook members with stock defaults', () => {
  assert.equal(CONTRACT_VERSION, 10);
  assert.deepEqual(KEYMAP.garage, ['KeyB']);
  const used = Object.entries(KEYMAP).filter(([name]) => name !== 'garage').flatMap(([, codes]) => codes);
  assert.ok(!used.includes('KeyB') && !used.includes('KeyT'), 'KeyB and KeyT are bound to nothing else');
  assert.equal(STORAGE_KEYS.garage, 'slipstream.v1.garage');
  assert.equal(new Set(Object.values(STORAGE_KEYS)).size, Object.keys(STORAGE_KEYS).length, 'storage keys are distinct');
  const stock = createPartLoadoutHooks(), base = createVehicleSpec();
  assert.equal(stock.onLoadoutChanged(base, stock.getDefaultLoadout()), undefined);
  assert.deepEqual(stock.rivalLoadouts({ seed: 1, raceSeed: 1, count: 7, player: stock.getDefaultLoadout() }), []);
  assert.equal(stock.fastestTopSpeed(base), base.topSpeed);
  assert.equal(stock.createShipModel, null);
  assert.equal(createStageHooks().parts.fastestTopSpeed(base), 100, 'a game without the garage races at the Stage 1 design speed');
  const mine = createPartLoadoutHooks({ fastestTopSpeed: () => 7 });
  assert.equal(mine.fastestTopSpeed(base), 7);
});

test('a fresh garage holds the default build and writes nothing; the build is frozen', () => {
  const r = rig();
  assert.deepEqual(r.garage.getLoadout(), DEFAULT_LOADOUT);
  assert.equal(r.hooks.getDefaultLoadout(), r.garage.getLoadout());
  assert.equal(r.ls.map.has(STORAGE_KEYS.garage), false);
  assert.equal(r.ls.writes, r.writes0);
  assert.ok(Object.isFrozen(r.garage.getLoadout()) && Object.isFrozen(r.garage.getLoadout().parts));
  assert.equal(r.calls.length, 0);
});

test('setLoadout: sanitized, stored as { v: 1, loadout }, announced once with the resolved spec; the same build again does nothing', () => {
  const r = rig();
  const fitted = r.garage.setLoadout({ ...FAST, glowId: 'no_such_glow', extra: 1 });
  assert.deepEqual(fitted, full({ ...FAST, glowId: 'ice' }));
  assert.equal(r.garage.getLoadout(), fitted);
  assert.ok(Object.isFrozen(fitted) && Object.isFrozen(fitted.parts));
  assert.deepEqual(stored(r), { v: 1, loadout: full({ ...FAST, glowId: 'ice' }) });
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].loadout, fitted);
  assert.deepEqual(validateVehicleSpec(r.calls[0].spec), []);
  assert.ok(Math.abs(r.calls[0].spec.topSpeed - 100 * 1.015 * 0.97) < 1e-9);
  const writes = r.ls.writes;
  assert.equal(r.garage.setLoadout({ ...FAST, glowId: 'ice' }), fitted, 'an equal build returns the fitted object');
  assert.equal(r.ls.writes, writes);
  assert.equal(r.calls.length, 1);
  // the argument is never kept or written
  const mine = { parts: { ...FAST.parts }, liveryId: 'graphite', glowId: 'lime' };
  const next = r.garage.setLoadout(mine);
  assert.notEqual(next, mine); assert.notEqual(next.parts, mine.parts);
  mine.parts.chassis = 'interceptor_v8';
  assert.equal(r.garage.getLoadout().parts.chassis, 'basilisk_xp');
});

test('the fitted build survives a reload; a damaged or foreign stored value gives the default', () => {
  const r = rig();
  r.garage.setLoadout(FAST);
  const again = rig({ ls: r.ls });
  assert.deepEqual(again.garage.getLoadout(), full(FAST));
  assert.equal(again.calls.length, 0, 'loading announces nothing');
  for (const text of ['{not json', '{"v":2,"loadout":{}}', '{"v":1}', '{"v":1,"loadout":7}', '{"v":1,"loadout":{"parts":{"chassis":"wing"},"liveryId":3}}']) {
    const ls = fakeLocalStorage(); ls.map.set(STORAGE_KEYS.garage, text);
    assert.deepEqual(rig({ ls }).garage.getLoadout(), DEFAULT_LOADOUT, text);
  }
  const ls = fakeLocalStorage(); ls.map.set(STORAGE_KEYS.garage, JSON.stringify({ v: 1, loadout: { parts: { chassis: 'basilisk_xp', wheels: 'swan_neck_wing', reactor: 'overdrive_turbine' }, liveryId: 'graphite', glowId: 'violet' } }));
  assert.deepEqual(rig({ ls }).garage.getLoadout(), full({ parts: { ...DEFAULT_PARTS, chassis: 'basilisk_xp' }, liveryId: 'graphite', glowId: 'violet' }), 'a part in the wrong slot and a retired part fall back alone');
});

test('unlocks: a locked item is replaced by the starter of its slot, at load and when fitting; starters are never locked', () => {
  const locked = new Set(['vortex_blades', 'racing_red', 'amber']), asked = [];
  const isUnlocked = (kind, id) => { asked.push(kind); return !locked.has(id); };
  const ls = fakeLocalStorage(); ls.map.set(STORAGE_KEYS.garage, JSON.stringify({ v: 1, loadout: FAST }));
  const r = rig({ ls, deps: { isUnlocked } });
  assert.deepEqual(r.garage.getLoadout(), full({ parts: { ...FAST.parts, wheels: 'hybrid_tread' }, liveryId: 'ceramic_white', glowId: 'ice' }));
  assert.deepEqual([...new Set(asked)].sort(), ['glow', 'livery', 'part']);
  const fitted = r.garage.setLoadout({ parts: { ...DEFAULT_PARTS, wheels: 'vortex_blades', wing: 'swan_neck_wing' }, liveryId: 'cobalt_blue', glowId: 'amber' });
  assert.deepEqual(fitted, full({ parts: { ...DEFAULT_PARTS, wing: 'swan_neck_wing' }, liveryId: 'cobalt_blue', glowId: 'ice' }));
  // everything locked: the default build is still fitted, because starters are not asked about
  const none = rig({ deps: { isUnlocked: () => false } });
  assert.deepEqual(none.garage.setLoadout(FAST), full({ parts: { ...DEFAULT_PARTS }, liveryId: 'ceramic_white', glowId: 'ice' }), 'the starter parts and paint; FAST names no look, so it keeps the plain one');
  // rivals and models are not checked against the player's unlocks
  const model = r.hooks.createShipModel(request('rival', 'LOW', FAST));
  assert.equal(model.info.triangles, r.hooks.createShipModel(request('rival', 'LOW', { ...DEFAULT_LOADOUT, parts: FAST.parts })).info.triangles);
  assert.notEqual(model.info.triangles, r.hooks.createShipModel(request('rival', 'LOW', { ...FAST, parts: { ...FAST.parts, wheels: 'hybrid_tread' } })).info.triangles, 'the locked wheels were built for the rival');
});

test('reset: back to the default build, stored and announced', () => {
  const r = rig();
  r.garage.setLoadout(FAST);
  assert.deepEqual(r.garage.reset(), DEFAULT_LOADOUT);
  assert.deepEqual(stored(r).loadout, JSON.parse(JSON.stringify(DEFAULT_LOADOUT)));
  assert.equal(r.calls.length, 2);
  assert.equal(r.garage.reset(), r.garage.getLoadout());
  assert.equal(r.calls.length, 2);
});

test('resolveVehicleSpec: the stock loadout gives the Stage 1 car, every build a valid spec, a jet passes through', () => {
  const { hooks } = rig(), base = createVehicleSpec(), before = JSON.stringify(base);
  const stock = createPartLoadoutHooks().getDefaultLoadout();
  assert.deepEqual(hooks.resolveVehicleSpec(stock, base), base);
  assert.notEqual(hooks.resolveVehicleSpec(stock, base), base, 'always a new object');
  assert.deepEqual(hooks.resolveVehicleSpec(null, base), base);
  assert.deepEqual(hooks.resolveVehicleSpec({}, base), base);
  // a base without the optional fields is completed, not broken
  const bare = { ...base }; for (const k of Object.keys(VEHICLE_SPEC_OPTIONAL_RANGES)) delete bare[k];
  assert.deepEqual(hooks.resolveVehicleSpec(stock, bare), base);
  assert.deepEqual(hooks.resolveVehicleSpec(FAST, bare), hooks.resolveVehicleSpec(FAST, base));
  for (const parts of allBuilds()) assert.deepEqual(validateVehicleSpec(hooks.resolveVehicleSpec({ parts }, base)), [], JSON.stringify(parts));
  assert.equal(JSON.stringify(base), before, 'the base is never written');
  assert.equal(base.topSpeed, DEFAULT_CAR_SPEC.topSpeed);
  const jet = { ...base, type: 'jet' }, out = hooks.resolveVehicleSpec(FAST, jet);
  assert.deepEqual(out, jet); assert.notEqual(out, jet);
});

test('describeLivery: the paint and the glow palette of the build; anything else gives the defaults', () => {
  const { hooks } = rig();
  assert.deepEqual(hooks.describeLivery(FAST), { body: LIVERIES.racing_red.primary, glow: GLOWS.amber.color, trail: GLOWS.amber.color });
  assert.equal(hooks.describeLivery({ ...FAST, look: { trail: 'lime' } }).trail, GLOWS.lime.color, 'a trail colour of its own');
  const def = { body: LIVERIES.ceramic_white.primary, glow: GLOWS.ice.color, trail: GLOWS.ice.color };
  assert.deepEqual(hooks.describeLivery(createPartLoadoutHooks().getDefaultLoadout()), def);
  assert.deepEqual(hooks.describeLivery(null), def);
});

test('fastestTopSpeed and rivalLoadouts: one design speed for every grid, rival builds fixed by track and race', () => {
  const { hooks, garage } = rig(), base = createVehicleSpec();
  assert.ok(Math.abs(hooks.fastestTopSpeed(base) - 104.0375) < 1e-9);
  const bare = { ...base }; for (const k of Object.keys(VEHICLE_SPEC_OPTIONAL_RANGES)) delete bare[k];
  assert.equal(hooks.fastestTopSpeed(bare), hooks.fastestTopSpeed(base));
  const ask = (raceSeed, player = garage.getLoadout(), count = 7) => hooks.rivalLoadouts({ seed: 4242, raceSeed, count, player });
  const a = ask(1);
  assert.equal(a.length, 7);
  assert.deepEqual(ask(1), a);
  assert.notDeepEqual(ask(2), a);
  assert.equal(new Set(a.map((l) => l.liveryId)).size, 7);
  for (const l of a) { assert.notEqual(l.liveryId, garage.getLoadout().liveryId); assert.ok(!sameLoadout({ ...l, liveryId: 'x', glowId: 'y' }, { ...garage.getLoadout(), liveryId: 'x', glowId: 'y' }), 'no rival drives the player\'s build'); }
  assert.equal(ask(1, undefined, 3).length, 3);
  // the contract's stock loadout as the player is sanitized, not rejected
  assert.equal(ask(1, createPartLoadoutHooks().getDefaultLoadout()).length, 7);
});

test('kitLevel: HIGH builds every car from the high kit, MEDIUM only the player, LOW none', () => {
  assert.deepEqual(['player', 'rival', 'ghost'].map((role) => kitLevel('HIGH', role)), ['high', 'high', 'high']);
  assert.deepEqual(['player', 'rival', 'ghost'].map((role) => kitLevel('MEDIUM', role)), ['high', 'low', 'low']);
  assert.deepEqual(['player', 'rival', 'ghost'].map((role) => kitLevel('LOW', role)), ['low', 'low', 'low']);
  assert.equal(kitLevel(undefined, 'player'), 'low');
});

test('createShipModel: a ShipModel of the build at the level of its role; the jet for a jet; no build gives the default car', () => {
  const { hooks, garage } = rig();
  const jet = hooks.createShipModel({ ...request('player', 'HIGH'), vehicleType: 'jet' }), jetLow = hooks.createShipModel({ ...request('rival', 'MEDIUM'), vehicleType: 'jet' });
  assert.equal(jet.flames.length, 2); assert.equal(jet.wheels.length, 0); assert.equal(typeof jet.update, 'function');
  assert.ok(jet.info.triangles > jetLow.info.triangles, 'a MEDIUM rival jet comes from the low kit');
  const jet2 = hooks.createShipModel({ ...request('rival', 'HIGH'), vehicleType: 'jet' });
  assert.equal(jet2.root.children[0].children[0].geometry, jet.root.children[0].children[0].geometry, 'two jets of a level share the kit\'s geometry');
  assert.equal(garage.jetKit('high'), garage.jetKit('high')); assert.notEqual(garage.jetKit('high'), garage.jetKit('low'));
  jet2.dispose();
  assert.equal(hooks.createShipModel({ ...request('player', 'HIGH'), vehicleType: 'hover' }), null);
  jet.dispose(); jetLow.dispose();
  const high = hooks.createShipModel(request('player', 'MEDIUM')), low = hooks.createShipModel(request('rival', 'MEDIUM'));
  assert.deepEqual(high.info, { triangles: 36984, meshes: 23 });
  assert.deepEqual(low.info, { triangles: 15542, meshes: 23 });
  for (const m of [high, low]) {
    assert.equal(m.wheels.length, 4);
    assert.equal(m.flames.length, 2);
    assert.deepEqual(m.glowMaterials, []);
    assert.equal(m.bodyMaterials.length, 1);
    assert.equal(typeof m.update, 'function'); assert.equal(typeof m.dispose, 'function');
    const [l, rgt] = m.anchors.trail;
    assert.deepEqual(l, [-rgt[0], rgt[1], rgt[2]]); assert.ok(rgt[0] > 0.5 && rgt[2] > 1.5, 'the trails leave from the rear corners');
    m.root.traverse((o) => { if (o.isMesh && !m.flames.includes(o)) assert.ok(o.geometry.index && o.geometry.attributes.aSurf, 'every lit mesh is an indexed, surface-tagged kit geometry'); });
  }
  const ghost = hooks.createShipModel(request('ghost', 'HIGH'));
  assert.equal(ghost.flames.length, 0); assert.deepEqual(ghost.bodyMaterials, []);
  assert.equal(ghost.root.children.length > 0, true);
  // no build: the default car, whatever the request's body colour says
  const none = hooks.createShipModel(request('rival', 'LOW', null));
  assert.deepEqual(none.info, low.info);
  // the build decides the shape
  assert.notDeepEqual(hooks.createShipModel(request('rival', 'LOW', FAST)).info, low.info);
  // the cars' own reflection map and its strength reach the material; without one the scene's environment is used
  const env = { isTexture: true }, lit = hooks.createShipModel(request('player', 'HIGH', DEFAULT_LOADOUT, { envMap: env, envMapIntensity: 0.7 }));
  assert.equal(lit.material.envMap, env); assert.equal(lit.material.envMapIntensity, 0.7);
  assert.equal(high.material.envMap, null); assert.equal(high.material.envMapIntensity, 1);
  assert.equal(garage.kit('high'), garage.kit('high'));
  assert.notEqual(garage.kit('high'), garage.kit('low'));
});

test('the jet build (contract set 11): fitted, stored under its own key, and what a jet model is drawn from', () => {
  const r = rig(), { hooks, garage } = r, jetOf = (loadout, more = {}) => hooks.createShipModel({ ...request('player', 'HIGH', loadout, more), vehicleType: 'jet', body: 0xff0000 });
  const paint = (m) => m.material.userData.car.uPaintA.value.getHex();
  // a fresh garage: the built-in jet in its own paint, nothing written
  assert.deepEqual(garage.getJetLoadout(), DEFAULT_JET_LOADOUT); assert.equal(hooks.getJetLoadout(), garage.getJetLoadout());
  assert.ok(isJetLoadout(garage.getJetLoadout()) && Object.isFrozen(garage.getJetLoadout()) && Object.isFrozen(garage.getJetLoadout().parts));
  assert.equal(r.ls.map.has(STORAGE_KEYS.jetGarage), false); assert.equal(r.ls.writes, r.writes0);
  // fitting: sanitized, stored once, nobody told (a jet part changes no spec); the car's build is not touched
  const mine = garage.setJetLoadout({ ...DEFAULT_JET_LOADOUT, liveryId: 'racing_red', glowId: 'amber', parts: { airframe: 'talon_vg', wings: 'nope' } });
  assert.equal(mine.liveryId, 'racing_red'); assert.deepEqual(mine.parts, DEFAULT_JET_LOADOUT.parts); assert.equal(garage.getJetLoadout(), mine);
  assert.deepEqual(JSON.parse(r.ls.map.get(STORAGE_KEYS.jetGarage)), { v: 1, loadout: { vehicle: 'jet', parts: { ...mine.parts }, liveryId: 'racing_red', glowId: 'amber', look: { ...mine.look }, kit: { ...mine.kit } } });
  assert.equal(r.calls.length, 0); assert.deepEqual(garage.getLoadout(), DEFAULT_LOADOUT); assert.equal(r.ls.map.has(STORAGE_KEYS.garage), false);
  const writes = r.ls.writes; assert.equal(garage.setJetLoadout({ ...mine }), mine); assert.equal(r.ls.writes, writes, 'the same build again writes nothing');
  // a second garage on the same storage finds it; a damaged record gives the default
  assert.deepEqual(rig({ ls: r.ls }).garage.getJetLoadout(), mine);
  const bad = fakeLocalStorage(); bad.setItem(STORAGE_KEYS.jetGarage, '{"v":99,"loadout":{"liveryId":"racing_red"}}');
  assert.deepEqual(rig({ ls: bad }).garage.getJetLoadout(), DEFAULT_JET_LOADOUT);
  // what a model is drawn in: a jet build's paint; without one (or with a car's build) the request's body colour
  const built = jetOf(mine), bare = jetOf(null), car = jetOf(FAST);
  assert.equal(paint(built), LIVERIES.racing_red.primary); assert.equal(paint(bare), 0xff0000); assert.equal(paint(car), 0xff0000);
  assert.deepEqual(built.info, bare.info, 'the same jet either way');
  // the rig asks a build for its colours: a jet build answers as a jet
  assert.deepEqual(hooks.describeLivery(mine), { body: LIVERIES.racing_red.primary, glow: GLOWS.amber.color, trail: GLOWS.amber.color });
  const other = Object.keys(GLOWS).find((id) => id !== 'amber');
  assert.equal(hooks.describeLivery({ ...mine, look: { ...mine.look, trail: other } }).trail, GLOWS[other].color);
  // rivals: deterministic, never in the player's paint; a car's build counts as no player
  const grid = hooks.rivalJetLoadouts({ seed: 7, raceSeed: 3, count: 7, player: mine });
  assert.equal(grid.length, 7); assert.ok(grid.every((l) => isJetLoadout(l) && l.liveryId !== 'racing_red'));
  assert.deepEqual(hooks.rivalJetLoadouts({ seed: 7, raceSeed: 3, count: 7, player: mine }), grid);
  assert.deepEqual(hooks.rivalJetLoadouts({ seed: 7, raceSeed: 3, count: 7, player: FAST }), hooks.rivalJetLoadouts({ seed: 7, raceSeed: 3, count: 7, player: null }));
  // models recycle their materials through the jet kit
  const kit = garage.jetKit('high'), geos = kit.stats().geometries;
  for (const m of [built, bare, car]) m.dispose();
  assert.equal(kit.stats().materials, 3 + 6, 'three lit materials and six flames wait in the kit');
  const again = jetOf(mine); assert.equal(kit.stats().geometries, geos); assert.equal(kit.stats().materials, 6); assert.equal(paint(again), LIVERIES.racing_red.primary);
  again.dispose();
  // reset: back to the built-in jet in its own paint
  assert.deepEqual(garage.resetJet(), DEFAULT_JET_LOADOUT); assert.deepEqual(JSON.parse(r.ls.map.get(STORAGE_KEYS.jetGarage)).loadout.liveryId, 'arctic_silver');
  garage.dispose();
});

test('models own no geometry and recycle their materials: a second grid builds nothing new', () => {
  const { hooks, garage } = rig();
  const grid = () => [request('player', 'HIGH', FAST), ...[1, 2, 3].map(() => request('rival', 'HIGH')), request('ghost', 'HIGH', FAST)].map((q) => hooks.createShipModel(q));
  const first = grid(), kit = garage.kit('high'), geos = kit.stats().geometries, flames = first.reduce((n, m) => n + m.flames.length, 0);
  assert.equal(kit.stats().materials, 0, 'every material is on a car');
  const litOf = (models) => models.filter((m) => m.bodyMaterials.length).map((m) => m.material);
  const lit1 = litOf(first);
  assert.equal(new Set(lit1).size, 4, 'one lit material per car');
  for (const m of first) m.dispose();
  for (const m of first) m.dispose();                                   // a second dispose hands nothing back twice
  assert.equal(flames, 8, 'two on each Gemini Core and on the Hex Drive, which stands in as one here; none on the ghost');
  assert.equal(kit.stats().materials, 4 + 1 + flames, 'four lit materials, the ghost material and the flames wait in the kit');
  const second = grid();
  assert.equal(kit.stats().geometries, geos, 'the same builds again: no new geometry');
  assert.equal(kit.stats().materials, 0);
  assert.deepEqual(new Set(litOf(second)), new Set(lit1), 'the same material objects, so their shader programs are still alive');
  // a recycled material shows its new car's paint and reflection map, not the old one's
  const paint = (m) => m.material.userData.car.uPaintA.value.getHex();
  assert.equal(paint(second[0]), LIVERIES.racing_red.primary);
  assert.equal(paint(second[1]), LIVERIES.ceramic_white.primary);
  for (const m of second) m.dispose();
  const env = { isTexture: true }, again = hooks.createShipModel(request('player', 'HIGH', { ...FAST, liveryId: 'cobalt_blue' }, { envMap: env }));
  assert.equal(paint(again), LIVERIES.cobalt_blue.primary); assert.equal(again.material.envMap, env);
  again.dispose();
  const plain = hooks.createShipModel(request('player', 'HIGH'));
  assert.equal(plain.material.envMap, null, 'a recycled material does not keep the last reflection map');
  // dispose frees the kits; a model disposed afterwards frees its materials itself and hands nothing back
  garage.dispose();
  plain.dispose();
  assert.equal(kit.stats().materials, 0);
  assert.notEqual(garage.kit('high'), kit, 'a new kit after dispose');
  garage.dispose();
});
