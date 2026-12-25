// src/render/modelKit.js — the modelled environment kit: pieces built in Blender and shipped as .glb files in
// public/models/ (meshopt-compressed; the Blender scripts live with the art samples, outside the repository).
//
// MODEL_INFO[id] -> { file, node?, kind, anchor, bound, size, tris, surfaces, accent?, rim? }   static, no file is read
// MODEL_SURFACES[name] -> a surface spec ({ kind, style, env? }) to use when a theme kit has none for that surface
// loadModels(ids?, base?, onStep?) -> Promise<{ loaded, failed }>   fetches and converts the pieces once; later calls reuse them
// modelsUsedBy(kits) -> ids                             the pieces a list of scenery kits asks for (prop ids, kit.models)
// modelShape(id) -> { body, accent, rim, surfaces, maps, anchor, bound, model } | null   null until the piece has loaded
// shapeFromObject(object, info, id) -> the same shape from a loaded glTF node (pure; the Node test uses it)
// adoptModel(id, object) -> shape                         converts and caches one piece from its loaded node
// disposeModels()                                          frees the converted geometries (tests)
//
// A shape plugs into scenery.js like a PROP_SHAPES entry, with three differences:
//   * it is in real metres (a mesa is 350 m across), not fitted to a unit bound: MODEL_INFO gives bound and size;
//   * `body` is indexed and carries a `color` attribute: baked ambient occlusion on every piece, and on rock and ice the
//     base colour as well (strata bands, snow, blue ice). The surface material multiplies it in (vertexColors);
//   * the geometries are shared by every caller and stay cached for the life of the page. Disposing one only frees its
//     GPU buffers, which upload again on the next draw.
// `body` has one geometry group per entry of `surfaces`. `accent` is the warning lights (or null) and `rim` the lit trim
// (edge strips, energy rings; it keeps `color`, the hue and brightness of each strip), both without groups. UVs are in
// metres (box-projected; a window wall's v runs up from the ground, so the 3 m grid lines up at the corners).
//
// A piece with the surface 'baked' (asteroids, crystals) was sculpted at about 650 000 vertices and baked onto a light
// mesh: its colour, relief, gloss and glow textures are inside its .glb, `maps.baked` = { map, normalMap, orm,
// emissiveMap }, its UVs run 0 to 1, and modelMaterials.js bakedMaterial draws it. No other piece has `maps`. debris_* is
// the same stone and quartz as small broken pieces on 206 to 280 triangles, for drifting by the hundred.
//
// anchor says where the origin is: 'ground' (stands on the ground, sinks a few metres into it), 'waterline' (y = 0 is the
// sea), 'centre' (unit-size rock: scale it up, tumble it), 'road' (road-edge piece for the RIGHT edge: road at -x, +z
// along the road, y = 0 at the road surface, 4 m long; turn it half a turn for the left edge), 'roadside' (one item at
// the right edge, same axes), 'span' (crosses a 26 m road: origin on the centre line at road level), 'deck' (hangs from
// the deck: origin at the top centre; pier_shaft and pylon_shaft are 1 m tall, scale y to the height needed; arch_span
// runs 44 m along z), 'surface' (an obstacle: origin on the road surface under it, +z along the road), 'part' (a moving or
// hanging part of an obstacle, placed by code: see OBSTACLE_PARTS below for where each origin is).
// kind is 'landform', 'building', 'rock', 'plant', 'road' or 'obstacle'. Unit-size pieces (bound near 1 to 3 m: rocks,
// boulders, ice blocks, quartz, ice spires) are meant to be scaled up; everything else is real size.
//
// The verge set (scrub_*, grass_*, tree_*, rock_*) is dry-country scatter for beside the road: 150 to 310 triangles each, up
// to 800 for a tree, one surface each (tree_juniper_a has two), nothing alpha-tested or seen only from one side but the
// leaves on a bush's opaque body. Feet reach 0.05 to 0.25 m under the ground, so they may stand on a slope.
// The arctic verge set (snow_*, frost_*, floe_*) follows the same rules: 120 to 340 triangles, up to 750 for a tree, one
// surface each, or two where snow lies on the piece (needles, granite or floe under 'snow'). Its feet reach up to 0.46 m down.
import { BufferGeometry, Float32BufferAttribute, Matrix3, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Where the files are, relative to the page (vite serves public/ at the base). */
export const MODEL_DIR = 'models/';

const info = (file, kind, anchor, bound, size, tris, surfaces, extra = {}) => Object.freeze({ file, kind, anchor, bound, size: Object.freeze(size), tris, surfaces: Object.freeze(surfaces), ...extra });
const kit = (file, node, kind, anchor, bound, size, tris, surfaces) => info(file, kind, anchor, bound, size, tris, surfaces, { node });
const LIGHTS = Object.freeze({ accent: Object.freeze(['warn']), rim: Object.freeze(['glow', 'glow2']) });

/**
 * Every piece: file (and node inside it), bound (largest distance from the origin to a vertex, metres), size (x, y, z
 * extent, metres), triangle count and surface names in group order. Generated by `node scripts/model-info.mjs`; the
 * models test checks it against the files.
 */
export const MODEL_INFO = Object.freeze({
  // @model-info-begin
  arcology_a: info('arcology_a.glb', 'building', 'ground', 322.9, [304.2, 322.9, 304.2], 4494, ['slit', 'fin', 'curtain', 'clad', 'roof', 'steel'], LIGHTS),
  asteroid_a: info('asteroid_a.glb', 'rock', 'centre', 1.052, [1.879, 1.785, 1.934], 3000, ['baked']),
  asteroid_b: info('asteroid_b.glb', 'rock', 'centre', 0.999, [1.568, 1.918, 1.509], 3000, ['baked']),
  asteroid_c: info('asteroid_c.glb', 'rock', 'centre', 0.991, [1.861, 1.362, 1.536], 3000, ['baked']),
  asteroid_d: info('asteroid_d.glb', 'rock', 'centre', 1.082, [1.898, 1.731, 1.892], 3000, ['baked']),
  boulder_a: info('boulder_a.glb', 'rock', 'centre', 0.83, [1.384, 0.99, 1.37], 700, ['rock']),
  boulder_b: info('boulder_b.glb', 'rock', 'centre', 1.043, [1.705, 0.973, 1.669], 698, ['rock']),
  boulder_c: info('boulder_c.glb', 'rock', 'centre', 0.92, [1.703, 0.785, 0.957], 700, ['rock']),
  butte_a: info('butte_a.glb', 'landform', 'ground', 123.2, [188.9, 127.2, 176.3], 7999, ['strata']),
  canyon_wall_a: info('canyon_wall_a.glb', 'landform', 'ground', 206.4, [405.4, 102.2, 161.8], 12000, ['strata']),
  canyon_wall_b: info('canyon_wall_b.glb', 'landform', 'ground', 151.5, [295.4, 77.4, 146.4], 8999, ['strata']),
  debris_a: info('debris_a.glb', 'rock', 'centre', 1.088, [1.662, 1.764, 1.703], 280, ['baked']),
  debris_b: info('debris_b.glb', 'rock', 'centre', 1.058, [1.89, 1.491, 1.635], 280, ['baked']),
  debris_c: info('debris_c.glb', 'rock', 'centre', 0.974, [1.066, 1.852, 1.048], 280, ['baked']),
  debris_d: info('debris_d.glb', 'rock', 'centre', 1.052, [1.882, 1.503, 1.465], 280, ['baked']),
  debris_e: info('debris_e.glb', 'rock', 'centre', 1.14, [1.855, 1.638, 1.375], 280, ['baked']),
  debris_quartz_a: info('debris_quartz_a.glb', 'rock', 'centre', 0.917, [1.352, 1.715, 0.891], 250, ['baked']),
  debris_quartz_b: info('debris_quartz_b.glb', 'rock', 'centre', 0.862, [1.103, 1.577, 1.304], 250, ['baked']),
  debris_quartz_c: info('debris_quartz_c.glb', 'rock', 'centre', 0.941, [1.144, 1.769, 0.783], 206, ['baked']),
  floe_ridge_a: info('floe_ridge_a.glb', 'rock', 'ground', 2.126, [4.102, 1.769, 2.967], 268, ['floe', 'snow']),
  floe_ridge_b: info('floe_ridge_b.glb', 'rock', 'ground', 1.796, [3.185, 2.222, 2.673], 219, ['floe', 'snow']),
  floe_rubble_a: info('floe_rubble_a.glb', 'rock', 'ground', 1.4, [2.069, 0.66, 2.31], 214, ['floe']),
  floe_rubble_b: info('floe_rubble_b.glb', 'rock', 'ground', 0.921, [1.348, 0.297, 1.699], 210, ['floe']),
  floe_sheet_a: info('floe_sheet_a.glb', 'rock', 'ground', 3.29, [6.145, 0.864, 4.825], 206, ['floe', 'snow']),
  floe_sheet_b: info('floe_sheet_b.glb', 'rock', 'ground', 4.821, [8.398, 1.003, 7.256], 238, ['floe', 'snow']),
  floe_slab_a: info('floe_slab_a.glb', 'rock', 'ground', 1.5, [2.645, 0.889, 2.138], 206, ['floe']),
  frost_brush_a: info('frost_brush_a.glb', 'plant', 'ground', 1.5, [1.748, 1.518, 1.997], 282, ['bark']),
  frost_brush_b: info('frost_brush_b.glb', 'plant', 'ground', 1.131, [1.498, 0.951, 1.411], 255, ['bark']),
  frost_brush_c: info('frost_brush_c.glb', 'plant', 'ground', 2.405, [2.39, 2.473, 2.072], 318, ['bark']),
  frost_grass_a: info('frost_grass_a.glb', 'plant', 'ground', 0.792, [1.072, 0.813, 1.176], 248, ['foliage']),
  frost_grass_b: info('frost_grass_b.glb', 'plant', 'ground', 0.693, [1.082, 0.497, 0.99], 236, ['foliage']),
  grass_a: info('grass_a.glb', 'plant', 'ground', 0.83, [1.017, 0.867, 1.108], 290, ['foliage']),
  grass_b: info('grass_b.glb', 'plant', 'ground', 0.638, [1.085, 0.408, 1.017], 292, ['foliage']),
  grass_c: info('grass_c.glb', 'plant', 'ground', 0.537, [0.682, 0.552, 0.701], 188, ['foliage']),
  headland_a: info('headland_a.glb', 'landform', 'waterline', 465.1, [869.7, 147.2, 620.8], 11999, ['strata']),
  headland_b: info('headland_b.glb', 'landform', 'waterline', 210, [399.7, 105.5, 354], 9000, ['strata']),
  ice_block_a: info('ice_block_a.glb', 'rock', 'waterline', 0.956, [1.531, 1.094, 1.179], 1400, ['ice']),
  ice_block_b: info('ice_block_b.glb', 'rock', 'waterline', 1.043, [1.252, 1.507, 1.001], 1400, ['ice']),
  ice_block_c: info('ice_block_c.glb', 'rock', 'waterline', 1.021, [1.06, 0.873, 1.524], 1400, ['ice']),
  ice_spire_a: info('ice_spire_a.glb', 'rock', 'ground', 3.397, [1.789, 3.556, 1.649], 228, ['ice']),
  ice_spire_b: info('ice_spire_b.glb', 'rock', 'ground', 3.398, [2.517, 3.585, 2.053], 304, ['ice']),
  iceberg_a: info('iceberg_a.glb', 'landform', 'waterline', 94.3, [186.4, 36.2, 121.3], 9000, ['ice']),
  iceberg_b: info('iceberg_b.glb', 'landform', 'waterline', 54.9, [92.5, 44.9, 70.6], 5999, ['ice']),
  iceberg_c: info('iceberg_c.glb', 'landform', 'waterline', 144.7, [282, 31.1, 153.5], 9999, ['ice']),
  iceberg_d: info('iceberg_d.glb', 'landform', 'waterline', 73.9, [107.1, 71.1, 82.3], 8000, ['ice']),
  mesa_a: info('mesa_a.glb', 'landform', 'ground', 189.3, [355.9, 102.7, 270.6], 12000, ['strata']),
  mesa_b: info('mesa_b.glb', 'landform', 'ground', 159.4, [315.1, 127.4, 290.3], 10999, ['strata']),
  barricade: kit('obstacles.glb', 'barricade', 'obstacle', 'surface', 2.647, [3.4, 2.121, 1.78], 261, ['paint', 'steel', 'concrete']),
  barrier_arm_base: kit('obstacles.glb', 'barrier_arm_base', 'obstacle', 'surface', 5.469, [6.35, 1.22, 1.7], 288, ['steel', 'paint']),
  barrier_arm_boom: kit('obstacles.glb', 'barrier_arm_boom', 'obstacle', 'surface', 6.002, [5.8, 0.22, 0.18], 100, ['paint', 'rubber']),
  barrier_water: kit('obstacles.glb', 'barrier_water', 'obstacle', 'surface', 1.37, [1.97, 0.99, 0.53], 784, ['plastic', 'shadow']),
  bollard: kit('obstacles.glb', 'bollard', 'obstacle', 'surface', 1.081, [0.34, 1.08, 0.34], 226, ['steel', 'paint']),
  cone: kit('obstacles.glb', 'cone', 'obstacle', 'surface', 0.751, [0.38, 0.75, 0.38], 142, ['rubber', 'paint']),
  container: kit('obstacles.glb', 'container', 'obstacle', 'surface', 4.169, [2.44, 2.59, 6.06], 716, ['container', 'steel', 'galv']),
  island_divider: kit('obstacles.glb', 'island_divider', 'obstacle', 'surface', 3.109, [1.4, 1.7, 6], 79, ['concrete', 'paint', 'galv']),
  ramp_steel: kit('obstacles.glb', 'ramp_steel', 'obstacle', 'surface', 4.575, [5.24, 1.575, 7.5], 570, ['plate', 'shadow', 'paint', 'galv', 'steel']),
  speed_bump: kit('obstacles.glb', 'speed_bump', 'obstacle', 'surface', 2.042, [3.984, 0.1, 0.9], 144, ['paint']),
  arch_corner: kit('obstacles2.glb', 'arch_corner', 'obstacle', 'part', 2.398, [2.16, 1.81, 1.12], 184, ['metal', 'glow']),
  barricade_slats: kit('obstacles2.glb', 'barricade_slats', 'obstacle', 'surface', 2.838, [3.6, 2.322, 2.07], 1124, ['paint', 'metal', 'concrete']),
  beacon: kit('obstacles2.glb', 'beacon', 'obstacle', 'surface', 0.262, [0.162, 0.26, 0.17], 116, ['paint', 'lamp']),
  cable_bump: kit('obstacles2.glb', 'cable_bump', 'obstacle', 'surface', 2.181, [4.18, 0.172, 1.24], 384, ['rubber', 'paint']),
  camera_pod: kit('obstacles2.glb', 'camera_pod', 'obstacle', 'part', 0.639, [0.23, 0.56, 0.56], 152, ['metal', 'paint', 'glass']),
  checker_band: kit('obstacles2.glb', 'checker_band', 'obstacle', 'part', 2.01, [4, 0.2, 0.016], 488, ['paint']),
  crusher_head: kit('obstacles2.glb', 'crusher_head', 'obstacle', 'part', 1.35, [0.8, 2.03, 2.05], 472, ['metal', 'warn']),
  crusher_housing: kit('obstacles2.glb', 'crusher_housing', 'obstacle', 'surface', 2.716, [2.75, 2.66, 2.24], 612, ['metal', 'paint', 'lamp']),
  crusher_ram: kit('obstacles2.glb', 'crusher_ram', 'obstacle', 'part', 1.044, [1, 0.58, 0.58], 24, ['metal']),
  gate_post: kit('obstacles2.glb', 'gate_post', 'obstacle', 'surface', 3.045, [1.219, 3.14, 1.219], 998, ['metal', 'warn']),
  grate_trap: kit('obstacles2.glb', 'grate_trap', 'obstacle', 'surface', 2.065, [3.74, 0.24, 1.88], 742, ['metal', 'paint', 'shadow', 'glow2']),
  hazard_board: kit('obstacles2.glb', 'hazard_board', 'obstacle', 'surface', 1.121, [2.2, 0.1, 0.42], 48, ['paint']),
  jersey_block: kit('obstacles2.glb', 'jersey_block', 'obstacle', 'surface', 1.463, [0.632, 0.925, 2.406], 172, ['paint', 'shadow', 'metal', 'concrete']),
  junction_box: kit('obstacles2.glb', 'junction_box', 'obstacle', 'surface', 1.914, [2.48, 1.45, 0.84], 580, ['metal', 'shadow', 'paint', 'rubber', 'concrete']),
  pothole: kit('obstacles2.glb', 'pothole', 'obstacle', 'surface', 2.325, [4.271, 0.378, 3.454], 1304, ['paint', 'concrete']),
  ramp_bridge: kit('obstacles2.glb', 'ramp_bridge', 'obstacle', 'surface', 7.332, [5.219, 3.135, 12.6], 1188, ['metal', 'paint', 'glow']),
  ramp_flip: kit('obstacles2.glb', 'ramp_flip', 'obstacle', 'surface', 6.311, [5.201, 2.972, 6.6], 1604, ['metal', 'paint', 'lamp']),
  ramp_neon: kit('obstacles2.glb', 'ramp_neon', 'obstacle', 'surface', 4.713, [5.64, 1.944, 6.85], 588, ['paint', 'metal', 'glow']),
  scan_emitter: kit('obstacles2.glb', 'scan_emitter', 'obstacle', 'part', 0.599, [0.941, 0.35, 0.6], 68, ['glow', 'metal']),
  signal_box: kit('obstacles2.glb', 'signal_box', 'obstacle', 'part', 1.328, [2.04, 0.84, 0.43], 370, ['metal', 'paint', 'lamp']),
  spinner_base: kit('obstacles2.glb', 'spinner_base', 'obstacle', 'surface', 1.15, [1.796, 1.05, 1.796], 872, ['paint', 'metal', 'lamp']),
  spinner_rotor: kit('obstacles2.glb', 'spinner_rotor', 'obstacle', 'part', 3.335, [5.95, 0.53, 5.178], 960, ['metal', 'lamp', 'paint']),
  truss_beam: kit('obstacles2.glb', 'truss_beam', 'obstacle', 'part', 2.243, [4.06, 0.9, 0.9], 336, ['metal']),
  truss_leg: kit('obstacles2.glb', 'truss_leg', 'obstacle', 'surface', 7.039, [1.6, 7.4, 1.6], 740, ['metal', 'paint', 'concrete']),
  turret_base: kit('obstacles2.glb', 'turret_base', 'obstacle', 'surface', 1.991, [1.478, 2.05, 1.478], 696, ['paint', 'metal', 'lamp']),
  turret_head: kit('obstacles2.glb', 'turret_head', 'obstacle', 'part', 1.234, [2.33, 0.71, 1.194], 676, ['metal', 'warn']),
  turret_island: kit('obstacles2.glb', 'turret_island', 'obstacle', 'surface', 2.627, [3.208, 0.704, 5.008], 192, ['concrete', 'shadow']),
  peak_alpine_a: info('peak_alpine_a.glb', 'landform', 'ground', 630.7, [1143.3, 402.8, 1154], 12000, ['rock']),
  peak_polar_a: info('peak_polar_a.glb', 'landform', 'ground', 546.7, [982.9, 365, 995.7], 11000, ['rock']),
  pine_a: info('pine_a.glb', 'plant', 'ground', 15, [5.752, 15.6, 5.894], 328, ['bark', 'foliage']),
  pine_b: info('pine_b.glb', 'plant', 'ground', 10.5, [7.276, 11.1, 7.617], 256, ['bark', 'foliage']),
  pine_c: info('pine_c.glb', 'plant', 'ground', 22, [6.285, 22.6, 6.018], 436, ['bark', 'foliage']),
  quartz_a: info('quartz_a.glb', 'rock', 'ground', 3.133, [6.17, 4.51, 6.065], 7991, ['baked'], LIGHTS),
  quartz_b: info('quartz_b.glb', 'rock', 'ground', 2.698, [2.478, 3.855, 2.588], 3049, ['baked']),
  quartz_c: info('quartz_c.glb', 'rock', 'ground', 2.222, [2.655, 3.013, 2.491], 3927, ['baked']),
  ridge_alpine_a: info('ridge_alpine_a.glb', 'landform', 'ground', 935.2, [1782.7, 312.5, 893], 11999, ['rock']),
  barrier_jersey: kit('roadkit.glb', 'barrier_jersey', 'road', 'road', 2.143, [0.62, 0.81, 3.976], 180, ['concrete', 'shadow']),
  pier_cap: kit('roadkit.glb', 'pier_cap', 'road', 'deck', 8.144, [15.962, 3.7, 2.599], 464, ['concrete', 'steel']),
  pier_footing: kit('roadkit.glb', 'pier_footing', 'road', 'deck', 4.397, [7.2, 1.4, 4.8], 38, ['concrete']),
  pier_shaft: kit('roadkit.glb', 'pier_shaft', 'road', 'deck', 2.552, [4.4, 1, 2.2], 16, ['concrete']),
  pylon_cap: kit('roadkit.glb', 'pylon_cap', 'road', 'deck', 8.074, [16.1, 3.4, 1.12], 180, ['panel', 'glow']),
  pylon_shaft: kit('roadkit.glb', 'pylon_shaft', 'road', 'deck', 1.414, [2, 1, 1.12], 36, ['panel', 'glow']),
  rail_neon: kit('roadkit.glb', 'rail_neon', 'road', 'road', 2.089, [0.514, 0.868, 3.97], 244, ['panel', 'glow', 'frame']),
  rail_parapet: kit('roadkit.glb', 'rail_parapet', 'road', 'road', 2.315, [0.5, 1.465, 4], 268, ['concrete', 'galv']),
  rail_wbeam: kit('roadkit.glb', 'rail_wbeam', 'road', 'road', 2.123, [0.4, 1.41, 4], 212, ['galv', 'steel', 'reflector']),
  arch_span: kit('roadkit2.glb', 'arch_span', 'road', 'deck', 32, [8.997, 22.9, 44], 1324, ['concrete']),
  gantry_sign: kit('roadkit2.glb', 'gantry_sign', 'road', 'span', 17.56, [30.5, 9.961, 1.999], 800, ['galv', 'concrete', 'sign']),
  lamp_post: kit('roadkit2.glb', 'lamp_post', 'road', 'roadside', 10.806, [4.06, 10.78, 0.34], 154, ['galv', 'steel', 'lamp']),
  rock_chunk_a: info('rock_chunk_a.glb', 'rock', 'ground', 1.327, [2.003, 1.04, 1.813], 206, ['sandstone']),
  rock_chunk_b: info('rock_chunk_b.glb', 'rock', 'ground', 0.799, [1.123, 0.818, 1.152], 157, ['sandstone']),
  rock_chunk_c: info('rock_chunk_c.glb', 'rock', 'ground', 1.172, [1.483, 1.223, 1.302], 186, ['sandstone']),
  rock_rubble_a: info('rock_rubble_a.glb', 'rock', 'ground', 1.226, [2.112, 0.503, 2.202], 249, ['sandstone']),
  rock_rubble_b: info('rock_rubble_b.glb', 'rock', 'ground', 0.874, [1.313, 0.422, 1.555], 208, ['sandstone']),
  rock_slab_a: info('rock_slab_a.glb', 'rock', 'ground', 1.328, [2.2, 0.813, 1.332], 230, ['sandstone']),
  rock_slab_b: info('rock_slab_b.glb', 'rock', 'ground', 1.184, [1.75, 0.642, 2.104], 177, ['sandstone']),
  scrub_a: info('scrub_a.glb', 'plant', 'ground', 1.014, [1.342, 0.935, 1.677], 310, ['leafage']),
  scrub_b: info('scrub_b.glb', 'plant', 'ground', 1.049, [1.805, 0.673, 1.46], 305, ['leafage']),
  scrub_c: info('scrub_c.glb', 'plant', 'ground', 1.004, [1.438, 0.878, 1.32], 246, ['bark']),
  sea_cliff_a: info('sea_cliff_a.glb', 'landform', 'waterline', 182.2, [325.5, 80.9, 265.8], 11000, ['strata']),
  sea_stack_a: info('sea_stack_a.glb', 'landform', 'waterline', 48.6, [80.5, 58.1, 68.6], 4000, ['strata']),
  snow_bank_a: info('snow_bank_a.glb', 'rock', 'ground', 1.944, [3.869, 0.851, 1.873], 243, ['snow']),
  snow_drift_a: info('snow_drift_a.glb', 'rock', 'ground', 3.046, [5.572, 0.744, 3.112], 120, ['snow']),
  snow_drift_b: info('snow_drift_b.glb', 'rock', 'ground', 3.676, [4.904, 0.445, 3.363], 192, ['snow']),
  snow_pine_a: info('snow_pine_a.glb', 'plant', 'ground', 10.5, [5.13, 10.75, 5.288], 695, ['needles', 'snow']),
  snow_pine_b: info('snow_pine_b.glb', 'plant', 'ground', 7.2, [4.65, 7.45, 5.138], 695, ['needles', 'snow']),
  snow_pine_c: info('snow_pine_c.glb', 'plant', 'ground', 14.502, [4.934, 14.75, 4.941], 749, ['needles', 'snow']),
  snow_rock_a: info('snow_rock_a.glb', 'rock', 'ground', 1.827, [3.338, 1.35, 2.679], 241, ['granite', 'snow']),
  snow_rock_b: info('snow_rock_b.glb', 'rock', 'ground', 1.154, [1.935, 0.955, 1.425], 211, ['granite', 'snow']),
  snow_rock_c: info('snow_rock_c.glb', 'rock', 'ground', 2.035, [3.451, 1.437, 2.314], 245, ['granite', 'snow']),
  snow_sapling_a: info('snow_sapling_a.glb', 'plant', 'ground', 2.305, [1.444, 2.55, 1.682], 335, ['needles', 'snow']),
  snow_snag_a: info('snow_snag_a.glb', 'plant', 'ground', 3.964, [3.557, 3.81, 2.624], 644, ['bark']),
  tower_block: info('tower_block.glb', 'building', 'ground', 106, [83.5, 105.9, 53.5], 3294, ['curtain', 'concrete', 'slit', 'fin', 'roof', 'clad', 'steel'], LIGHTS),
  tower_needle: info('tower_needle.glb', 'building', 'ground', 504.9, [69.5, 504.9, 69.5], 5814, ['curtain', 'concrete', 'slit', 'fin', 'roof', 'clad', 'steel'], LIGHTS),
  tower_octa: info('tower_octa.glb', 'building', 'ground', 324.9, [60.8, 324.9, 60.8], 5438, ['curtain', 'concrete', 'slit', 'fin', 'roof', 'steel', 'clad'], LIGHTS),
  tower_setback: info('tower_setback.glb', 'building', 'ground', 250.9, [51.5, 250.9, 51.5], 3474, ['curtain', 'concrete', 'slit', 'fin', 'roof', 'clad', 'steel'], LIGHTS),
  tower_slab: info('tower_slab.glb', 'building', 'ground', 214.1, [65.5, 213.9, 35.5], 3552, ['curtain', 'concrete', 'slit', 'fin', 'roof', 'steel', 'clad'], LIGHTS),
  tree_dead_a: info('tree_dead_a.glb', 'plant', 'ground', 3.384, [2.434, 3.434, 1.895], 640, ['bark']),
  tree_juniper_a: info('tree_juniper_a.glb', 'plant', 'ground', 2.877, [3.088, 2.904, 3.275], 796, ['bark', 'leafage']),
  tv_tower: info('tv_tower.glb', 'building', 'ground', 323.9, [57.4, 323.9, 57.4], 4302, ['curtain', 'concrete', 'slit', 'fin', 'roof', 'clad', 'steel'], LIGHTS),
  // @model-info-end
});

const steel = (a, metal, seed) => Object.freeze({ kind: 'steel', style: Object.freeze({ a, b: a, bands: 1, metal, seed }) });
const OFFICE = Object.freeze({ lit: 0.42, colors: Object.freeze([0x6fe4ff, 0xdce8ff, 0xffd2a0]), cell: 3 });   // teal, white, warm
const CITY = Object.freeze({ sky: Object.freeze([0xa39cc4, 0.46]), street: Object.freeze([0xffa468, 1.1, 45]) });   // violet haze, street lamps
/**
 * Default surface specs for the kit's surface names (sceneryTextures.js kinds). Rock, ice and crystal are near white:
 * those pieces carry their colour per vertex, and the map only adds grain. A theme kit's own `surfaces` entry wins.
 * glow, glow2, warn and lamp are emitters and have no entry: whoever draws them uses its own glow material.
 */
export const MODEL_SURFACES = Object.freeze({
  strata: Object.freeze({ kind: 'strata', style: Object.freeze({ color: 0xd9cfc6, band: 0xf4efe9, seed: 41 }) }),
  rock: Object.freeze({ kind: 'rock', style: Object.freeze({ color: 0xcfcfd4, dust: 0xf2f2f4, seed: 42 }) }),
  ice: Object.freeze({ kind: 'ice', style: Object.freeze({ ice: 0xe4f0f6, snow: 0xffffff, seed: 43 }), env: 1.3 }),
  crystal: Object.freeze({ kind: 'ice', style: Object.freeze({ ice: 0xe9e2ff, snow: 0xffffff, seed: 44 }), env: 1.8 }),
  facade: Object.freeze({ kind: 'facade', style: Object.freeze({ glass: 0x1b2433, frame: 0x6b7480, spandrel: 0x30343c, warm: 0xffd9a0, cool: 0xd8e6ff, lit: 0.14, seed: 45 }), emissive: 0.45 }),
  // the modelled towers: a glass curtain wall and a heavy panel wall with slot windows; `windows` is officeLights' table
  curtain: Object.freeze({ kind: 'curtain', style: Object.freeze({ glass: 0x141c2b, glass2: 0x35506b, frame: 0x7f8896, spandrel: 0x1d2430, seed: 65 }), emissive: 0.8, env: 1.4, windows: OFFICE, glow: CITY }),
  slit: Object.freeze({ kind: 'slit', style: Object.freeze({ panel: 0x474a57, panel2: 0x5a5662, glass: 0x16202e, trim: 0x767d8a, seed: 66 }), emissive: 0.9, env: 1.3, windows: OFFICE, glow: CITY }),
  fin: Object.freeze({ ...steel(0x6d7482, 0.45, 67), env: 1.3, glow: CITY }), clad: Object.freeze({ ...steel(0x434654, 0.4, 68), env: 1.3, glow: CITY }),   // their piers and ledges, their sculpted metal
  roof: Object.freeze({ kind: 'roof', style: Object.freeze({ color: 0x45484e, seed: 46 }) }),
  concrete: Object.freeze({ kind: 'concrete', style: Object.freeze({ color: 0xb9b6ae, seed: 47 }) }),
  steel: steel(0x8d9299, 0.8, 48), galv: steel(0xc4c8cc, 0.9, 49), frame: steel(0x2c3038, 0.6, 50), panel: steel(0x20242c, 0.7, 51),
  shadow: Object.freeze({ kind: 'concrete', style: Object.freeze({ color: 0x1c1c1c, seed: 52 }) }),
  reflector: steel(0xff7a1a, 0.0, 53),
  glass: steel(0x2a3a4c, 0.9, 54), sign: steel(0xffffff, 0.0, 55), plate: steel(0xaeb3b8, 0.8, 56),
  metal: steel(0xffffff, 0.6, 63),                     // obstacles2.glb: bare and coated metal, the tone is per vertex
  paint: steel(0xffffff, 0.0, 57), plastic: steel(0xffffff, 0.0, 58), container: steel(0xffffff, 0.2, 59),   // white: the colour is per vertex, or the instance's
  rubber: Object.freeze({ kind: 'concrete', style: Object.freeze({ color: 0x1c1c1e, seed: 60 }) }),
  foliage: Object.freeze({ kind: 'rock', style: Object.freeze({ color: 0xd4d8d0, dust: 0xf0f2ec, seed: 61 }) }),
  bark: Object.freeze({ kind: 'rock', style: Object.freeze({ color: 0xd8d2cc, dust: 0xf0ece6, seed: 62 }) }),
  // small pieces beside the road, seen from a few metres: loose rock, the leaf mass of a bush or a small tree
  sandstone: Object.freeze({ kind: 'sandstone', style: Object.freeze({ color: 0xf4efe8, stain: 0xe0b89a, seed: 71 }), env: 0.7 }),
  leafage: Object.freeze({ kind: 'leaves', style: Object.freeze({ color: 0xffffff, gap: 0x5c5640, cells: 15, seed: 72 }), env: 0.5 }),
  // the same for the cold: spruce boughs, the snow lying on things, broken sea ice, grey rock
  needles: Object.freeze({ kind: 'leaves', style: Object.freeze({ color: 0xffffff, gap: 0x4a5450, cells: 20, seed: 73 }), env: 0.5 }),
  snow: Object.freeze({ kind: 'snow', style: Object.freeze({ color: 0xffffff, shade: 0xd3dfec, seed: 74 }), env: 0.8 }),
  floe: Object.freeze({ kind: 'floe', style: Object.freeze({ ice: 0xa9c4cf, cloud: 0xffffff, seed: 75 }), env: 1.3 }),
  granite: Object.freeze({ kind: 'sandstone', style: Object.freeze({ color: 0xf0f1f2, stain: 0xc4c6c6, seed: 76 }), env: 0.7 }),
  // a piece with its own baked textures (modelMaterials.js): how much sky it reflects, its glow, a fill light, an edge light
  baked: Object.freeze({ baked: true, env: 1.2, emissive: 1.5, fill: Object.freeze([0xcfc4ff, 0.3]), edge: Object.freeze([0xa9b4ff, 0.35]) }),
});

/**
 * The second obstacle set (obstacles2.glb), built from the obstacle samples. Metres; a driver meets the -z side first.
 * How the 'part' pieces go together (y is up from the road, x across it):
 *   crusher   crusher_housing stands at +x and pushes toward -x (turn it half a turn for the other side). crusher_ram starts
 *             at (-1.45, 1.25, 0) from the housing origin and is 1 m long toward -x: scale its x to the stroke. crusher_head
 *             goes at the far end of the ram and reaches 0.64 m further; it is 2 m square.
 *   turret    turret_head sits at y = 1.95 on turret_base and turns about y; its barrels point along +x and -x.
 *   spinner   spinner_rotor sits at y = 0.95 on spinner_base and turns about y; arms 3.3 m long.
 *   gantry    truss_leg is 7 m tall (scale y). truss_beam is 4 m along x, origin at the middle of its underside: stand
 *             modules on the leg tops and scale x a little to fit the span. checker_band goes on a beam face (z = -0.46).
 *             signal_box, camera_pod and scan_emitter hang from the beam's underside (origin at their top).
 *   scan arch arch_corner sits on a leg top (right leg as built, half a turn for the left); the beam then runs between
 *             x = -1.6 of each corner with its underside 0.85 m above the leg tops.
 */
export const OBSTACLE_PARTS = Object.freeze({
  crusher: Object.freeze({ ram: Object.freeze([-1.45, 1.25, 0]), headDepth: 0.64, headSize: 2 }),
  turret: Object.freeze({ headY: 1.95 }), spinner: Object.freeze({ rotorY: 0.95, arm: 3.3 }),
  gantry: Object.freeze({ legHeight: 7, beamLength: 4, beamDepth: 0.9, bandZ: 0.46 }), arch: Object.freeze({ beamFrom: -1.6, beamY: 0.85 }),
});

const cache = new Map();                              // id -> shape
const pending = new Map();                            // file -> Promise<glTF scene>
const surfaceOf = (m) => (m && m.name ? m.name.replace(/\.\d+$/, '') : 'concrete');

/** The textures a piece carries inside its file, in the layout sceneryMaps uses. */
function mapsOf(mat) {
  const m = { map: mat.map, normalMap: mat.normalMap, orm: mat.roughnessMap || mat.metalnessMap, emissiveMap: mat.emissiveMap };
  for (const t of Object.values(m)) if (t) t.anisotropy = 8;
  return m;
}

/** One mesh as a plain indexed geometry in the node's space: float position, normal, uv and colour, nothing else. */
function plainGeometry(mesh, toRoot) {
  const src = mesh.geometry, a = src.attributes, n = a.position.count, v = new Vector3(), nm = new Matrix3().getNormalMatrix(toRoot);
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2), col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(a.position, i).applyMatrix4(toRoot); pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z;
    if (a.normal) { v.fromBufferAttribute(a.normal, i).applyMatrix3(nm).normalize(); nor[i * 3] = v.x; nor[i * 3 + 1] = v.y; nor[i * 3 + 2] = v.z; }
    if (a.uv) { uv[i * 2] = a.uv.getX(i); uv[i * 2 + 1] = a.uv.getY(i); }
    if (a.color) { col[i * 3] = a.color.getX(i); col[i * 3 + 1] = a.color.getY(i); col[i * 3 + 2] = a.color.getZ(i); } else { col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = 1; }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2)); g.setAttribute('color', new Float32BufferAttribute(col, 3));
  const idx = src.index ? Array.from(src.index.array) : Array.from({ length: n }, (_, i) => i);
  g.setIndex(idx);
  if (!a.normal) g.computeVertexNormals();
  return g;
}

