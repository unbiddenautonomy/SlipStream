// src/garage/jetAssembler.js — builds a jet (a ShipModel) from a jet build (contract set 11): an airframe, and the
// wings, the engine nozzles and the tail fins on its mounts. The jet's side of carAssembler.js.
//
//   createJetPartKit({ quality })   the geometry of every jet part at one detail level, built on first use, and the
//                                   recycled materials; one kit per level serves the garage and every race of a session
//   assembleJet(kit, request)       -> ShipModel { root, update(cue, dt), tips, flames, setLivery, setGlow, setTrail, dispose(), … }
//   stockJetPaint(hex)              the paint of a jet that has no build: the built-in jet's, in one body colour
//
// A part is drawn from its model file where one has been adopted (jetStandard.js), else from the built-in jet taken
// apart into the standard's four parts (render/jetRig.js jetStandIns). Both are records of one shape, so a wing, a
// nozzle or a fin of any jet goes on any airframe:
//   - a wing is scaled to the chord of the airframe's wing face, and shrunk further where it would pass the half span;
//   - a fin is scaled to the chord of its base, and shrunk further where it would stand above the jet's envelope;
//   - a nozzle is scaled to the height of the engine face, and drawn once per engine; each engine has its own flame.
//     A nozzle that would reach past the tail goes forward into its engine until its exit is inside the jet's box.
// The right wing and the right fin of a pair are the mirror images of the left ones, on mirrored mounts.
// The KIT owns the geometry it makes (mirrored copies, an airframe's chosen pieces fused); a MODEL owns its scene nodes
// only. Nothing in update allocates.
import { Group, Mesh, CylinderGeometry, ShaderMaterial, AdditiveBlending, Color, Vector3, Quaternion } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { JET_FOOTPRINT, JET_FIT_SLACK, JET_PART_NONE, KIT_NONE } from '../contracts.js';
import { createCarMaterial, createGhostMaterial, paneMaterial, setLivery, CAR_GLOW } from './carMaterial.js';
import { FLAME_VERT, FLAME_FRAG, fuse, combine, GEN } from './carAssembler.js';
import { JET_KITS, DEFAULT_JET_PARTS, jetKitOfPieces, sanitizeJetKit } from './jetParts.js';
import { adoptedAirframe, adoptedJetPart, mirrorJet } from './jetStandard.js';
import { JET, jetStandIns, createPanelMap, hotWhite } from '../render/jetRig.js';
import { GLOW, RENDER_ORDER, glowColor } from '../render/glow.js';

/** The flame of an engine whose airframe takes no nozzle: this share of the engine face's radius. */
export const BARE_FLAME = 0.75;
/** A flame is as long as the built-in jet's times its radius over the built-in's, within these limits. */
export const FLAME_LENGTH = Object.freeze({ min: 0.6, max: 1.8 });
const ZERO = Object.freeze([0, 0, 0]);
const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const wrapPi = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
/** The paint of a jet without a build (a request that names only a body colour): the built-in jet's metal. */
export const stockJetPaint = (hex) => ({ primary: hex, secondary: JET.LIVERY.secondary, metalness: JET.LIVERY.metalness, roughness: JET.LIVERY.roughness });

