// The land a road is laid on (environment rebuild): terrain.js, groundCover.js, the piers on land and the sun's shadows.
//  - the land never comes through a road, on any circuit: new layouts with crossings, old ones with forks, loops and gaps
//  - a level verge beside the road, as wide as the flight corridor in a jet race
//  - a ravine under every jump and open bridge, deeper than a car falls before it is wrecked
//  - the plan is pure: the same track gives the same land, and it is cached per track, spec and verge
//  - plants and rocks stand on the land, off the road and its verge, and thin out by rank
//  - piers stand on the land under them and never come down through the lower road of a crossing
//  - who casts and who takes the sun's shadows
import test from 'node:test';
import assert from 'node:assert/strict';
import { DirectionalLight, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, BufferGeometry, PerspectiveCamera, Scene, Vector3 } from 'three';
import { recipeV1 } from '../lib/synthTracks.mjs';
import { getRecipe } from '../../src/tracks/catalog.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { createTrackFrame, FRAME_COUNT } from '../../src/contracts.js';
import { TUNING } from '../../src/engine/tuning.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { LANDSCAPE, TERRAIN, terrainOf } from '../../src/render/terrain.js';
import { COVER, coverModels, coverRange, planCover } from '../../src/render/groundCover.js';
import { STAND, kitGroundY, planScenery } from '../../src/render/scenery.js';
import { MODEL_INFO } from '../../src/render/modelKit.js';
import { buildRings } from '../../src/render/roadProfile.js';
import { FURNITURE, planPiers } from '../../src/render/roadFurniture.js';
import { SUN_SHADOW, createSunShadow, shadowable } from '../../src/render/sunShadow.js';
import { PHONE_LOW, QUALITY_PROFILES } from '../../src/render/quality.js';
import { followHaze, hazePatch, hazeTopAt, setHaze } from '../../src/render/haze.js';
import { createTerrain } from '../../src/render/terrain.js';

const DESERT = THEME_DEFS.solar_ruins, SPEC = DESERT.terrain, ARCTIC = THEME_DEFS.arctic_overdrive;
// two new circuits that cross themselves, one old desert layout, and an old layout with forks and gaps in another world
const TRACKS = [getRecipe('solar_ruins-novice-02'), getRecipe('solar_ruins-pro-01'), recipeV1('solar_ruins-novice-01'), recipeV1('arctic_overdrive-hyper-01')];
// the arctic's own land: a circuit with a long bridge over the sea, and the old layout with forks and gaps
const ARCTIC_TRACKS = [getRecipe('arctic_overdrive-novice-03'), recipeV1('arctic_overdrive-hyper-01')];
const built = new Map();
const trackOf = (rec) => { if (!built.has(rec)) built.set(rec, buildTrack(rec)); return built.get(rec); };
const level = (f) => f.profileType === 'open' && !f.isGap && f.normal.y >= TERRAIN.levelUp && Math.hypot(f.tangent.x, f.tangent.z) >= TERRAIN.levelRun;

test('terrain: the desert and the arctic ask for land the code knows, pieces the kit has, and shadows the quality levels can give', () => {
  for (const def of [DESERT, ARCTIC]) {
    assert.equal(typeof LANDSCAPE[def.terrain.kind], 'function');
    assert.equal(def.sunShadow, true);
    for (const g of def.cover.groups) for (const id of g.ids) assert.ok(MODEL_INFO[id], `${id} is in the kit`);
  }
  assert.deepEqual([QUALITY_PROFILES.LOW.shadowMap, QUALITY_PROFILES.MEDIUM.shadowMap, QUALITY_PROFILES.HIGH.shadowMap, PHONE_LOW.shadowMap], [0, 2048, 4096, 0]);
  for (const id of Object.keys(THEME_DEFS)) if (THEME_DEFS[id].cover) assert.ok(THEME_DEFS[id].terrain, `${id}: plants and rocks need land to stand on`);
});