const join = (list) => { if (list.length === 1) return list[0]; const g = mergeGeometries(list, false); for (const x of list) x.dispose(); return g; };

/**
 * Converts a loaded glTF node (a mesh, or a group of one mesh per surface) into a scenery shape.
 * @param {Object3D} object  the node; its own transform is applied (the compressed files keep a scale there).
 * @param {Object} info      the piece's MODEL_INFO entry (which surfaces are lights).
 * @param {string} id
 */
export function shapeFromObject(object, info, id) {
  object.updateWorldMatrix(true, true);
  const by = new Map(), maps = {};
  object.traverse((o) => { if (!o.isMesh) return; const k = surfaceOf(o.material); if (!by.has(k)) by.set(k, []); if (o.material.map && !maps[k]) maps[k] = mapsOf(o.material); by.get(k).push(plainGeometry(o, o.matrixWorld)); });
  const lights = (names) => { const list = (names || []).flatMap((k) => { const l = by.get(k) || []; by.delete(k); return l; }); return list.length ? join(list) : null; };
  const accent = lights(info.accent), rim = lights(info.rim);   // the trim keeps its colour attribute: hue and brightness per vertex
  if (accent) accent.deleteAttribute('color');
  const surfaces = [...by.keys()].sort((a, b) => { const i = info.surfaces.indexOf(a), j = info.surfaces.indexOf(b); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j); });
  const parts = surfaces.map((k) => join(by.get(k)));
  const body = parts.length === 1 ? parts[0] : mergeGeometries(parts, true);
  if (parts.length > 1) for (const p of parts) p.dispose();
  let r2 = 0;
  for (const g of [body, accent, rim]) { if (!g) continue; const p = g.attributes.position; for (let i = 0; i < p.count; i++) r2 = Math.max(r2, p.getX(i) ** 2 + p.getY(i) ** 2 + p.getZ(i) ** 2); }
  return { body, accent, rim, surfaces, maps, anchor: info.anchor, bound: Math.sqrt(r2), model: id };
}

