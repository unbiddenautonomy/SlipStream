// shipRig.js with builds (Stage 3 prompt section 6.14): which build, id and reflection capture every model request
// carries, the trail anchors, and what a new race costs. Runs without a DOM and without WebGL: models are built and
// posed, never drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStageHooks, createRaceConfig, createVehicleSpec, racerHeading } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { createRace } from '../../src/engine/race.js';
import { createStorage } from '../../src/engine/storage.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { prepFrames } from '../../src/render/roadProfile.js';
import { createShipRig, RIVAL_GLOWS } from '../../src/render/shipRig.js';
import { CAR_ENV } from '../../src/render/carEnv.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { GLOWS } from '../../src/garage/loadouts.js';
import { createGarageHooks } from '../../src/garage/garageHooks.js';
import { adoptTestWheel } from '../lib/testParts.mjs';

adoptTestWheel();      // gives the builds with the green car's wheels a shape of their own (see testParts.mjs)

const GHOST = 8;
const track = buildTrack(getRecipe('cyber_grid-novice-01')), prep = prepFrames(track);
const pose = (r) => ({ t: r.t, x: r.x, y: r.y, heading: racerHeading(r), pitch: r.pitch, roll: r.roll, suspension: r.suspension });
const viewOf = (race, more = {}) => ({ track, racers: race.racers.map(pose), ghost: null, hidePlayer: false, ...more });

// one garage for the whole file, on a fake storage: its kits build every part once
const mem = new Map();
const garage = createGarageHooks({ storage: createStorage({ getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); } }) });

/** Stage hooks with or without the garage, and a spy on createShipModel that keeps every request and every model. */
function setup({ garageHooks = true } = {}) {
  const hooks = garageHooks ? createStageHooks({ parts: garage.hooks }) : createStageHooks();
  const requests = [], models = [], real = hooks.parts.createShipModel;
  const spy = { ...hooks, parts: { ...hooks.parts, createShipModel: (rq) => { requests.push(rq); const model = real ? real(rq) : null; models.push(model); return model; } } };
  return { hooks: spy, requests, models };
}
/** The race main.js builds (prompt 6.15, raceConfigFor), never stepped: eight cars on the grid. */
function gridRace(hooks, raceSeed, { builds = true } = {}) {
  const base = createVehicleSpec(), loadout = hooks.parts.getDefaultLoadout();
  const rivals = hooks.parts.rivalLoadouts({ seed: track.recipe.seed, raceSeed, count: 7, player: loadout });
  const more = builds ? { rivalSpecs: rivals.map((l) => hooks.parts.resolveVehicleSpec(l, base)), loadouts: [loadout, ...rivals], designTopSpeed: hooks.parts.fastestTopSpeed(base) } : {};
  return createRace(track, createRaceConfig({ mode: 'speed', laps: 1, aiCount: 7, aiSkill: 0.6, raceSeed, playerSpec: hooks.parts.resolveVehicleSpec(loadout, base), ghostEnabled: false, ...more }));
}
const rigOf = (s, more = {}) => createShipRig({ track, prep, def: THEME_DEFS.cyber_grid, hooks: s.hooks, quality: 'HIGH', ...more });
const litOf = (models) => new Set(models.flatMap((mdl) => mdl.bodyMaterials));

test('shipRig: every request carries the racer\'s build from RaceConfig.loadouts, its id and the look\'s car capture', () => {
  const s = setup(), texture = { isTexture: true }, rig = rigOf(s, { carEnv: { texture } });
  const race = gridRace(s.hooks, 1);
  rig.update(race, viewOf(race), 0);
  assert.equal(s.requests.length, 8);
  assert.deepEqual(rig.counts, { built: 8, shown: 8, shadows: 8, drones: 0 });
  s.requests.forEach((rq, id) => {
    assert.equal(rq.role, id === 0 ? 'player' : 'rival', `role of ${id}`);
    assert.equal(rq.loadout, race.config.loadouts[id], `racer ${id} gets its own build object`);
    assert.equal(rq.racerId, id);
    assert.equal(rq.envMap, texture); assert.equal(rq.envMapIntensity, CAR_ENV.intensity);
    assert.equal(rq.vehicleType, 'car'); assert.equal(rq.quality, 'HIGH');
    if (id > 0) assert.equal(rq.glow, RIVAL_GLOWS[id - 1], 'a rival keeps its Stage 2 glow colour');
  });
  assert.equal(s.requests[0].glow, GLOWS[race.config.loadouts[0].glowId].color, 'the player\'s glow is its palette');
  assert.equal(new Set(race.config.loadouts.map((l) => JSON.stringify(l.parts))).size, 8, 'eight different builds on the grid');
  assert.equal(new Set(s.models.map((mdl) => mdl.info.triangles)).size > 1, true, 'and they are different cars');
  for (const mdl of s.models) { assert.equal(mdl.root.matrixAutoUpdate, false); assert.equal(mdl.bodyMaterials[0].envMap, texture); }
  rig.dispose();
});