test('terrain: the landscape is finite, repeatable and of a sane height everywhere', () => {
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < 4000; k++) {
    const x = ((k * 7919) % 12000) - 6000, z = ((k * 104729) % 12000) - 6000, d = (k % 7) * 40;
    const h = LANDSCAPE.desert(x, z, d, 1234);
    assert.ok(Number.isFinite(h));
    assert.equal(LANDSCAPE.desert(x, z, d, 1234), h);
    lo = Math.min(lo, h); hi = Math.max(hi, h);
  }
  assert.ok(lo > -110 && hi < 170 && hi - lo > 60, `canyons and mesas: ${lo.toFixed(0)} to ${hi.toFixed(0)} m`);
});

for (const [rec, spec, world] of [...TRACKS.map((r) => [r, SPEC, 'desert']), ...ARCTIC_TRACKS.map((r) => [r, ARCTIC.terrain, 'arctic'])]) {
  test(`terrain: ${world} land under ${rec.id}${rec.v === 1 ? ' (old layout)' : ''}: it stays under the road and leaves a level verge`, () => {
    const tr = trackOf(rec), plan = terrainOf(tr, spec), f = createTrackFrame();
    let worst = Infinity, verge = Infinity, carried = 0, levels = 0;
    for (let i = 0; i < FRAME_COUNT * 2; i++) {
      tr.getFrameAt((i + 0.25) / (FRAME_COUNT * 2), f);                   // between the samples the plan was fitted to
      const P = f.position, B = f.binormal, lift = f.profileType === 'split' ? Math.max(0, f.splitLift) : 0;
      const centre = P.y - lift - plan.heightAt(P.x, P.z);
      worst = Math.min(worst, centre);
      if (!level(f) || f.profileType === 'split') continue;
      levels++;
      if (centre < TERRAIN.footDrop + 0.2) carried++;
      const bh = Math.hypot(B.x, B.z), ax = B.x / bh, az = B.z / bh;
      for (const s of [-1, 1]) {
        for (const u of [0.45, 0.9]) worst = Math.min(worst, P.y + s * u * 0.5 * f.width * B.y - plan.heightAt(P.x + s * u * 0.5 * f.width * B.x, P.z + s * u * 0.5 * f.width * B.z));
        const e = 0.5 * f.width + 0.8 * TERRAIN.vergeFlat, lip = P.y + s * 0.5 * f.width * B.y / bh;
        verge = Math.min(verge, lip - plan.heightAt(P.x + s * e * ax, P.z + s * e * az));
      }
    }
    assert.ok(worst >= TERRAIN.footDrop - 0.2, `the land is at least half a metre under the deck everywhere (closest ${worst.toFixed(2)} m)`);
    assert.ok(verge >= TERRAIN.vergeDrop - 0.12, `the verge beside the lip is level and just under it (closest ${verge.toFixed(2)} m)`);
    assert.ok(carried / levels >= 0.25, `the land carries a good part of the lap (${(100 * carried / levels).toFixed(0)}% of the level road)`);
    const tiles = plan.tiles(), keys = new Set(tiles.map((t) => t.x0 + ',' + t.z0));
    assert.equal(keys.size, tiles.length, 'no tile twice');
    for (const fr of tr.frames) {
      const t = tiles.find((q) => fr.position.x >= q.x0 && fr.position.x < q.x0 + TERRAIN.tile && fr.position.z >= q.z0 && fr.position.z < q.z0 + TERRAIN.tile);
      assert.ok(t && t.lod === 0, 'the road runs over the finest tiles');
    }
  });
}

