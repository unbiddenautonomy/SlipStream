// src/garage/jetFiles.js — the jet parts that are saved as model files (contract set 11) and their loader. The jet's
// side of carFiles.js.
//
// AIRFRAME_FILES[airframeId]   -> the .glb in public/jets/ that is this airframe's body. jetParts.JET_KITS lists its body pieces.
// JET_PART_FILES[slot][partId] -> the .glb that is this wing, nozzle or tail fin (contracts JET_PART_NODES).
// AIRFRAME_FAR_FILES, JET_PART_FAR_FILES -> a file's reduced copy, drawn on the jets that garageHooks.fileDetail shows
//   in less detail. Never made by hand:
//   `npx @gltf-transform/cli simplify in.glb out.glb --ratio 0.25 --error 0.01` on the uncompressed file, then meshopt.
// loadJetFiles(base?) -> Promise<{ loaded, failed }>   fetches each file once and adopts it (jetStandard.js)
//
// Every part listed here is also in jetParts.JET_PARTS, with the flags its file carries (`shape`, `own_only`, the
// mounts an airframe has). Until its file has loaded, when the file fails, and where a jet is built with
// `partFiles: false`, a part is drawn as the built-in jet's part of its slot (render/jetRig.js jetStandIns).
//
// The files are meshopt-compressed (`npx @gltf-transform/cli meshopt in.glb out.glb`, which keeps markers, names and
// custom properties). `node scripts/check-part.mjs public/jets/<file>` shows what the game reads from one.
//
// The built-in jet (talon_vg) has no files: it is drawn by render/jetRig.js.
import { adoptAirframe, adoptAirframeFar, adoptedAirframe, adoptJetPart, adoptJetPartFar, adoptedJetPart } from './jetStandard.js';

export const JET_DIR = 'jets/';
export const AIRFRAME_FILES = Object.freeze({ silver_delta: 'silver_delta.glb', blue_twin_boom: 'blue_twin_boom.glb' });
export const AIRFRAME_FAR_FILES = Object.freeze({ silver_delta: 'silver_delta_far.glb', blue_twin_boom: 'blue_twin_boom_far.glb' });
export const JET_PART_FILES = Object.freeze({
  wings: Object.freeze({ silver_delta_wings: 'silver_delta_wing.glb', blue_twin_boom_wings: 'blue_twin_boom_wing.glb' }),
  nozzle: Object.freeze({ silver_delta_nozzle: 'silver_delta_nozzle.glb', blue_twin_boom_nozzle: 'blue_twin_boom_nozzle.glb' }),
  fins: Object.freeze({ silver_delta_fins: 'silver_delta_fin.glb', blue_twin_boom_fins: 'blue_twin_boom_fin.glb' }),
});
// the Silver Delta's nozzle has 272 triangles and the Blue Twin Boom's parts under 800 each: they need no reduced copy
export const JET_PART_FAR_FILES = Object.freeze({
  wings: Object.freeze({ silver_delta_wings: 'silver_delta_wing_far.glb' }),
  nozzle: Object.freeze({}),
  fins: Object.freeze({ silver_delta_fins: 'silver_delta_fin_far.glb' }),
});
/** Every file, with what it is: [{ slot, id, file, far }], the airframes first. `far`: its reduced copy, or null. */
export const jetFiles = (airframes = AIRFRAME_FILES, airframesFar = AIRFRAME_FAR_FILES, parts = JET_PART_FILES, partsFar = JET_PART_FAR_FILES) => [
  ...Object.entries(airframes).map(([id, file]) => ({ slot: 'airframe', id, file, far: airframesFar[id] || null })),
  ...Object.entries(parts).flatMap(([slot, t]) => Object.entries(t).map(([id, file]) => ({ slot, id, file, far: (partsFar[slot] || {})[id] || null }))),
];

/**
 * Fetches and adopts `files` (default: every listed file) from `base`. `loader`: anything with loadAsync(url) that
 * resolves to { scene } (default: three's GLTFLoader with the meshopt decoder, made only when there is a file to
 * fetch). Resolves to { loaded, failed }: 'slot:id' of each, and 'slot:id:far' for a reduced copy that failed.
 */
export async function fetchJetFiles(files, base = JET_DIR, loader = null) {
  const loaded = [], failed = [];
  if (!files.length) return { loaded, failed };
  if (!loader) {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/libs/meshopt_decoder.module.js')]);
    loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  }
  const read = async (file, adopt) => {
    const gltf = await loader.loadAsync(base + file), r = adopt(gltf.scene);
    gltf.scene.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });      // the record keeps its own copy
    if (!(r.airframe || r.part || r.ok)) throw new Error(r.issues.errors.join('; '));
  };
  await Promise.all(files.map(async ({ slot, id, file, far }) => {
    const name = slot + ':' + id, body = slot === 'airframe';
    if (body ? adoptedAirframe(id) : adoptedJetPart(slot, id)) { loaded.push(name); return; }
    try { await read(file, (o) => (body ? adoptAirframe(id, o) : adoptJetPart(slot, id, o))); loaded.push(name); }
    catch (err) { console.warn(`jet file ${file}: ${err.message}`); failed.push(name); return; }
    // without its reduced copy a part is drawn in full on every jet
    if (far) try { await read(far, (o) => (body ? adoptAirframeFar(id, o) : adoptJetPartFar(slot, id, o))); } catch (err) { console.warn(`jet file ${far}: ${err.message}`); failed.push(name + ':far'); }
  }));
  return { loaded, failed };
}

let pending = null;
/** Every listed file, fetched once per page. */
export function loadJetFiles(base = JET_DIR) { return pending || (pending = fetchJetFiles(jetFiles(), base)); }