export function createJetPartKit({ quality = 'high' } = {}) {
  const level = quality === 'low' ? 'low' : 'high', q = JET.QUALITY[level], cache = new Map(), owned = [];
  const memo = (key, make) => { let v = cache.get(key); if (v === undefined) { v = make(); cache.set(key, v); } return v; };
  const keep = (g) => { owned.push(g); return g; };
  let std = null;
  const standIns = () => std || (std = jetStandIns(level));
  // the exhaust plume: an outer cone and a short inner core (both open, unit radius at the nozzle, unit length along +Z)
  const cone = (r0, r1, len) => new CylinderGeometry(r1, r0, len, q.nozzle, 4, true).rotateX(Math.PI / 2).translate(0, 0, len / 2);
  const plume = [cone(1, 0.22, 1), cone(0.56, 0.08, 0.5)], flameGeo = mergeGeometries(plume); for (const g of plume) g.dispose();
  const normalMap = q.map && typeof document !== 'undefined' ? createPanelMap() : null;      // the map needs a GPU; Node builds without it
  const pool = { lit: [], ghost: [], flame: [] }; let gone = false;
  /**
   * Where a part is drawn from: the model file adopted under its id, else the built-in jet's part of that slot (also
   * for an id whose file has not loaded, and for every part when `gen` is set). `key` tells the two apart in the cache.
   */
  const source = (slot, id, gen) => { const file = gen ? null : slot === 'airframe' ? adoptedAirframe(id) : adoptedJetPart(slot, id); return file ? { rec: file, key: id + (file.far ? '+far' : '') } : { rec: standIns()[slot], key: GEN }; };
  /**
   * An airframe with the chosen body pieces as one geometry (`pieces`: a kit map; missing means its own pieces), its
   * see-through panes, and the same from its reduced copy (`far`, null without one). The air brake is not in the
   * skin: it moves (`rec.brake`).
   */
  function airframe(id, pieces = null, gen = false) {
    const aid = typeof id === 'string' ? id : DEFAULT_JET_PARTS.airframe, { rec, key } = source('airframe', aid, gen);
    const have = [...Object.keys(rec.pieces).filter((k) => k !== 'body'), ...(rec.brake ? ['airbrake'] : [])];
    const sel = sanitizeJetKit(pieces, aid, JET_KITS[aid] ? JET_KITS : { [aid]: jetKitOfPieces(have) }), on = (k) => k === 'body' || sel[k] !== KIT_NONE, names = Object.keys(rec.pieces).filter(on);
    return memo(`a:${key}:${names.join()}`, () => {
      const join = (list) => (key === GEN ? fuse(list.map((g) => g.clone())) : combine(list));      // a file is saved welded
      const skin = (src) => (names.length === 1 ? src.pieces[names[0]] : keep(join(names.map((k) => src.pieces[k])))), f = rec.far;
      return { rec, geo: skin(rec), panes: rec.panes.filter((p) => on(p.piece)), far: f ? { geo: skin(f), panes: f.panes.filter((p) => on(p.piece)), brake: f.brake } : null };
    });
  }
  /** A wing or a fin (`left`, `right`, and `farLeft`, `farRight` from its reduced copy) or a nozzle (`geo`, `farGeo`), with its record `rec`. */
  function part(slot, id, gen = false) {
    const { rec, key } = source(slot, id, gen);
    return memo(`p:${slot}:${key}`, () => (slot === 'nozzle'
      ? { rec, geo: rec.geo, farGeo: rec.far ? rec.far.geo : null }
      : { rec, left: rec.geo, right: keep(mirrorJet(rec.geo)), farLeft: rec.far ? rec.far.geo : null, farRight: rec.far ? keep(mirrorJet(rec.far.geo)) : null }));
  }
  const mine = () => (std ? [...Object.values(std.airframe.pieces), std.airframe.brake.geo, std.wings.geo, std.nozzle.geo, std.fins.geo] : []);
  return {
    quality: level, flameGeo, normalMap, airframe, part,
    /** A recycled material of `kind` ('lit', 'ghost' or 'flame'), or a new one from `make()`. The caller sets every value it shows. */
    take(kind, make) { return pool[kind].pop() || make(); },
    /** Hand a material back for the next model. After dispose() it is freed at once. */
    give(kind, material) { if (gone) material.dispose(); else pool[kind].push(material); },
    /** Geometries and triangles held so far (the adopted files' own are not the kit's), and materials waiting for their next model. */
    stats() { const all = [...owned, ...mine()]; let t = 0; for (const g of all) t += g.index.count / 3; return { geometries: all.length + 1, triangles: t, materials: pool.lit.length + pool.ghost.length + pool.flame.length }; },
    /** Frees every geometry the kit made and every waiting material. Do not use the kit afterwards. */
    dispose() {
      gone = true;
      for (const k of Object.keys(pool)) { for (const m of pool[k]) m.dispose(); pool[k].length = 0; }
      for (const g of [...owned, ...mine()]) g.dispose(); owned.length = 0; std = null; cache.clear();
      flameGeo.dispose(); if (normalMap) normalMap.dispose();
    },
  };
}

