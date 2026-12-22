// Checks a car part's model file against the car part standard (contracts.js set 8) before it goes into the game:
// a chassis (node `body`), a wheel (`wheel`), a reactor (`reactor`) or a wing (`wing`).
// node scripts/check-part.mjs path/to/part.glb      exit code 1 when the game would reject the file
import fs from 'node:fs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { CAR_BODY_NODE, CAR_PART_NODES, CAR_MOUNTS } from '../src/contracts.js';
import { readChassis, readPart, partKind } from '../src/garage/partStandard.js';
import { withoutTextures } from './model-info.mjs';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/check-part.mjs <part.glb>'); process.exit(2); }
const { bare } = withoutTextures(fs.readFileSync(file));
const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
const gltf = await loader.parseAsync(bare.buffer.slice(bare.byteOffset, bare.byteOffset + bare.length), '');
const kind = partKind(gltf.scene);
if (!kind) { console.log(`ERROR    no node named ${[CAR_BODY_NODE, ...Object.values(CAR_PART_NODES)].join(', ')}: the game cannot tell what this file is`); console.log('REJECTED: fix the errors above.'); process.exit(1); }
const r = kind === 'chassis' ? readChassis(gltf.scene) : readPart(kind, gltf.scene), part = kind === 'chassis' ? r.chassis : r.part;
for (const e of r.issues.errors) console.log('ERROR    ' + e);
for (const w of r.issues.warnings) console.log('warning  ' + w);
const at = (p) => p.map((v) => v.toFixed(3)).join(', ');
const piece = (k, g) => { g.computeBoundingBox(); const b = g.boundingBox; console.log(`piece    ${k}: ${g.index.count / 3} triangles, from (${at(b.min.toArray())}) to (${at(b.max.toArray())})`); };
if (part && kind === 'chassis') {
  for (const [k, g] of Object.entries(part.pieces)) piece(k, g);
  for (const p of part.panes) console.log(`glass    on ${p.piece}: opacity ${p.opacity.toFixed(2)}, ${p.geo.index.count / 3} triangles`);
  for (const [k, p] of Object.entries(part.mounts)) console.log(`mount    ${k}: (${at(p)})${part.seats[k] ? ' seat ' + JSON.stringify(part.seats[k]) : ''}`);
} else if (part && kind === 'wheels') {
  piece('wheel (spins)', part.spin); if (part.fixed) piece('wheel_fixed', part.fixed);
  console.log(`size     radius ${part.R}, width ${part.W}. Standard seats: front ${JSON.stringify(CAR_MOUNTS.wheel_fr.seat)}, rear ${JSON.stringify(CAR_MOUNTS.wheel_rr.seat)}`);
  console.log('note     drawn four times on every car, scaled in radius and width to each seat, mirrored for the left side');
} else if (part && kind === 'reactor') {
  piece('reactor', part.geo);
  console.log(`size     width ${part.width}, height ${part.height}, depth ${part.depth}; reaches ${part.exit.toFixed(3)} behind its origin. Standard seat: ${JSON.stringify(CAR_MOUNTS.reactor.seat)}`);
  for (const f of part.flames) console.log(`nozzle   (${at(f.pos)}) radius ${f.r}`);
} else if (part) {
  piece('wing', part.rear); if (part.flap) { piece('flap (in its own space)', part.flap.geo); console.log(`hinge    (${at(part.flap.pos)})`); }
  console.log(`size     base width ${part.width}, length ${part.length}. Standard pad: ${JSON.stringify(CAR_MOUNTS.wing.seat)}`);
  console.log(`extent   from (${at(part.box.min)}) to (${at(part.box.max)}) around the mount: on a car it must stay below y = 0.75, ahead of z = 2.09 and within x = 0.9`);
}
const what = { chassis: 'chassis', wheels: 'wheel', reactor: 'reactor', wing: 'wing' }[kind];
console.log(part ? `OK: the game accepts this ${what}.` : 'REJECTED: fix the errors above.');
process.exit(part ? 0 : 1);