/** Converts and caches one piece from its loaded glTF node (loadModels does this; a test may hand a node in directly). */
export function adoptModel(id, object) {
  if (!cache.has(id)) cache.set(id, shapeFromObject(object, MODEL_INFO[id], id));
  return cache.get(id);
}

/** The loaded shape of a piece, or null while it has not loaded (or failed to). Shared: do not change its geometries. */
export function modelShape(id) { return cache.get(id) || null; }

async function sceneOf(file, base) {
  if (!pending.has(file)) {
    pending.set(file, (async () => {
      const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/libs/meshopt_decoder.module.js')]);
      const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
      return (await loader.loadAsync(base + file)).scene;
    })());
  }
  return pending.get(file);
}

/**
 * The pieces a list of scenery kits asks for: every prop id that is in the table, and every id in a kit's optional
 * `models` list (road-kit and obstacle pieces a theme places itself). main.js loads these, so a piece no theme uses
 * costs no download.
 */
export function modelsUsedBy(kits) {
  const ids = new Set();
  for (const kit of kits) for (const id of [...(kit?.props ?? []).map((p) => p.id), ...(kit?.models ?? [])]) if (MODEL_INFO[id]) ids.add(id);
  return [...ids];
}

/**
 * Loads pieces (all of them by default) and converts them. A piece that is already loaded costs nothing; a file that
 * fails leaves its pieces out, and modelShape returns null for them, so the caller falls back to what it had.
 * @param {string[]} [ids]
 * @param {string} [base]  directory of the .glb files.
 * @param {(done: number, of: number) => void} [onStep]  after every piece, loaded or not: the loading screen's line.
 */
export async function loadModels(ids = Object.keys(MODEL_INFO), base = MODEL_DIR, onStep = () => {}) {
  const loaded = [], failed = [];
  await Promise.all(ids.map(async (id) => {
    await loadOne(id, base, loaded, failed);
    onStep(loaded.length + failed.length, ids.length);
  }));
  return { loaded, failed };
}
async function loadOne(id, base, loaded, failed) {
  const inf = MODEL_INFO[id];
  if (!inf) { failed.push(id); return; }
  if (cache.has(id)) { loaded.push(id); return; }
  try {
    const scene = await sceneOf(inf.file, base), node = inf.node ? scene.getObjectByName(inf.node) : scene;
    if (!node) throw new Error(`no node ${inf.node} in ${inf.file}`);
    adoptModel(id, node);
    loaded.push(id);
  } catch (err) { pending.delete(inf.file); failed.push(id); }
}

/** Frees every converted piece (tests, hot reload). */
export function disposeModels() {
  for (const s of cache.values()) for (const g of [s.body, s.accent, s.rim]) if (g) g.dispose();
  cache.clear(); pending.clear();
}