test('terrain: a car that falls from a jump or an open bridge never meets the land before it is wrecked', () => {
  const tr = trackOf({ ...getRecipe('solar_ruins-pro-07'), v: 2 }), plan = terrainOf(tr, SPEC), F = tr.frames, per = tr.length / FRAME_COUNT;
  const falls = F.map((f) => f.isGap || !f.hasRails);
  assert.ok(F.some((f) => f.isGap) && F.some((f) => !f.isGap && !f.hasRails), 'the circuit has a jump and an open bridge');
  let worst = Infinity, checked = 0;
  for (let i = 0; i < FRAME_COUNT; i++) {
    let zone = falls[i];
    for (let q = 1; q * per <= 28 && !zone; q++) zone = falls[(i - q + FRAME_COUNT) % FRAME_COUNT];      // carried on along the road while it falls
    if (!zone || !level(F[i])) continue;
    const f = F[i], B = f.binormal, bh = Math.hypot(B.x, B.z), half = 0.5 * f.width;
    for (const u of [-36.5, -25, -15, -half, 0, half, 15, 25, 36.5]) {
      const on = Math.max(-half, Math.min(half, u)), deck = f.position.y + on * B.y / bh;
      worst = Math.min(worst, deck - plan.heightAt(f.position.x + u * B.x / bh, f.position.z + u * B.z / bh));
      checked++;
    }
  }
  assert.ok(checked > 200);
  assert.ok(worst >= TUNING.car.FALL_DEPTH, `the land is deeper than the fall within 36.5 m of the centre line (closest ${worst.toFixed(2)} m, fall ${TUNING.car.FALL_DEPTH} m)`);
});

test('terrain: the arctic has a sea just under its lowest road; what grows stays dry, icebergs float, the rest stands on land', () => {
  assert.equal(terrainOf(trackOf(TRACKS[0]), SPEC).sea, null, 'the desert has no sea');
  let bergs = 0, onLand = 0, floes = 0, banks = 0;
  for (const rec of [ARCTIC_TRACKS[0], getRecipe('arctic_overdrive-novice-01')]) {
    const tr = trackOf(rec), spec = ARCTIC.terrain, plan = terrainOf(tr, spec), kit = ARCTIC.scenery, b = plan.bounds;
    const minY = Math.min(...tr.frames.map((f) => f.position.y));
    assert.equal(plan.sea, minY - spec.sea);
    assert.equal(kitGroundY(tr, kit), plan.sea, 'the scenery kit and the sea shader put the water at the same height');
    assert.equal(ARCTIC.ground.drop, spec.sea);
    let wet = 0, all = 0;
    for (let k = 0; k < 900; k++) { const x = b.x0 - 200 + ((k * 7919) % 1000) / 1000 * (b.x1 - b.x0 + 400), z = b.z0 - 200 + ((k * 104729) % 1000) / 1000 * (b.z1 - b.z0 + 400); all++; if (plan.heightAt(x, z) < plan.sea) wet++; }
    assert.ok(wet / all > 0.02 && wet / all < 0.6, `water shows, and most of the map is land (${(100 * wet / all).toFixed(0)}% under the sea)`);
    const groups = ARCTIC.cover.groups, rd = (x, z) => plan.roadDist(x, z);
    for (const p of planCover(plan, ARCTIC.cover, 1)) {
      const g = groups[p.group];
      if (g.afloat) { floes++; assert.equal(p.y, plan.sea, 'sea ice lies on the water'); assert.ok(plan.heightAt(p.x, p.z) <= plan.sea - COVER.draft, 'with water under it'); assert.ok(p.lean[0] === 0 && p.lean[1] === 0, 'and lies level'); }
      else assert.ok(p.y >= plan.sea + COVER.shore, 'nothing grows or lies under the water');
      if (g.along) {
        // the piece's long side (its x axis) runs across the way to the road
        const gx = rd(p.x + 1.5, p.z) - rd(p.x - 1.5, p.z), gz = rd(p.x, p.z + 1.5) - rd(p.x, p.z - 1.5), n = Math.hypot(gx, gz);
        banks++;
        if (n > 1e-3) assert.ok(Math.abs((Math.cos(p.yaw) * gx - Math.sin(p.yaw) * gz) / n) < 0.3, 'ploughed snow lies along the road');
        assert.ok(rd(p.x, p.z) < g.reach && rd(p.x, p.z) >= plan.verge + COVER.clear);
      }
    }
    for (const p of planScenery(tr, kit, 1, plan.heightAt)) {
      const def = kit.props.find((q) => q.id === p.prop), h = plan.heightAt(p.x, p.z);
      if (def.place === 'sea') { bergs++; assert.equal(p.y, plan.sea); assert.ok(h < plan.sea - STAND.draft, `${p.prop} floats where there is water under it`); }
      else if (def.place === 'ground') { onLand++; assert.ok(h >= plan.sea, `${p.prop} stands on land`); }
    }
  }
  assert.ok(bergs >= 2 && onLand >= 2, `icebergs afloat and pieces ashore (${bergs}, ${onLand})`);
  assert.ok(floes >= 50 && banks >= 20, `broken ice on the water, ploughed snow beside the road (${floes}, ${banks})`);
  assert.ok(ARCTIC.cover.groups.some((g) => g.afloat) && !DESERT.cover.groups.some((g) => g.afloat), 'only a theme with a sea floats anything');
});

