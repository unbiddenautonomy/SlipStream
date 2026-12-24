// Regenerates the MODEL_INFO table of src/render/modelKit.js from the files in public/models/.
// node scripts/model-info.mjs          prints the table
// node scripts/model-info.mjs --write  rewrites the block between the @model-info markers
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { shapeFromObject } from '../src/render/modelKit.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), DIR = path.join(ROOT, 'public/models');
/** kind and anchor per piece name (prefix match), for a file that holds one piece. */
const RULES = [['mesa', 'landform', 'ground'], ['butte', 'landform', 'ground'], ['canyon_wall', 'landform', 'ground'], ['peak', 'landform', 'ground'], ['ridge', 'landform', 'ground'],
  ['iceberg', 'landform', 'waterline'], ['sea_', 'landform', 'waterline'], ['headland', 'landform', 'waterline'], ['ice_block', 'rock', 'waterline'], ['ice_spire', 'rock', 'ground'],
  ['tower', 'building', 'ground'], ['arcology', 'building', 'ground'], ['tv_tower', 'building', 'ground'], ['pine', 'plant', 'ground'],
  ['scrub', 'plant', 'ground'], ['grass', 'plant', 'ground'], ['tree_', 'plant', 'ground'], ['rock_', 'rock', 'ground'],
  ['snow_pine', 'plant', 'ground'], ['snow_sapling', 'plant', 'ground'], ['snow_snag', 'plant', 'ground'], ['frost_', 'plant', 'ground'], ['snow_', 'rock', 'ground'], ['floe_', 'rock', 'ground'],
  ['quartz', 'rock', 'ground'], ['asteroid', 'rock', 'centre'], ['debris', 'rock', 'centre'], ['boulder', 'rock', 'centre']];
/** Files that hold several pieces, one per node: the kind of their pieces, and the anchor of each (default first). */
const KITS = { 'roadkit.glb': 'road', 'roadkit2.glb': 'road', 'obstacles.glb': 'obstacle', 'obstacles2.glb': 'obstacle' };
const DECK = new Set(['pier_cap', 'pier_shaft', 'pier_footing', 'pylon_cap', 'pylon_shaft', 'arch_span']);
/** Obstacle parts that move or hang: their origin is a pivot or a mounting face, not the road. */
const PARTS = new Set(['crusher_ram', 'crusher_head', 'turret_head', 'spinner_rotor', 'arch_corner', 'scan_emitter', 'truss_beam', 'checker_band', 'signal_box', 'camera_pod']);
const kitAnchor = (kind, id) => (PARTS.has(id) ? 'part' : kind === 'obstacle' ? 'surface' : DECK.has(id) ? 'deck' : id === 'lamp_post' ? 'roadside' : id === 'gantry_sign' ? 'span' : 'road');

/** A .glb's JSON chunk, parsed, and the same file without its textures (Node has no image decoder). */
export function withoutTextures(buf) {
  const n = buf.readUInt32LE(12), json = JSON.parse(buf.toString('utf8', 20, 20 + n)), bare = structuredClone(json);
  for (const k of ['images', 'textures', 'samplers']) delete bare[k];
  const strip = (o) => { for (const k of Object.keys(o)) { if (/Texture$/.test(k)) delete o[k]; else if (o[k] && typeof o[k] === 'object') strip(o[k]); } };
  (bare.materials || []).forEach(strip);
  for (const k of ['extensionsUsed', 'extensionsRequired']) if (bare[k]) bare[k] = bare[k].filter((e) => !/texture/i.test(e));
  let text = Buffer.from(JSON.stringify(bare)); text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const head = Buffer.from(buf.subarray(0, 20)), rest = buf.subarray(20 + n); head.writeUInt32LE(20 + text.length + rest.length, 8); head.writeUInt32LE(text.length, 12);
  return { json, bare: Buffer.concat([head, text, rest]) };
}

export async function readModels(dir = DIR) {
  const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  const out = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.glb')).sort()) {
    const { json, bare: buf } = withoutTextures(fs.readFileSync(path.join(dir, file)));
    const scene = (await loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '')).scene;
    const isKit = file in KITS, nodes = isKit ? scene.children.map((c) => c.name).sort() : [null];
    for (const node of nodes) {
      const id = node || file.replace(/\.glb$/, ''), rule = RULES.find((r) => id.startsWith(r[0]));
      const kind = isKit ? KITS[file] : rule[1], anchor = isKit ? kitAnchor(kind, id) : rule[2], lights = kind === 'building' || (!isKit && (json.materials || []).some((m) => m.name === 'glow'));
      const obj = node ? scene.getObjectByName(node) : scene;
      const shape = shapeFromObject(obj, { anchor, surfaces: [], accent: lights ? ['warn'] : [], rim: lights ? ['glow', 'glow2'] : [] }, id);
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]; let tris = 0;
      for (const g of [shape.body, shape.accent, shape.rim]) {
        if (!g) continue;
        const p = g.attributes.position; tris += g.index.count / 3;
        for (let i = 0; i < p.count; i++) for (let k = 0; k < 3; k++) { const v = p.getComponent(i, k); min[k] = Math.min(min[k], v); max[k] = Math.max(max[k], v); }
      }
      out.push({ id, file, node, kind, anchor, bound: shape.bound, size: max.map((v, k) => v - min[k]), tris, surfaces: shape.surfaces, lights, shape, json });
    }
  }
  return out;
}

const r = (v) => (v >= 20 ? Math.round(v * 10) / 10 : Math.round(v * 1000) / 1000);
export function tableOf(list) {
  return list.map((m) => {
    const s = `[${m.size.map(r).join(', ')}]`, surf = `[${m.surfaces.map((x) => `'${x}'`).join(', ')}]`;
    return m.node ? `  ${m.id}: kit('${m.file}', '${m.node}', '${m.kind}', '${m.anchor}', ${r(m.bound)}, ${s}, ${m.tris}, ${surf}),`
      : `  ${m.id}: info('${m.file}', '${m.kind}', '${m.anchor}', ${r(m.bound)}, ${s}, ${m.tris}, ${surf}${m.lights ? ', LIGHTS' : ''}),`;
  }).join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const table = tableOf(await readModels());
  if (process.argv.includes('--write')) {
    const f = path.join(ROOT, 'src/render/modelKit.js'), src = fs.readFileSync(f, 'utf8');
    fs.writeFileSync(f, src.replace(/(\/\/ @model-info-begin\n)[\s\S]*?(  \/\/ @model-info-end)/, `$1${table}\n$2`));
    console.log('modelKit.js updated');
  } else console.log(table);
}
