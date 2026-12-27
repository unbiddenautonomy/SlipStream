// scripts/lib/testJets.mjs — jet part files for tests, built in memory.
//
// The tests of the jet part standard (contracts.js set 11) do not depend on the modelled jets in public/jets/. These
// builders make the scenes a loader would hand over for a file: small boxes under the standard's node names, with its
// markers, custom properties and material names. Each returns the root of a glTF scene (a Group).
import { Group, Object3D, Mesh, BoxGeometry, CylinderGeometry, MeshStandardMaterial } from 'three';

const DEG = Math.PI / 180;
export const mat = (name, more = {}) => { const m = new MeshStandardMaterial(more); m.name = name; return m; };
export const node = (name, data = {}, at = [0, 0, 0]) => { const n = new Object3D(); n.name = name; Object.assign(n.userData, data); n.position.set(...at); return n; };
export const box = (name, material, size, at = [0, 0, 0]) => { const m = new Mesh(new BoxGeometry(...size), material); m.name = name; m.position.set(...at); return m; };

/**
 * An airframe: a hull from z = -2.9 to 2.2, 1.6 m wide, from y = -0.3 to 0.4, with a see-through canopy, a red-or-green
 * navigation light on each side, a nose piece, a pair of foreplanes and an air brake hinged at (0, 0.4, 0.6).
 *   engines   [[x, y, z], ...] the centres of the engine faces (default two, side by side); `shape`, `radius` their outline
 *   wing      { pos, chord } of the left wing face, or null for an airframe without bolt-on wings
 *   fins      'pair' (default), 'single', 'both' or 'none'; `lean` (degrees) of the pair, outward
 *   kit       the body pieces it has (default nose, foreplanes, airbrake)
 *   own       { wing, fin, engine } true to mark that mount own_only
 */
export function testAirframe({ engines = [[-0.5, 0, 2.2], [0.5, 0, 2.2]], shape, radius = 0.3, wing = { pos: [-0.8, 0, 0.5], chord: 2.0 }, fins = 'pair', lean = 15, kit = ['nose', 'foreplanes', 'airbrake'], own = {}, brakeOpen } = {}) {
  const root = new Group(), body = node('airframe'), paint = mat('ss_paint');
  body.add(box('hull', paint, [1.6, 0.7, 5.1], [0, 0.05, -0.35]), box('canopy', mat('ss_glass', { transparent: true, opacity: 0.4 }), [0.5, 0.3, 1.2], [0, 0.5, -1.2]));
  body.add(box('lamp_l', mat('ss_lamp_nav'), [0.04, 0.04, 0.04], [-0.82, 0, 0]), box('lamp_r', mat('ss_lamp_nav'), [0.04, 0.04, 0.04], [0.82, 0, 0]), box('line', mat('ss_glow'), [0.02, 0.02, 1.0], [0.81, 0.2, 0]));
  root.add(body);
  if (kit.includes('nose')) { const n = node('kit_nose'); n.add(box('nose', paint, [0.6, 0.3, 0.4], [0, 0, -2.7])); root.add(n); }
  if (kit.includes('foreplanes')) { const n = node('kit_foreplanes'); n.add(box('fore_l', mat('ss_trim'), [0.5, 0.04, 0.4], [-1.0, 0, -1.6]), box('fore_r', mat('ss_trim'), [0.5, 0.04, 0.4], [1.0, 0, -1.6])); root.add(n); }
  if (kit.includes('belly')) { const n = node('kit_belly'); n.add(box('pod', mat('ss_accent'), [0.4, 0.1, 1.0], [0, -0.35, 0])); root.add(n); }
  if (kit.includes('airbrake')) { const n = node('kit_airbrake', brakeOpen === undefined ? {} : { open: brakeOpen }, [0, 0.4, 0.6]); n.add(box('brake', paint, [0.5, 0.04, 0.8], [0, 0.02, 0.4])); root.add(n); }
  if (wing) root.add(node('mount_wing_l', { ...(wing.chord === undefined ? {} : { chord: wing.chord }), ...(own.wing ? { own_only: 1 } : {}) }, wing.pos));
  if (fins === 'pair' || fins === 'both') { const m = node('mount_fin_l', { chord: 0.9, ...(own.fin ? { own_only: 1 } : {}) }, [-0.5, 0.4, 1.7]); m.rotation.z = lean * DEG; root.add(m); }
  if (fins === 'single' || fins === 'both') root.add(node('mount_fin', { chord: 1.1, ...(own.fin ? { own_only: 1 } : {}) }, [0, 0.4, 1.7]));
  engines.forEach((e, i) => root.add(node('mount_engine_' + (i + 1), { radius, ...(i === 0 && shape ? { shape } : {}), ...(own.engine ? { own_only: 1 } : {}) }, e)));
  return root;
}

/** The left wing: a plate from x = -reach to 0 with its root face in x = 0, a navigation light at its tip. `sweep` in degrees, with `pivot` [x, y, z]. */
export function testWing({ chord = 1.6, reach = 1.2, sweep, pivot, tip, own = false, save = true } = {}) {
  const root = new Group(), w = node('jet_wing', { ...(save ? { chord } : {}), ...(sweep === undefined ? {} : { sweep }), ...(own ? { own_only: 1 } : {}) });
  w.add(box('panel', mat('ss_paint'), [reach, 0.08, chord], [-reach / 2, 0, 0]), box('nav', mat('ss_lamp_nav'), [0.04, 0.04, 0.04], [-reach + 0.02, 0, 0]));
  if (pivot) w.add(node('pivot', {}, pivot));
  if (tip) w.add(node('tip', {}, tip));
  root.add(w); return root;
}

/** One nozzle: front face in z = 0, exit toward +Z. Round (a tube) or, with `width`, a box that wide and 2 x radius high. `flame`: custom properties of a `flame` marker at the exit. */
export function testNozzle({ radius = 0.2, length = 0.5, shape, width, flame, gimbal, own = false, save = true } = {}) {
  const root = new Group(), n = node('jet_nozzle', { ...(save ? { radius } : {}), ...(shape ? { shape } : {}), ...(gimbal === undefined ? {} : { gimbal }), ...(own ? { own_only: 1 } : {}) });
  const shell = width ? new BoxGeometry(width, 2 * radius, length).translate(0, 0, length / 2) : new CylinderGeometry(radius, radius, length, 12, 1, true).rotateX(Math.PI / 2).translate(0, 0, length / 2);
  const m = new Mesh(shell, mat('burnt_metal', { color: 0x2a2622, metalness: 1, roughness: 0.5 })); m.name = 'shell'; n.add(m);
  if (flame) n.add(node('flame', flame, [0, 0, length - 0.03]));
  root.add(n); return root;
}

/** The left fin, upright: its base in y = 0, a band in the glow colour. */
export function testFin({ chord = 0.8, height = 0.7, own = false, save = true } = {}) {
  const root = new Group(), f = node('jet_fin', { ...(save ? { chord } : {}), ...(own ? { own_only: 1 } : {}) });
  f.add(box('blade', mat('ss_paint'), [0.06, height, chord], [0, height / 2, 0]), box('band', mat('ss_glow'), [0.07, 0.08, chord * 0.8], [0, height * 0.5, 0]));
  root.add(f); return root;
}