test('terrain: the plan is pure and cached; a jet race gets a verge as wide as its corridor', () => {
  const rec = TRACKS[0], a = trackOf(rec), b = buildTrack(rec), pa = terrainOf(a, SPEC), pb = terrainOf(b, SPEC);
  assert.equal(terrainOf(a, SPEC), pa, 'one plan per track, spec and verge');
  assert.notEqual(pa, pb);
  const bo = pa.bounds;
  for (let k = 0; k < 600; k++) {
    const x = bo.x0 - 300 + ((k * 7919) % 1000) / 1000 * (bo.x1 - bo.x0 + 600), z = bo.z0 - 300 + ((k * 104729) % 1000) / 1000 * (bo.z1 - bo.z0 + 600);
    const h = pa.heightAt(x, z);
    assert.ok(Number.isFinite(h));
    assert.equal(pb.heightAt(x, z), h, 'the same recipe gives the same land');
  }
  const jet = terrainOf(a, SPEC, TERRAIN.vergeJet), f = createTrackFrame();
  assert.notEqual(jet, pa);
  assert.equal(jet.verge, TERRAIN.vergeJet);
  let worst = Infinity;
  for (let i = 0; i < FRAME_COUNT; i++) {
    a.getFrameAt((i + 0.5) / FRAME_COUNT, f);
    if (!level(f)) continue;
    const B = f.binormal, bh = Math.hypot(B.x, B.z);
    for (const s of [-1, 1]) for (const out of [4, 10, 17]) {
      const e = 0.5 * f.width + out;
      worst = Math.min(worst, f.position.y + s * 0.5 * f.width * B.y / bh - jet.heightAt(f.position.x + s * e * B.x / bh, f.position.z + s * e * B.z / bh));
    }
  }
  assert.ok(worst >= TERRAIN.vergeDrop - 0.12, `nothing rises within 17 m of the road's edge in a jet race (closest ${worst.toFixed(2)} m)`);
});

test('ground cover: plants and rocks stand on the land, off the road, and thin out by rank', () => {
  const tr = trackOf(TRACKS[0]), plan = terrainOf(tr, SPEC), spec = DESERT.cover;
  const full = planCover(plan, spec, 1), key = (p) => `${p.id},${p.x},${p.y},${p.z},${p.scale},${p.yaw}`;
  assert.equal(JSON.stringify(planCover(plan, spec, 1)), JSON.stringify(full), 'two calls give identical output');
  for (const d of [0.35, 0.7]) assert.equal(planCover(plan, spec, d).map(key).join('|'), full.filter((p) => p.rank < d).map(key).join('|'), `density ${d} = density 1 filtered by rank`);
  assert.ok(full.length >= 2500 && full.length <= 12000, `a few thousand pieces a lap (${full.length})`);
  let tris = 0;
  for (const p of full) {
    const g = spec.groups[p.group];
    assert.ok(g.ids.includes(p.id));
    assert.ok(plan.roadDist(p.x, p.z) >= plan.verge + COVER.clear, 'clear of the road and its level verge');
    assert.ok(plan.roadDist(p.x, p.z) <= g.reach);
    assert.equal(p.y, plan.heightAt(p.x, p.z), 'it stands on the land');
    assert.ok(p.scale >= g.sMin && p.scale <= g.sMax && p.rank >= 0 && p.rank < 1);
    tris += MODEL_INFO[p.id].tris;
  }
  assert.ok(tris <= 3.0e6, `triangles of a whole lap's cover (${tris})`);
  const jet = planCover(terrainOf(tr, SPEC, TERRAIN.vergeJet), spec, 1);
  for (const p of jet) assert.ok(terrainOf(tr, SPEC, TERRAIN.vergeJet).roadDist(p.x, p.z) >= TERRAIN.vergeJet + COVER.clear, 'nothing stands in the flight corridor');
  const ids = coverModels(spec);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(coverModels(undefined), []);
  const grass = spec.groups.find((g) => g.ids.includes('grass_c')), trees = spec.groups.find((g) => g.ids.includes('tree_juniper_a'));
  assert.ok(coverRange('tree_juniper_a', trees) > 3 * coverRange('grass_c', grass), 'a tree is drawn from much farther than a tuft of grass');
});

