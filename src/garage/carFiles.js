// src/garage/carFiles.js — the car parts that are saved as model files (contract set 8) and their loader.
//
// CHASSIS_FILES[chassisId] -> the .glb in public/cars/ that is this chassis' body. carParts.KITS lists its body kit pieces.
// PART_FILES[slot][partId] -> the .glb that is this wheel, reactor or wing (contracts CAR_PART_NODES).
// loadCarFiles(base?) -> Promise<{ loaded, failed }>   fetches each file once and adopts it (partStandard.js)
//
// A part listed here keeps its generated shape as a stand-in: the game shows that until the file has loaded, when the
// file fails, and on every car that garageHooks.usesFile turns down. Its id and its numbers do not change.
//
// The files are meshopt-compressed (`npx @gltf-transform/cli meshopt in.glb out.glb`, which keeps markers, names and
// custom properties). `node scripts/check-part.mjs public/cars/<file>` shows what the game reads from one.
import { adoptChassis, adoptedChassis, adoptPart, adoptedPart } from './partStandard.js';

export const CAR_DIR = 'cars/';
export const CHASSIS_FILES = Object.freeze({ interceptor_v8: 'white_hypercar.glb' });
export const PART_FILES = Object.freeze({ wheels: Object.freeze({}), reactor: Object.freeze({}), wing: Object.freeze({}) });
/** Every file, with what it is: [{ slot, id, file }], the chassis first. */
export const carFiles = () => [...Object.entries(CHASSIS_FILES).map(([id, file]) => ({ slot: 'chassis', id, file })), ...Object.entries(PART_FILES).flatMap(([slot, t]) => Object.entries(t).map(([id, file]) => ({ slot, id, file })))];

let pending = null;
export function loadCarFiles(base = CAR_DIR) {
  return pending || (pending = (async () => {
    const loaded = [], failed = [];
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/libs/meshopt_decoder.module.js')]);
    const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
    await Promise.all(carFiles().map(async ({ slot, id, file }) => {
      const name = slot + ':' + id, chassis = slot === 'chassis';
      if (chassis ? adoptedChassis(id) : adoptedPart(slot, id)) { loaded.push(name); return; }
      try {
        const gltf = await loader.loadAsync(base + file), r = chassis ? adoptChassis(id, gltf.scene) : adoptPart(slot, id, gltf.scene);
        gltf.scene.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });      // the record keeps its own copy
        if (!(chassis ? r.chassis : r.part)) throw new Error(r.issues.errors.join('; '));
        loaded.push(name);
      } catch (err) { console.warn(`car file ${file}: ${err.message}`); failed.push(name); }
    }));
    return { loaded, failed };
  })());
}