test('shipRig: a race without loadouts shows the fitted build for the player and asks for no build for a rival', () => {
  const s = setup(), rig = rigOf(s);
  const race = gridRace(s.hooks, 1, { builds: false });
  assert.equal(race.config.loadouts, undefined);
  rig.update(race, viewOf(race), 0);
  assert.equal(s.requests[0].loadout, s.hooks.parts.getDefaultLoadout());
  for (let id = 1; id < 8; id++) assert.equal(s.requests[id].loadout, null);
  assert.equal(s.requests[0].envMap, null, 'no capture: the model uses scene.environment');
  rig.dispose();
});

test('shipRig: the ghost shows the build of its lap, else the player\'s build of this race, else none', () => {
  const lapBuild = Object.freeze({ parts: { chassis: 'basilisk_xp', wheels: 'vortex_blades', reactor: 'hex_drive', wing: 'swan_neck_wing' }, liveryId: 'graphite', glowId: 'ember' });
  for (const [name, ghostLoadout, builds, expected] of [
    ['lap', lapBuild, true, () => lapBuild],
    ['race', null, true, (race) => race.config.loadouts[0]],
    ['none', null, false, () => null],
  ]) {
    const s = setup(), rig = rigOf(s);
    const real = gridRace(s.hooks, 1, { builds });
    const state = { ...real.racers[0], isPlayer: false };
    const race = { ...real, ghost: { state, loadout: ghostLoadout, visible: true } };
    rig.update(race, viewOf(real, { ghost: pose(state) }), 0);
    const rq = s.requests.find((r) => r.role === 'ghost');
    assert.ok(rq, `${name}: a ghost model was asked for`);
    assert.equal(rq.loadout, expected(race), name);
    assert.equal(rq.racerId, GHOST);
    rig.dispose();
  }
});

test('shipRig: getTrail gives a shown garage model\'s two trail points and its glow; null for a hidden or a stock model', () => {
  const s = setup(), rig = rigOf(s);
  const race = gridRace(s.hooks, 1), view = viewOf(race);
  assert.equal(rig.getTrail(0), null, 'before the first update');
  rig.update(race, view, 0);
  for (let id = 0; id < 8; id++) {
    const t = rig.getTrail(id);
    assert.equal(t.anchors, s.models[id].anchors.trail); assert.equal(t.anchors.length, 2);
    assert.equal(t.glow, s.requests[id].glow);
  }
  assert.equal(rig.getTrail(3), rig.getTrail(5), 'one reused record');
  rig.setFirstPerson(true); rig.update(race, view, 0);
  assert.equal(rig.getTrail(0), null, 'the player\'s car is hidden in first person');
  assert.notEqual(rig.getTrail(1), null);
  assert.equal(rig.getTrail(GHOST), null); assert.equal(rig.getTrail(42), null);
  rig.dispose();

  const stock = setup({ garageHooks: false }), rig2 = rigOf(stock);
  const race2 = gridRace(stock.hooks, 1);
  rig2.update(race2, viewOf(race2), 0);
  assert.equal(stock.models.every((mdl) => mdl === null), true, 'stock hooks build no model: the rig falls back to its stock car');
  assert.deepEqual(rig2.counts, { built: 8, shown: 8, shadows: 8, drones: 0 });
  assert.equal(rig2.getTrail(0), null, 'the stock car has no anchors: no trails');
  rig2.dispose();
});

test('shipRig: a new race object rebuilds every model, the same one none; the kit builds nothing twice and its materials go round', () => {
  const s = setup(), rig = rigOf(s), kit = garage.kit('high');
  const a = gridRace(s.hooks, 1), b = gridRace(s.hooks, 2);
  rig.update(a, viewOf(a), 0); rig.update(a, viewOf(a), 0);
  assert.equal(s.requests.length, 8, 'the same race object: nothing is rebuilt');
  const litA = litOf(s.models.slice(0, 8));
  rig.update(b, viewOf(b), 0);
  assert.equal(s.requests.length, 16, 'another race object: eight new models');
  const afterFirstPair = kit.stats();
  const a2 = gridRace(s.hooks, 1), b2 = gridRace(s.hooks, 2);
  rig.update(a2, viewOf(a2), 0);
  assert.deepEqual([...litOf(s.models.slice(16, 24))].every((mat) => litA.has(mat)), true, 'the paint materials of the first grid are in use again');
  rig.update(b2, viewOf(b2), 0);
  assert.equal(s.requests.length, 32);
  assert.deepEqual(kit.stats(), afterFirstPair, 'the second pair of grids built no geometry and left no more materials waiting');
  rig.update(null, null, 0);
  assert.deepEqual(rig.counts, { built: 0, shown: 0, shadows: 0, drones: 0 }, 'no race: no models');
  rig.dispose();
});

test('shipRig: setLook hands the next models the new look\'s capture, or none', () => {
  const s = setup(), first = { isTexture: true }, second = { isTexture: true };
  const rig = rigOf(s, { carEnv: { texture: first } });
  const race = gridRace(s.hooks, 1), view = viewOf(race);
  rig.update(race, view, 0);
  rig.setLook(THEME_DEFS.solar_ruins, { texture: second });
  rig.update(race, view, 0);
  assert.equal(s.requests.length, 16, 'a new look rebuilds the models');
  for (const rq of s.requests.slice(8)) assert.equal(rq.envMap, second);
  rig.setLook(THEME_DEFS.cyber_grid);
  rig.update(race, view, 0);
  for (const rq of s.requests.slice(16)) assert.equal(rq.envMap, null);
  rig.dispose();
});
