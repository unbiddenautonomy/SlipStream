// src/garage/chassisFiles.js — the chassis that are saved as model files (contract set 8) and their loader.
//
// CHASSIS_FILES[chassisId] -> the .glb in public/cars/ that is this chassis' body. A chassis listed here keeps its
// generated shape as a stand-in: the game shows that until the file has loaded, when the file fails, and on every car
// that garageHooks.usesFile turns down. carParts.KITS lists the file's body kit pieces.
// loadChassisFiles(base?) -> Promise<{ loaded, failed }>   fetches each file once and adopts it (partStandard.js)
//
// The files are meshopt-compressed (`npx @gltf-transform/cli meshopt in.glb out.glb`, which keeps markers, names and
// custom properties). `node scripts/check-part.mjs public/cars/<file>` shows what the game reads from one.
import { adoptChassis, adoptedChassis } from './partStandard.js';

export const CAR_DIR = 'cars/';
export const CHASSIS_FILES = Object.freeze({ interceptor_v8: 'white_hypercar.glb' });

let pending = null;
export function loadChassisFiles(base = CAR_DIR) {
  return pending || (pending = (async () => {
    const loaded = [], failed = [];
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/libs/meshopt_decoder.module.js')]);
    const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
    await Promise.all(Object.entries(CHASSIS_FILES).map(async ([id, file]) => {
      if (adoptedChassis(id)) { loaded.push(id); return; }
      try {
        const gltf = await loader.loadAsync(base + file), { chassis, issues } = adoptChassis(id, gltf.scene);
        gltf.scene.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });      // the chassis keeps its own copy in car space
        if (!chassis) throw new Error(issues.errors.join('; '));
        loaded.push(id);
      } catch (err) { console.warn(`chassis file ${file}: ${err.message}`); failed.push(id); }
    }));
    return { loaded, failed };
  })());
}