for (const rec of TRACKS.slice(0, 2)) {
  test(`piers on land: ${rec.id}: every pier stands on the ground under it, and none comes down through the road below a crossing`, () => {
    const tr = trackOf(rec), plan = terrainOf(tr, SPEC), piers = planPiers(tr, buildRings(tr), plan.heightAt);
    assert.ok(piers.length >= 4, `the bridged stretches stand on piers (${piers.length})`);
    for (const q of piers) {
      assert.ok(q.height >= FURNITURE.minHeightLand);
      assert.ok(q.ground <= plan.heightAt(q.p[0], q.p[2]) + 1e-9, 'the footing is on the lowest ground under it');
      assert.ok(Math.abs(q.p[1] - q.ground - q.height) < 1e-9);
    }
    assert.ok(tr.crossings.length >= 1);
    const f = createTrackFrame();
    for (const x of tr.crossings) {
      const tLow = x.over === 1 ? x.tB : x.tA, tHigh = x.over === 1 ? x.tA : x.tB;
      tr.getFrameAt(tHigh, f); const top = f.position.y;
      for (let s = -40; s <= 40; s += 4) {
        tr.getFrameAt((((tLow + s / tr.length) % 1) + 1) % 1, f);
        assert.ok(top - f.position.y >= 20 || Math.abs(s) > 20, 'the two roads are well apart in height where they cross');
        for (const q of piers) if (q.p[1] > f.position.y + 8) assert.ok(Math.hypot(q.p[0] - f.position.x, q.p[2] - f.position.z) >= 0.5 * f.width + 1, 'no pier of the upper road stands on the lower one');
      }
    }
  });
}

