// src/garage/carFiles.js — the car parts that are saved as model files (contract set 8) and their loader.
//
// CHASSIS_FILES[chassisId] -> the .glb in public/cars/ that is this chassis' body. carParts.KITS lists its body kit pieces.
// PART_FILES[slot][partId] -> the .glb that is this wheel, reactor or wing (contracts CAR_PART_NODES).
// CHASSIS_FAR_FILES, PART_FAR_FILES -> a file's reduced copy: the same file with a quarter of the triangles, drawn on the
//   cars that garageHooks.fileDetail shows in less detail. Never made by hand:
//   `npx @gltf-transform/cli simplify in.glb out.glb --ratio 0.25 --error 0.01` on the uncompressed file, then meshopt.
// loadCarFiles(base?) -> Promise<{ loaded, failed }>   fetches each file once and adopts it (partStandard.js)
//
// A part listed here has a generated stand-in: the game shows that until the file has loaded, when the file fails, and
// where a car is built with `partFiles: false`. A part that was first drawn by code (the white car's four) stands in as
// its own generated shape; a part that exists only as a file (every other car's) stands in as the default part of its
// slot. The numbers of a part are in carParts.PARTS either way.
//
// The files are meshopt-compressed (`npx @gltf-transform/cli meshopt in.glb out.glb`, which keeps markers, names and
// custom properties). `node scripts/check-part.mjs public/cars/<file>` shows what the game reads from one.
import { adoptChassis, adoptChassisFar, adoptedChassis, adoptPart, adoptPartFar, adoptedPart } from './partStandard.js';

export const CAR_DIR = 'cars/';
export const CHASSIS_FILES = Object.freeze({ interceptor_v8: 'white_hypercar.glb', basilisk_xp: 'green_prototype.glb', argent_lt: 'silver_streamliner.glb', riptide_rs: 'blue_roadster.glb', obsidian_r: 'graphite_coupe.glb' });
export const CHASSIS_FAR_FILES = Object.freeze({ interceptor_v8: 'white_hypercar_far.glb', basilisk_xp: 'green_prototype_far.glb', argent_lt: 'silver_streamliner_far.glb', riptide_rs: 'blue_roadster_far.glb', obsidian_r: 'graphite_coupe_far.glb' });
export const PART_FILES = Object.freeze({
  wheels: Object.freeze({ hybrid_tread: 'white_wheel.glb', vortex_blades: 'green_wheel.glb', aero_discs: 'silver_wheel.glb', drift_forged: 'blue_wheel.glb', diamond_cuts: 'graphite_wheel.glb' }),
  reactor: Object.freeze({ capacitor_bank: 'white_reactor.glb', hex_drive: 'green_reactor.glb', triport_siphon: 'silver_reactor.glb', quad_pulse: 'blue_reactor.glb', delta_burners: 'graphite_reactor.glb' }),
  wing: Object.freeze({ active_canards: 'white_wing.glb', swan_neck_wing: 'green_wing.glb', longtail_fin: 'silver_wing.glb', clubsport_wing: 'blue_wing.glb', gilt_blade: 'graphite_wing.glb' }),
});
// a part of a few thousand triangles has no copy: it is drawn in full on every car. The blue and the graphite wheel
// (44,116 and 51,965 triangles, drawn four times a car) are reduced to an eighth (`--ratio 0.125`).
export const PART_FAR_FILES = Object.freeze({
  wheels: Object.freeze({ hybrid_tread: 'white_wheel_far.glb', vortex_blades: 'green_wheel_far.glb', aero_discs: 'silver_wheel_far.glb', drift_forged: 'blue_wheel_far.glb', diamond_cuts: 'graphite_wheel_far.glb' }),
  reactor: Object.freeze({ capacitor_bank: 'white_reactor_far.glb', triport_siphon: 'silver_reactor_far.glb' }),
  wing: Object.freeze({ active_canards: 'white_wing_far.glb', longtail_fin: 'silver_wing_far.glb', clubsport_wing: 'blue_wing_far.glb', gilt_blade: 'graphite_wing_far.glb' }),
});
/** Every file, with what it is: [{ slot, id, file, far }], the chassis first. `far`: its reduced copy, or null. */
export const carFiles = () => [...Object.entries(CHASSIS_FILES).map(([id, file]) => ({ slot: 'chassis', id, file, far: CHASSIS_FAR_FILES[id] || null })), ...Object.entries(PART_FILES).flatMap(([slot, t]) => Object.entries(t).map(([id, file]) => ({ slot, id, file, far: PART_FAR_FILES[slot][id] || null })))];

let pending = null;
export function loadCarFiles(base = CAR_DIR) {
  return pending || (pending = (async () => {
    const loaded = [], failed = [];
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/libs/meshopt_decoder.module.js')]);
    const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
    const read = async (file, adopt) => {
      const gltf = await loader.loadAsync(base + file), r = adopt(gltf.scene);
      gltf.scene.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });      // the record keeps its own copy
      if (!(r.chassis || r.part || r.ok)) throw new Error(r.issues.errors.join('; '));
    };
    await Promise.all(carFiles().map(async ({ slot, id, file, far }) => {
      const name = slot + ':' + id, chassis = slot === 'chassis';
      if (chassis ? adoptedChassis(id) : adoptedPart(slot, id)) { loaded.push(name); return; }
      try { await read(file, (o) => (chassis ? adoptChassis(id, o) : adoptPart(slot, id, o))); loaded.push(name); }
      catch (err) { console.warn(`car file ${file}: ${err.message}`); failed.push(name); return; }
      // without its reduced copy a part is drawn in full on every car
      if (far) try { await read(far, (o) => (chassis ? adoptChassisFar(id, o) : adoptPartFar(slot, id, o))); } catch (err) { console.warn(`car file ${far}: ${err.message}`); failed.push(name + ':far'); }
    }));
    return { loaded, failed };
  })());
}
