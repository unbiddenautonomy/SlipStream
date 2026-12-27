// Checks a part's model file against its standard before it goes into the game.
//   a car part (contracts.js set 8): a chassis (node `body`), a wheel (`wheel`), a reactor (`reactor`) or a wing (`wing`)
//   a jet part (contracts.js set 11): an airframe (node `airframe`), a wing (`jet_wing`), a nozzle (`jet_nozzle`) or a tail fin (`jet_fin`)
// node scripts/check-part.mjs path/to/part.glb      exit code 1 when the game would reject the file
import fs from 'node:fs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { CAR_BODY_NODE, CAR_PART_NODES, CAR_MOUNTS, JET_BODY_NODE, JET_PART_NODES, JET_MOUNTS, JET_FOOTPRINT, JET_FIT_SLACK } from '../src/contracts.js';
import { readChassis, readPart, partKind } from '../src/garage/partStandard.js';
import { readAirframe, readJetPart, jetPartKind } from '../src/garage/jetStandard.js';
import { withoutTextures } from './model-info.mjs';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/check-part.mjs <part.glb>'); process.exit(2); }
const { bare } = withoutTextures(fs.readFileSync(file));
const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
const gltf = await loader.parseAsync(bare.buffer.slice(bare.byteOffset, bare.byteOffset + bare.length), '');
const at = (p) => p.map((v) => v.toFixed(3)).join(', ');
const piece = (k, g) => { g.computeBoundingBox(); const b = g.boundingBox; console.log(`piece    ${k}: ${g.index.count / 3} triangles, from (${at(b.min.toArray())}) to (${at(b.max.toArray())})`); };
const jetKind = jetPartKind(gltf.scene);
if (jetKind) process.exit(checkJet(jetKind));
const kind = partKind(gltf.scene);
if (!kind) { console.log(`ERROR    no node named ${[CAR_BODY_NODE, ...Object.values(CAR_PART_NODES), JET_BODY_NODE, ...Object.values(JET_PART_NODES)].join(', ')}: the game cannot tell what this file is`); console.log('REJECTED: fix the errors above.'); process.exit(1); }
const r = kind === 'chassis' ? readChassis(gltf.scene) : readPart(kind, gltf.scene), part = kind === 'chassis' ? r.chassis : r.part;
for (const e of r.issues.errors) console.log('ERROR    ' + e);
for (const w of r.issues.warnings) console.log('warning  ' + w);
if (part && kind === 'chassis') {
  for (const [k, g] of Object.entries(part.pieces)) piece(k, g);
  for (const p of part.panes) console.log(`glass    on ${p.piece}: opacity ${p.opacity.toFixed(2)}, ${p.geo.index.count / 3} triangles`);
  for (const [k, p] of Object.entries(part.mounts)) console.log(`mount    ${k}: (${at(p)})${part.seats[k] ? ' seat ' + JSON.stringify(part.seats[k]) : ''}`);
  console.log(part.ownOnly.length ? `fit      takes only its own ${part.ownOnly.join(', ')} (own_only on the mount): no other car's are offered on it` : 'fit      takes every wheel set, reactor and wing (no own_only on a mount)');
  console.log(`kit      ${Object.keys(part.pieces).filter((k) => k !== 'body').join(', ') || 'no pieces'}: the Body tab shows these slots and no others`);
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
if (part && kind !== 'chassis') console.log(part.ownOnly ? 'fit      goes only on the car it was made for (own_only on its node)' : 'fit      goes on every car whose mount allows it (no own_only on its node)');
console.log(part ? `OK: the game accepts this ${what}.` : 'REJECTED: fix the errors above.');
process.exit(part ? 0 : 1);

/** A jet part: what the game reads from it, and how it is fitted. Returns the exit code. */
function checkJet(kind) {
  const r = kind === 'airframe' ? readAirframe(gltf.scene) : readJetPart(kind, gltf.scene), part = kind === 'airframe' ? r.airframe : r.part;
  for (const e of r.issues.errors) console.log('ERROR    ' + e);
  for (const w of r.issues.warnings) console.log('warning  ' + w);
  const deg = (rad) => (rad * 180 / Math.PI).toFixed(1) + ' degrees', P = JET_FOOTPRINT, S = JET_FIT_SLACK, W = JET_MOUNTS.wing.seat, F = JET_MOUNTS.fin.seat, E = JET_MOUNTS.engine.seat;
  /** How far a mount leans its part from upright, from its marker's rotation. */
  const lean = (q) => deg(Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (q[0] * q[0] + q[2] * q[2])))));
  if (part && kind === 'airframe') {
    for (const [k, g] of Object.entries(part.pieces)) piece(k, g);
    for (const p of part.panes) console.log(`glass    on ${p.piece}: opacity ${p.opacity.toFixed(2)}, ${p.geo.index.count / 3} triangles`);
    if (part.brake) { piece('airbrake (about its hinge)', part.brake.geo); console.log(`hinge    (${at(part.brake.pos)}), opens ${deg(part.brake.open)}`); } else console.log('note     no kit_airbrake: this jet has no air brake to open');
    console.log(`extent   from (${at(part.box.min)}) to (${at(part.box.max)}). A jet is hit as a box from z = ${P.nose} to ${P.tail}, ${2 * P.halfSpan} m wide with its wings, from y = ${P.belly} to ${P.top}`);
    const M = part.mounts;
    if (M.wing) console.log(`mount    wing (left; the right is its mirror image): (${at(M.wing.pos)}) chord ${M.wing.chord}. A wing is drawn no further out than x = ${(P.halfSpan + S).toFixed(2)}: ${(P.halfSpan + S + M.wing.pos[0]).toFixed(2)} m of reach from here`); else console.log('mount    no mount_wing_l: this jet has no wing slot');
    for (const f of M.fins) console.log(`mount    fin ${f.pair ? '(left of a pair)' : '(single, on the centre line)'}: (${at(f.pos)}) chord ${f.chord}, leans ${lean(f.quat)}. A fin is drawn no higher than y = ${(P.top + S).toFixed(2)}`);
    if (!M.fins.length) console.log('mount    no fin marker: this jet has no tail fin slot');
    M.engines.forEach((e, i) => console.log(`mount    engine ${i + 1}: (${at(e.pos)}) radius ${e.radius}`));
    console.log(`engines  ${M.engines.length}, ${part.shape} faces: a flame is drawn at each, and only ${part.shape} nozzles of other jets are offered`);
    console.log(part.ownOnly.length ? `fit      takes only its own ${part.ownOnly.join(', ')} (own_only on the mount): no other jet's are offered on it` : 'fit      takes the wings, nozzles and fins of other jets where it has the mount (no own_only on a mount)');
    console.log(`kit      ${[...Object.keys(part.pieces).filter((k) => k !== 'body'), ...(part.brake ? ['airbrake'] : [])].join(', ') || 'no pieces'}: the Body tab offers a choice for foreplanes and belly pieces only`);
  } else if (part && kind === 'wings') {
    piece('jet_wing (the left wing)', part.geo);
    console.log(`size     root chord ${part.chord.toFixed(3)}, reaches ${part.reach.toFixed(3)} m out. Standard seat: ${JSON.stringify(W)}`);
    console.log(part.sweep > 0 ? `sweep    ${deg(part.sweep)} back in Overdrive, about the pivot at (${at(part.pivot)})` : 'sweep    none: the wing is fixed');
    console.log(`tip      (${at(part.tip)}): where the wingtip vapour leaves`);
    console.log('note     drawn twice, mirrored for the right side, scaled to the chord of the airframe\'s wing face and shrunk further where it would pass the half span');
  } else if (part && kind === 'nozzle') {
    piece('jet_nozzle', part.geo);
    console.log(`size     radius ${part.radius.toFixed(3)} (half the height of its front face), ${part.length.toFixed(3)} m long, ${part.shape}. Standard seat: ${JSON.stringify(E)}`);
    console.log(`flame    leaves (${at(part.flame.pos)}), ${(2 * part.flame.r * part.flame.sx).toFixed(3)} m wide and ${(2 * part.flame.r * part.flame.sy).toFixed(3)} m high`);
    console.log(part.gimbal > 0 ? `gimbal   tilts up to ${deg(part.gimbal)} with the stick` : 'gimbal   none: the nozzle is fixed');
    console.log(`note     drawn once per engine, scaled to the height of the engine face; it goes on ${part.shape} engine faces only`);
  } else if (part) {
    piece('jet_fin (the left fin, upright)', part.geo);
    console.log(`size     base chord ${part.chord.toFixed(3)}, ${part.height.toFixed(3)} m high. Standard seat: ${JSON.stringify(F)}`);
    console.log('note     stands as its mount stands (the lean is the airframe\'s), mirrored for the right side, scaled to the chord of the base and shrunk further where it would stand above the jet\'s box');
  }
  const what = { airframe: 'airframe', wings: 'jet wing', nozzle: 'jet nozzle', fins: 'jet tail fin' }[kind];
  if (part && kind !== 'airframe') console.log(part.ownOnly ? 'fit      goes only on the jet it was made for (own_only on its node)' : 'fit      goes on every jet whose mount allows it (no own_only on its node)');
  console.log(part ? `OK: the game accepts this ${what}.` : 'REJECTED: fix the errors above.');
  return part ? 0 : 1;
}