test('sun shadows: lit, opaque meshes cast and receive; emitters, glass and the camera\'s own parts do not', () => {
  const lit = new MeshStandardMaterial(), glass = new MeshStandardMaterial({ transparent: true }), glow = new MeshStandardMaterial(), flat = new MeshBasicMaterial();
  glow.userData.glow = true;
  const geo = new BufferGeometry(), mesh = (m, name = '') => { const o = new Mesh(geo, m); o.name = name; return o; };
  assert.deepEqual([lit, glass, glow, flat, [lit, lit], [lit, glass]].map((m) => shadowable(mesh(m))), [true, false, false, false, true, false]);
  assert.equal(shadowable(new Group()), false);

  const renderer = { shadowMap: { enabled: false } }, sun = new DirectionalLight(0xffffff, 1), scene = new Scene();
  const shadow = createSunShadow({ renderer, sun, scene });
  const group = new Group(), a = mesh(lit), thin = mesh(lit), b = mesh(glass), land = mesh(lit, 'terrain0');
  thin.userData.thin = true; land.castShadow = true; land.receiveShadow = true;
  group.add(a, thin, b, land); scene.add(group);
  shadow.mark(group);
  assert.deepEqual([a.castShadow, a.receiveShadow], [false, false], 'no shadows until a look asks for them');
  const dir = DESERT.sunDir;
  shadow.set({ dir, size: 2048 });
  assert.ok(shadow.enabled && renderer.shadowMap.enabled && sun.castShadow);
  const span = sun.shadow.camera.right - sun.shadow.camera.left, over = (span - 2 * SUN_SHADOW.half) / 2;
  assert.ok(Math.abs(span / sun.shadow.mapSize.x - 2 * SUN_SHADOW.half / 2048) < 1e-9, 'the map has the texels asked for');
  assert.ok(over >= SUN_SHADOW.margin && over < SUN_SHADOW.margin + 1, 'and a margin around the square, so that it can stand still');
  shadow.mark(group);
  assert.deepEqual([a.castShadow, a.receiveShadow, thin.castShadow, thin.receiveShadow, b.castShadow, b.receiveShadow], [true, true, false, true, false, false]);
  assert.deepEqual([land.castShadow, land.receiveShadow], [true, true], 'the land keeps its own flags');
  shadow.receive(group);
  assert.deepEqual([a.castShadow, a.receiveShadow], [false, true], 'receive(): takes the shade, casts none');

  // the shadowed square follows the camera a whole texel at a time, and the light sits up-sun of it
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1000), texel = 2 * SUN_SHADOW.half / 2048;
  const right = new Vector3().crossVectors(new Vector3(0, 1, 0), dir).normalize(), up = new Vector3().crossVectors(dir.clone().normalize(), right);
  for (const [x, y, z] of [[0, 5, 0], [123.4, 40, -987.6], [-2000.123, -30, 55.5]]) {
    camera.position.set(x, y, z); camera.lookAt(x + 3, y - 1, z + 7); camera.updateMatrixWorld();
    shadow.update(camera);
    for (const axis of [right, up]) { const q = sun.target.position.dot(axis) / texel; assert.ok(Math.abs(q - Math.round(q)) < 1e-3, 'snapped to the texel grid'); }
    assert.ok(sun.target.position.distanceTo(camera.position) < SUN_SHADOW.ahead + 60, 'the square lies ahead of the camera');
    assert.ok(sun.position.clone().sub(sun.target.position).normalize().distanceTo(dir.clone().normalize()) < 1e-6);
  }
  shadow.set({ dir: null, size: 2048 });
  assert.ok(!shadow.enabled && !renderer.shadowMap.enabled && !sun.castShadow, 'a look without a sun turns them off');
  shadow.mark(group);
  assert.deepEqual([a.castShadow, a.receiveShadow], [false, false]);
  shadow.dispose();
});

