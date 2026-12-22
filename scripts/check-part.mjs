// Checks a chassis model file against the car part standard (contracts.js set 8) before it goes into the game.
// node scripts/check-part.mjs path/to/chassis.glb      exit code 1 when the game would reject the file
import fs from 'node:fs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { readChassis } from '../src/garage/partStandard.js';
import { withoutTextures } from './model-info.mjs';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/check-part.mjs <chassis.glb>'); process.exit(2); }
const { bare } = withoutTextures(fs.readFileSync(file));
const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
const gltf = await loader.parseAsync(bare.buffer.slice(bare.byteOffset, bare.byteOffset + bare.length), '');
const { chassis, issues } = readChassis(gltf.scene);
for (const e of issues.errors) console.log('ERROR    ' + e);
for (const w of issues.warnings) console.log('warning  ' + w);
if (chassis) {
  const at = (p) => p.map((v) => v.toFixed(3)).join(', ');
  for (const [k, g] of Object.entries(chassis.pieces)) { g.computeBoundingBox(); const b = g.boundingBox; console.log(`piece    ${k}: ${g.index.count / 3} triangles, from (${at(b.min.toArray())}) to (${at(b.max.toArray())})`); }
  for (const p of chassis.panes) console.log(`glass    on ${p.piece}: opacity ${p.opacity.toFixed(2)}, ${p.geo.index.count / 3} triangles`);
  for (const [k, p] of Object.entries(chassis.mounts)) console.log(`mount    ${k}: (${at(p)})${chassis.seats[k] ? ' seat ' + JSON.stringify(chassis.seats[k]) : ''}`);
}
console.log(chassis ? 'OK: the game accepts this chassis.' : 'REJECTED: fix the errors above.');
process.exit(chassis ? 0 : 1);