/**
 * request: { parts: { airframe, wings, nozzle, fins } (a JetLoadout's; JET_PART_NONE leaves a slot empty),
 *            pieces?: { <kit slot>: piece id } (default: the airframe's own),
 *            livery: what carMaterial.setLivery takes (jetLoadouts.jetPaintOf(loadout), or stockJetPaint(hex)),
 *            glow: hex of the glow lines and nozzle rims, trail?: hex the flames are tinted with (default: glow),
 *            partFiles?: false draws every part from the built-in jet, even where a model file has been adopted,
 *            detail?: 'full' (default) or 'far': every part that is saved with a reduced copy is drawn from the copy,
 *            role: 'player' | 'rival' | 'ghost', envMap?, envMapIntensity? }
 * Returns a ShipModel: update(cue, dt), `tips` (the two wing tips in model space, following the sweep; null without
 * wings), `eye`, `flames` (one per engine; none on a ghost), setLivery, setGlow, setTrail, and for tests `panels`
 * (the two groups that swing the wings, left first), `nozzles` (the group that tilts each nozzle, by x), `airbrake`.
 *
 * What moves: the wings sweep back in Overdrive (a wing with a `pivot` and a `sweep`), each nozzle tilts with the
 * stick as far as its `gimbal` allows, the air brake opens as the thrust comes back, and each flame grows with it.
 */