test('city: towers and piers stand on a level under the road that is never drawn, and fade into haze the colour of the sky below', () => {
  const CITY = THEME_DEFS.cyber_grid, spec = CITY.terrain, hz = CITY.haze;
  assert.ok(spec.hidden && spec.kind === 'level' && typeof LANDSCAPE.level === 'function');
  assert.equal(hz.color, CITY.nadir, 'the haze is the sky under the horizon');
  assert.equal(hz.color, CITY.fog, 'and what distance fades to');
  assert.ok(hz.max === 1 && hz.top + hz.depth <= spec.drop, 'all of a tower is haze before its foot');
  assert.ok(hz.top >= TUNING.car.FALL_DEPTH, 'a falling car is still seen until it is picked up');
  for (const id of ['cyber_grid-novice-03', 'cyber_grid-pro-01']) {
    const tr = trackOf(getRecipe(id)), plan = terrainOf(tr, spec), kit = CITY.scenery;
    assert.equal(plan.sea, null);
    let worst = 0;
    for (let i = 0; i < FRAME_COUNT; i += 5) {
      const f = tr.frames[i], h = plan.heightAt(f.position.x, f.position.z), out = plan.heightAt(f.position.x + 70 * f.binormal.x, f.position.z + 70 * f.binormal.z);
      assert.ok(f.position.y - h > spec.drop - 60 && f.position.y - out > spec.drop - 60, `the level lies far under the road (${(f.position.y - h).toFixed(0)} m at frame ${i})`);
      worst = Math.max(worst, Math.abs(h - (plan.datumAt(f.position.x, f.position.z) - TERRAIN.datumDrop - spec.drop)));
    }
    assert.ok(worst < 1e-6, 'it is the road\'s own level less the drop, with nothing fitted to it');
    const made = createTerrain({ track: tr, def: CITY });
    assert.equal(made.group.children.length, 0, 'nothing is drawn of it');
    assert.equal(made.plan, plan); assert.equal(made.y, plan.heightAt);
    made.dispose();
    const list = planScenery(tr, kit, 1, plan.heightAt), tall = list.filter((p) => { const info = MODEL_INFO[p.prop]; return p.y + info.size[1] * p.scale > plan.datumAt(p.x, p.z) + 20; });
    assert.ok(list.length >= 120, `a city's worth of towers (${list.length})`);
    // every block near the road keeps its tower; further out the kit thins them (kit.near, kit.thin)
    const all = planScenery(tr, { ...kit, near: undefined }, 1, plan.heightAt), keyOf = (p) => p.x + ',' + p.z, kept = new Set(list.map(keyOf));
    let nearAll = 0, nearKept = 0, farAll = 0, farKept = 0;
    const toRoad = (x, z) => { let best = Infinity; for (let j = 0; j < FRAME_COUNT; j += 4) best = Math.min(best, Math.hypot(tr.frames[j].position.x - x, tr.frames[j].position.z - z)); return best; };
    for (const p of all) { const d = toRoad(p.x, p.z); if (d <= kit.near) { nearAll++; if (kept.has(keyOf(p))) nearKept++; } else if (d >= 2 * kit.near) { farAll++; if (kept.has(keyOf(p))) farKept++; } }
    assert.ok(nearAll > 10 && nearKept === nearAll, `near the road every tower stays (${nearKept} of ${nearAll})`);
    assert.ok(farAll > 20 && farKept < 0.6 * farAll && farKept > 0.1 * farAll, `far from it they thin out (${farKept} of ${farAll})`);
    for (const p of list) { const h = plan.heightAt(p.x, p.z); assert.ok(p.y <= h + 1e-9 && p.y > h - 25, `each on the level where it stands, its foot never in the air (${(h - p.y).toFixed(1)} m)`); }
    assert.ok(tall.length > 0.5 * list.length, `most rise past the road (${tall.length} of ${list.length})`);
    for (const q of planPiers(tr, buildRings(tr), plan.heightAt)) assert.ok(q.height > hz.top + hz.depth - 40, 'piers go down into the haze');
  }
});

test('haze: one set of uniforms, set by the theme and moved with the camera; a patched shader fades to the haze, a light to nothing', () => {
  const shader = () => ({ uniforms: {}, vertexShader: 'void main() {\n#include <project_vertex>\n}', fragmentShader: 'void main() {\n#include <fog_fragment>\n}' });
  const a = shader(), b = shader();
  hazePatch(a); hazePatch(b, true);
  assert.equal(a.uniforms.uHazeTop, b.uniforms.uHazeTop, 'shared');
  assert.ok(a.vertexShader.includes('vHazeY = dot( viewMatrix[ 1 ].xyz, mvPosition.xyz ) + cameraPosition.y;'));
  assert.ok(a.fragmentShader.indexOf('uHazeColor, uHazeMax') < a.fragmentShader.indexOf('#include <fog_fragment>') && a.fragmentShader.includes('#include <fog_fragment>'), 'before the fog, which stays');
  assert.ok(b.fragmentShader.includes('vec3( 0.0 ), uHazeMax'));
  setHaze(null);
  assert.equal(a.uniforms.uHazeMax.value, 0); assert.equal(hazeTopAt(0, 0), null);
  setHaze({ top: 24, depth: 90, max: 1, color: 0x55465f }, (x, z) => 100 + x);
  assert.equal(a.uniforms.uHazeMax.value, 1); assert.equal(a.uniforms.uHazeDepth.value, 90); assert.equal(a.uniforms.uHazeColor.value.getHex(), 0x55465f);
  followHaze({ position: { x: 5, y: 999, z: 0 } });
  assert.equal(a.uniforms.uHazeTop.value, 81, 'the road\'s level at the camera less the top');
  assert.equal(hazeTopAt(5, 0), 81);
  setHaze({ top: 24, depth: 90, max: 1, color: 0 }, null);
  assert.equal(a.uniforms.uHazeMax.value, 0, 'no level, no haze');
  setHaze(null);
  for (const def of Object.values(THEME_DEFS)) assert.ok(!def.haze || (def.terrain && def.terrain.hidden), `${def.id}: haze goes with a hidden level`);
});

test('space: no land and no piers; debris and small asteroids drift beside the road, clear of a jet\'s corridor, about the road\'s own height', () => {
  const SPACE = THEME_DEFS.astral_vortex, spec = SPACE.terrain, G = SPACE.cover.groups;
  assert.ok(spec.void && SPACE.ground === null && !SPACE.haze);
  for (const g of G) {
    assert.ok(g.adrift && g.clear >= TERRAIN.vergeJet + 10, 'the rocks keep well outside the flight corridor');
    for (const id of g.ids) assert.ok(MODEL_INFO[id].anchor === 'centre' && MODEL_INFO[id].surfaces.includes('baked'), `${id} turns about its middle and brings its own textures`);
    const heavy = g.ids.some((id) => MODEL_INFO[id].tris > 1000), usual = coverRange(g.ids[0], { ...g, range: 1 });
    assert.ok(Math.abs(coverRange(g.ids[0], g) - (g.range ?? 1) * usual) < 1e-9);
    assert.ok(heavy ? g.range <= 0.5 : g.range === undefined, 'a piece of thousands of triangles is drawn less far than the usual; the light debris all the way');
    if (!heavy) assert.ok(2 * g.sMax * Math.max(...g.ids.map((id) => MODEL_INFO[id].bound)) <= 8.5, 'the angular light pieces stay under about 8 m across');
  }
  assert.ok(SPACE.scenery.props.every((p) => MODEL_INFO[p.id] && p.place === undefined), 'the kit is modelled pieces adrift, nothing built in and nothing on a ground');
  for (const id of ['astral_vortex-novice-03', 'astral_vortex-pro-01']) {
    const tr = trackOf(getRecipe(id)), plan = terrainOf(tr, spec), made = createTerrain({ track: tr, def: SPACE });
    assert.equal(made.group.children.length, 0, 'nothing is drawn of the plan');
    made.dispose();
    const list = planCover(plan, SPACE.cover, 1), n = G.map(() => 0);
    let tumbled = 0, tris = 0;
    for (const p of list) {
      const g = G[p.group], d = plan.roadDist(p.x, p.z), dy = p.y - plan.datumAt(p.x, p.z);
      assert.ok(d >= g.clear && d <= g.reach, `clear of the road and within reach (${d.toFixed(1)} m)`);
      assert.ok(dy >= g.adrift[0] - 1e-6 && dy <= g.adrift[1] + 1e-6, `about the road's height (${dy.toFixed(1)} m)`);
      assert.ok(p.scale >= g.sMin && p.scale <= g.sMax);
      if (Math.abs(p.lean[0]) > 0.5 || Math.abs(p.lean[1]) > 0.5) tumbled++;
      n[p.group]++; tris += MODEL_INFO[p.id].tris;
    }
    assert.ok(list.length >= 400 && tris <= 1.5e6, `a field of rock (${list.length} pieces, ${tris} triangles on the whole lap)`);
    assert.ok(tumbled > 0.7 * list.length, 'tumbled any way up');
    assert.ok(n[0] >= 30 && n[1] > 3 * n[0], `a few asteroids among much debris (${n})`);
    assert.ok(new Set(list.filter((p) => p.group === 1).map((p) => p.id)).size === 8, 'every piece of the debris set is out there');
    assert.equal(planCover(plan, SPACE.cover, 0.5).length, list.filter((p) => p.rank < 0.5).length, 'thinned by rank like any cover');
  }
});