export function assembleJet(kit, request) {
  const { pieces = null, glow = 0x22e0ff, role = 'player', envMap = null, envMapIntensity = 1 } = request, ghost = role === 'ghost';
  const gen = request.partFiles === false, far = request.detail === 'far', P = request.parts || {}, livery = request.livery || stockJetPaint(0xc9ced6);
  const af = kit.airframe(P.airframe, pieces, gen), A = af.rec, M = A.mounts, skin = (far && af.far) || af, of = (geo, farGeo) => (far && farGeo) || geo;
  const material = ghost ? kit.take('ghost', () => createGhostMaterial(glow)) : kit.take('lit', () => createCarMaterial());
  if (ghost) glowColor(glow, CAR_GLOW.ghost, material.color);
  else {
    material.envMap = envMap; material.envMapIntensity = envMapIntensity;
    const map = A.panelMap ? kit.normalMap : null;      // the panel lines are the built-in airframe's; a part without a uv set reads their flat corner
    if (material.normalMap !== map) { material.normalMap = map; material.needsUpdate = true; }
    setLivery(material, livery);
  }
  const root = new Group(), frame = new Group(); root.add(frame);
  const put = (geo, parent = frame) => { const m = new Mesh(geo, material); parent.add(m); return m; };
  put(skin.geo);
  for (const p of skin.panes) { const m = put(p.geo); if (!ghost) { m.material = paneMaterial(material, p.opacity); m.renderOrder = RENDER_ORDER.glass; } }
  const B = A.brake, brake = B ? put(of(B.geo, af.far && af.far.brake ? af.far.brake.geo : null)) : null;
  if (brake) brake.position.set(B.pos[0], B.pos[1], B.pos[2]);
  /** A group on a mount, scaled by k: side -1 as its marker stands, +1 its mirror image on the right. */
  const seat = (m, side, k = 1) => { const g = new Group(), s = side > 0 ? -1 : 1; g.position.set(s * m.pos[0], m.pos[1], m.pos[2]); g.quaternion.set(m.quat[0], s * m.quat[1], s * m.quat[2], m.quat[3]); g.scale.setScalar(k); frame.add(g); return g; };
  const fitted = (slot) => P[slot] !== JET_PART_NONE;

  // wings: a seat on each side, in it a group at the pivot that swings the wing
  const panels = []; let wing = null, tips = null;
  if (M.wing && fitted('wings')) {
    const w = kit.part('wings', P.wings, gen), W = w.rec, m = M.wing, swings = W.sweep > 0 && !!W.pivot, pv = swings ? W.pivot : ZERO;
    const k = Math.max(0.05, Math.min(m.chord / W.chord, (JET_FOOTPRINT.halfSpan + JET_FIT_SLACK - Math.abs(m.pos[0])) / Math.max(W.reach, 1e-6)));
    wing = { k, sweep: swings ? W.sweep : 0, seats: [], pivot: [], arm: [] };
    for (const side of [-1, 1]) {
      const s = side > 0 ? -1 : 1, h = seat(m, side, k), swing = new Group(); swing.position.set(s * pv[0], pv[1], pv[2]); h.add(swing);
      put(side < 0 ? of(w.left, w.farLeft) : of(w.right, w.farRight), swing).position.set(-s * pv[0], -pv[1], -pv[2]);
      panels.push(swing); wing.seats.push(h); wing.pivot.push([s * pv[0], pv[1], pv[2]]); wing.arm.push([s * (W.tip[0] - pv[0]), W.tip[1] - pv[1], W.tip[2] - pv[2]]);
    }
    tips = [new Vector3(), new Vector3()];
  }
  // fins: a pair on mirrored mounts, or one on the centre line; each stands as its mount stands
  if (M.fins.length && fitted('fins')) {
    const f = kit.part('fins', P.fins, gen), Fn = f.rec;
    for (const m of M.fins) {
      const upY = 1 - 2 * (m.quat[0] * m.quat[0] + m.quat[2] * m.quat[2]);      // how upright the mount stands: the height its own up gains per metre
      const k = Math.max(0.05, Math.min(m.chord / Fn.chord, upY > 0.05 ? (JET_FOOTPRINT.top + JET_FIT_SLACK - m.pos[1]) / Math.max(Fn.height * upY, 1e-6) : Infinity));
      for (const side of m.pair ? [-1, 1] : [-1]) put(side < 0 ? of(f.left, f.farLeft) : of(f.right, f.farRight), seat(m, side, k));
    }
  }
  // engines: on each face a group that tilts, in it the nozzle and the flame
  const nozzles = [], flames = [], gimbal = [], sides = [], exits = [], nz = fitted('nozzle') ? kit.part('nozzle', P.nozzle, gen) : null, N = nz && nz.rec, v = new Vector3(), qt = new Quaternion();
  for (const e of M.engines) {
    const k = N ? e.radius / N.radius : 1, h = seat(e, -1), tilt = new Group(); h.add(tilt);
    if (N) put(of(nz.geo, nz.farGeo), tilt).scale.setScalar(k);
    const fl = N ? N.flame : { pos: ZERO, r: BARE_FLAME * e.radius, sx: 1, sy: 1 }, r = fl.r * k;
    nozzles.push(tilt); gimbal.push(N ? Math.min(N.gimbal, JET.NOZ_MAX) : 0); sides.push(Math.abs(e.pos[0]) < 0.01 ? 0 : Math.sign(e.pos[0]));
    v.set(0, 0, N ? N.length * k : 0).applyQuaternion(qt.fromArray(e.quat));                        // from the engine face to the exit
    h.position.z += Math.min(0, JET_FOOTPRINT.tail + JET_FIT_SLACK - (e.pos[2] + v.z));
    exits.push(v.add(h.position).toArray());
    if (ghost) continue;
    const mat = kit.take('flame', () => { const fm = new ShaderMaterial({ vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG, uniforms: { uColor: { value: new Color() }, uBoost: { value: 0 }, uTime: { value: 0 } }, transparent: true, blending: AdditiveBlending, depthWrite: false }); fm.userData.glow = true; return fm; });
    const f = new Mesh(kit.flameGeo, mat); f.position.set(fl.pos[0] * k, fl.pos[1] * k, fl.pos[2] * k); f.renderOrder = RENDER_ORDER.effect; f.visible = false; f.userData.effect = true;
    f.userData.spec = { rx: r * fl.sx, ry: r * fl.sy, len: clamp(r / JET.FLAME.r, FLAME_LENGTH.min, FLAME_LENGTH.max) };
    tilt.add(f); flames.push(f);
  }
  const eye = new Vector3(...JET.EYE);
  const st = { sweep: 0, noz: nozzles.map(() => 0), brake: 0, flame: 0, roll: 0, rollDir: 0, glow, trail: request.trail ?? glow, ownTrail: request.trail !== undefined && request.trail !== null, flameHex: hotWhite(request.trail ?? glow) };
  // the jet's lamps: red (the left navigation light, tail lights), green (the right navigation light), the glow colour
  const lamps = () => {
    if (ghost) return;
    const u = material.userData.car;
    glowColor(0xff2a1a, JET.LAMP.nav, u.uLampA.value); glowColor(0x2aff5a, JET.LAMP.nav, u.uLampB.value); glowColor(st.glow, JET.LAMP.band, u.uLampC.value);
  };
  lamps();

  function update(cue, dt) {
    // wing sweep follows Overdrive at a fixed rate
    if (wing) {
      const step = JET.SWEEP_RATE * dt;
      st.sweep += clamp((cue.overdrive ? wing.sweep : 0) - st.sweep, -step, step);
      panels[0].rotation.y = st.sweep; panels[1].rotation.y = -st.sweep;
    }
    // a barrel roll is read from the roll rate (the cue carries the total roll, bank and spin)
    const roll = cue.roll || 0, rate = dt > 0 ? wrapPi(roll - st.roll) / dt : 0; st.roll = roll;
    st.rollDir = Math.abs(rate) > JET.ROLL_SPIN ? Math.sign(rate) : 0;
    // nozzles: exits up for a nose-up stick, and one against the other across the jet for a roll; each within its own gimbal
    const dp = -JET.NOZ_PITCH * (cue.pitchIn || 0), dr = JET.NOZ_ROLL * (st.rollDir || cue.steer || 0);
    for (let i = 0; i < nozzles.length; i++) {
      const g = gimbal[i]; if (!(g > 0)) continue;
      const t = clamp((dp - sides[i] * dr) * (g / JET.NOZ_MAX), -g, g);
      st.noz[i] = clamp(damp(st.noz[i], t, JET.NOZ_LAMBDA, dt), -g, g); nozzles[i].rotation.x = st.noz[i];
    }
    // the air brake: as far as the physics has it open, else (a cue without it) as the thrust comes back
    if (brake) { st.brake = clamp(damp(st.brake, B.open * clamp(cue.airBrake ?? 1 - cue.throttle, 0, 1), JET.AIRBRAKE.lambda, dt), 0, B.open); brake.rotation.x = B.rest - st.brake; }
    // flames: longer with thrust and in a boost; they flicker in Limp Mode
    const boost = cue.boost || 0, limp = !!cue.isLimpMode, Fl = JET.FLAME, wide = 1 + 0.06 * boost;
    st.flame = damp(st.flame, Fl.base + Fl.throttle * clamp(cue.throttle, 0, 1) + Fl.boost * boost, Fl.lambda, dt);
    const on = !limp || ((cue.time || 0) * JET.LIMP_HZ) % 1 < 0.5;
    for (const f of flames) {
      const sp = f.userData.spec; f.visible = on; f.scale.set(sp.rx * wide, sp.ry * wide, st.flame * sp.len);
      glowColor(st.flameHex, GLOW.flameIdle + (GLOW.flameBoost - GLOW.flameIdle) * boost, f.material.uniforms.uColor.value);
      f.material.uniforms.uBoost.value = boost; f.material.uniforms.uTime.value = cue.time || 0;
    }
    // the wing tips in model space: the tip swung about the pivot, then placed as the wing's seat is
    if (tips) for (let i = 0; i < 2; i++) {
      const a = i ? -st.sweep : st.sweep, c = Math.cos(a), s = Math.sin(a), p = wing.pivot[i], d = wing.arm[i], h = wing.seats[i];
      tips[i].set(p[0] + d[0] * c + d[2] * s, p[1] + d[1], p[2] - d[0] * s + d[2] * c).multiplyScalar(wing.k).applyQuaternion(h.quaternion).add(h.position);
    }
  }
  update({ speed: 0, steer: 0, throttle: 1, boost: 0, overdrive: false, pitchIn: 0, roll: 0, isLimpMode: false, time: 0 }, 1);
  let tris = 0, meshes = 0; root.traverse((o) => { if (o.isMesh) { meshes++; tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; } });
  let freed = false;
  return {
    root, frame, flames, wheels: [], glowMaterials: [], bodyMaterials: ghost ? [] : [material], material, update, tips, eye,
    panels, nozzles, airbrake: brake, state: st, detail: far ? 'far' : 'full', info: { triangles: Math.round(tris), meshes },
    anchors: { nozzle: exits },
    /** A full livery (jetPaintOf), or only { primary }: the rest is then the built-in jet's metal. */
    setLivery(l) { if (!ghost) setLivery(material, { ...stockJetPaint(l.primary), ...l }); },
    /** The glow colour. The flames follow it unless the build has a trail colour of its own (request.trail, setTrail). */
    setGlow(hex) { st.glow = hex; if (!st.ownTrail) { st.trail = hex; st.flameHex = hotWhite(hex); } if (ghost) glowColor(hex, CAR_GLOW.ghost, material.color); else lamps(); },
    /** The colour the flames are tinted with; null or undefined hands it back to the glow colour. */
    setTrail(hex) { st.ownTrail = hex !== undefined && hex !== null; st.trail = st.ownTrail ? hex : st.glow; st.flameHex = hotWhite(st.trail); },
    /** Hands the materials back to the kit, once. The geometries belong to the kit and to the adopted files. */
    dispose() { if (freed) return; freed = true; kit.give(ghost ? 'ghost' : 'lit', material); for (const f of flames) kit.give('flame', f.material); },
  };
}
