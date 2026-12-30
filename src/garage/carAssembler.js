// The assembler. Builds a ShipModel (contract set 3) from a parts map, a livery and a glow colour.
//
// The KIT owns every geometry: one indexed geometry per part (chassis, reactor, each half of an aero kit, each animated node,
// each wheel half, each wishbone set), built on first use and shared by every car that carries the part. A MODEL owns only its
// scene nodes, so building a car is a few dozen `new Mesh` calls: a part swap in the garage and the eight cars of a grid cost no
// geometry work at all once the parts have been seen.
// The kit also RECYCLES the materials: a model hands its materials back when it is disposed and the next model takes them. A
// shader program lives exactly as long as one material uses it, so without this the last car material would take the car's
// program with it and the next model would compile it again, on every part swap in the garage and at every race start.
// A car is 17 to 23 draw calls; all lit meshes of a car share one material instance, and every car shares one shader program.
import { Group, Mesh, CylinderGeometry, ShaderMaterial, AdditiveBlending, Color } from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { CHASSIS, WHEELS, REACTORS, WINGS, fender, wishbones, chassisMounts, ENV, QUALITY } from './carVisuals.js';
import { CAR_MOUNTS, KIT_NONE } from '../contracts.js';
import { createCarMaterial, createGhostMaterial, paneMaterial, setLivery, setLamps, CAR_GLOW } from './carMaterial.js';
import { mirrorX } from './carGeo.js';
import { DEFAULT_PARTS, KITS, GENERATED_KIT, sanitizeKit, kitOfPieces } from './carParts.js';
import { adoptedChassis, adoptedPart, mirrorIndexed } from './partStandard.js';
import { glowColor, RENDER_ORDER } from '../render/glow.js';

/** Behind a part id: the generated part, even where a model file has been adopted under the id. */
export const GEN = '@generated';
export const RIG = Object.freeze({ travelGain: 0.35, droop: 0.12, steerLock: 0.35, lean: 0.03, leanSpeed: 60, leanLambda: 8, wheelLambdaGround: 30, wheelLambdaAir: 10, flameLambda: 12, nodeLambda: 9, brakeLambda: 14, brakeSpeed: 20, hazardHz: 3, hazardLow: 0.12 });

export const FLAME_VERT = 'varying vec3 vN;\nvarying vec3 vV;\nvarying float vT;\nvoid main() {\n\tvT = uv.y;\n\tvec4 mv = modelViewMatrix * vec4( position, 1.0 );\n\tvN = normalize( normalMatrix * normal );\n\tvV = normalize( -mv.xyz );\n\tgl_Position = projectionMatrix * mv;\n}';
// The max() under the fractional pow is load-bearing: on a multisampled target the pixel-centre sample of an edge pixel
// can read vT a hair outside its vertex range, and pow with a negative base is NaN on Metal (ANGLE); one NaN pixel under
// AdditiveBlending poisons the half-float scene buffer and the bloom mip chain turns the whole frame black.
export const FLAME_FRAG = 'uniform vec3 uColor;\nuniform float uBoost;\nuniform float uTime;\nvarying vec3 vN;\nvarying vec3 vV;\nvarying float vT;\nvoid main() {\n\tfloat facing = pow( abs( dot( normalize( vN ), normalize( vV ) ) ), 1.7 );\n\tfloat along = pow( max( 1.0 - vT, 0.0 ), 1.5 ) * smoothstep( 0.0, 0.05, vT );\n\tfloat diamonds = 1.0 + 0.3 * uBoost * cos( vT * 26.0 - uTime * 40.0 );\n\tgl_FragColor = vec4( uColor * facing * along * diamonds, 1.0 );\n}';

/** Merge surface-tagged part geometries into ONE indexed geometry and dispose the sources. Returns null for an empty list. */
export function fuse(list) {
  if (!list.length) return null;
  const merged = mergeGeometries(list), out = mergeVertices(merged, 1e-4);
  merged.dispose(); for (const g of list) g.dispose();
  return out;
}
/**
 * The chosen pieces of a model file as one indexed geometry. The files are saved welded (every corner that can be shared is
 * shared), so nothing is searched for shared corners again: that took seconds for a car of 250,000 triangles. The pieces are
 * the file's record and stay as they are.
 */
export const combine = (pieces) => (pieces.length ? mergeGeometries(pieces) : null);
const mirrored = (list) => list.map((g) => { const m = mirrorX(g); g.dispose(); return m; });

/**
 * The geometry of every part at one detail level ('high' or 'low'), built on first use and cached. One kit per level serves
 * the garage and every race of a session; dispose it only when the page goes away. Unknown ids fall back to DEFAULT_PARTS.
 */
export function createCarKit({ quality = 'high' } = {}) {
  const q = QUALITY[quality] || QUALITY.high, cache = new Map(), owned = [], loose = [];      // loose: single pieces, never drawn
  const memo = (key, make) => { let v = cache.get(key); if (v === undefined) { v = make(); cache.set(key, v); } return v; };
  const keep = (g) => { if (g) owned.push(g); return g; };
  const id = (table, x, slot) => (table[x] ? x : DEFAULT_PARTS[slot]);
  /** A wheel, reactor or wing as asked for: the model file adopted under its id (none behind GEN), else the id the table of generated shapes knows (a part that exists only as a file stands in as the default part), and the cache key. */
  const pick = (table, x, slot) => { const gen = typeof x === 'string' && x.endsWith(GEN), raw = gen ? x.slice(0, -GEN.length) : x, file = gen ? null : adoptedPart(slot, raw), pid = file ? raw : id(table, raw, slot); return { pid, file, key: pid + (file ? (file.far ? '+far' : '') : GEN) }; };
  const pool = { lit: [], ghost: [], flame: [] }; let gone = false;
  // the exhaust plume: an outer cone and a short inner core (both open, unit radius at the nozzle, unit length along +Z)
  const cone = (r0, r1, len) => new CylinderGeometry(r1, r0, len, 20, 6, true).rotateX(Math.PI / 2).translate(0, 0, len / 2);
  const plume = [cone(1, 0.22, 1), cone(0.56, 0.08, 0.5)], flameGeo = mergeGeometries(plume); for (const g of plume) g.dispose();
  const node = (n) => ({ kind: n.kind, side: n.side || 0, pos: n.pos, geo: keep(fuse(n.list)), rest: 0.10 });

  const seatOf = (id) => CAR_MOUNTS[id].seat;
  /**
   * A chassis' record: hard points, mounts, seats and the solid pieces a build chooses from. A model file adopted under
   * the id (partStandard.js) comes first, then the generated chassis; an id that is neither gives the default chassis.
   * `x` is a chassis id, or an id with GEN behind it for the generated chassis even where a file is there. Everything
   * that is built for a chassis is cached under the record's `key`, which tells the two apart.
   */
  const frame = (x) => {
    const gen = typeof x === 'string' && x.endsWith(GEN), raw = gen ? x.slice(0, -GEN.length) : x, file = gen ? null : adoptedChassis(raw), cid = file ? raw : id(CHASSIS, raw, 'chassis');
    return memo('f:' + cid + (file ? (file.far ? '+far' : '') : GEN), () => {
      if (file) {
        const M = file.mounts, nose = M.nose || [0, ENV.floor + 0.10, ENV.nose + 0.10];
        // no front element from the aero kit, no wishbones: a closed body has its own nose and hides its suspension
        return { id: cid, key: cid, file, fender: null, mounts: M, seats: file.seats, front: false, kits: KITS[cid] ? KITS : { [cid]: kitOfPieces(Object.keys(file.pieces)) },
          hard: { wingMount: M.wing, frontNose: nose, noseHalf: 0.27, rearCore: M.reactor, trail: M.trail_r, pivot: null }, pieces: file.pieces, panes: file.panes, far: file.far };
      }
      const c = CHASSIS[cid](q), pieces = { body: fuse(c.list) }; for (const k of Object.keys(c.kit)) pieces[k] = fuse(c.kit[k]);
      const mounts = chassisMounts(c.hard, c.fender), seats = Object.fromEntries(Object.keys(mounts).map((m) => [m, seatOf(m)]));
      loose.push(...Object.values(pieces));
      return { id: cid, key: cid + GEN, file: null, fender: c.fender, mounts, seats, front: true, kits: KITS[cid] ? KITS : { [cid]: GENERATED_KIT }, hard: c.hard, pieces, panes: [], far: null };
    });
  };
  /**
   * The chassis with the chosen kit pieces fused into one geometry (`pieces`: a kit map; missing means stock), and its
   * see-through panes. `farGeo`, `farPanes`: the same from the chassis' reduced copy, where it has one (else null, []).
   */
  const chassis = (x, pieces = null) => {
    const f = frame(x), sel = sanitizeKit(pieces, f.id, f.kits), on = (k) => k === 'body' || sel[k] !== KIT_NONE, names = Object.keys(f.pieces).filter(on);
    const body = (src) => keep(f.file ? combine(names.map((k) => src.pieces[k])) : fuse(names.map((k) => src.pieces[k].clone())));
    return memo(`c:${f.key}:${f.far ? 'far' : ''}:${names.join()}`, () => ({
      ...f, geo: body(f), panes: f.panes.filter((p) => on(p.piece)),
      farGeo: f.far ? body(f.far) : null, farPanes: f.far ? f.far.panes.filter((p) => on(p.piece)) : [],
    }));
  };
  /** `size`: the seat a reactor is built for (null: the contract's). A reactor from a file has no moving nodes. */
  const reactor = (x) => { const p = pick(REACTORS, x, 'reactor'); return memo('r:' + p.key, () => {
    if (p.file) return { geo: p.file.geo, farGeo: p.file.far ? p.file.far.geo : null, exit: p.file.exit, flames: p.file.flames, nodes: [], size: p.file };
    const r = REACTORS[p.pid](q); return { geo: keep(fuse(r.list)), farGeo: null, exit: r.exit, flames: r.flames, nodes: r.nodes.map(node), size: null };
  }); };
  /**
   * An aero kit is fitted to its chassis: the room above and behind the wing mount and the nose differ. A wing from a
   * file is the rear element alone, and one shape: `k` shrinks it where the chassis' pad, or the room above and behind
   * its mount, is smaller than the wing. A chassis that takes the kit's front element keeps the generated one.
   */
  const wing = (x, chassisId) => { const ch = frame(chassisId), p = pick(WINGS, x, 'wing'); return memo('a:' + p.key + ':' + ch.key, () => {
    const H = ch.hard, ctx = { top: ENV.top - H.wingMount[1], tailRoom: ENV.tail - 0.01 - H.wingMount[2], nose: H.frontNose, noseHalf: H.noseHalf }, f = p.file;
    if (f) {
      const seat = ch.seats.wing, room = (space, reach) => (reach > 1e-6 ? space / reach : 1);
      const k = Math.min(1, seat.width / f.width, seat.length / f.length, room(ctx.top, f.box.max[1]), room(ctx.tailRoom, f.box.max[2]), room(ENV.halfWidth, Math.max(f.box.max[0], -f.box.min[0])));
      let front = null, nodes = f.flap ? [{ kind: 'flap', side: 0, pos: f.flap.pos, geo: f.flap.geo, farGeo: f.far && f.far.flap ? f.far.flap.geo : null, rest: 0 }] : [];
      if (ch.front) {
        const w = WINGS[id(WINGS, p.pid, 'wing')](q, ctx); for (const g of [...w.rear, ...w.nodes.filter((n) => n.kind === 'flap').flatMap((n) => n.list)]) g.dispose();      // a wing that exists only as a file borrows the default wing's front
        front = keep(fuse(w.front)); nodes = [...nodes, ...w.nodes.filter((n) => n.kind !== 'flap').map(node)];
      }
      return { rear: f.rear, farRear: f.far ? f.far.rear : null, front, k, nodes };
    }
    const w = WINGS[p.pid](q, ctx);
    if (!ch.front) for (const g of [...w.front, ...w.nodes.filter((n) => n.kind === 'canard').flatMap((n) => n.list)]) g.dispose();      // the car has a splitter of its own
    return { rear: keep(fuse(w.rear)), farRear: null, front: ch.front ? keep(fuse(w.front)) : null, k: 1, nodes: w.nodes.filter((n) => ch.front || n.kind !== 'canard').map(node) };
  }); };
  /**
   * One wheel: `side` -1 left, +1 right. The fixed half carries the chassis' fender, if it has one. `seat`: the seat the
   * wheel is built for (null: the contract's); a wheel from a file is built for its own radius and width.
   */
  const wheel = (x, rear, side, chassisId) => { const ch = frame(chassisId), p = pick(WHEELS, x, 'wheels'); return memo(`w:${p.key}:${rear ? 1 : 0}:${side}:${ch.fender ? ch.key : '-'}`, () => {
    if (p.file) {
      const f = p.file, halves = (src) => { const fixed = [src.fixed && src.fixed.toNonIndexed(), ch.fender && fender(ch.fender, f.R, f.W)].filter(Boolean); return [side > 0 ? src.spin : keep(mirrorIndexed(src.spin)), keep(fuse(side > 0 ? fixed : mirrored(fixed)))]; };
      const [spin, fixed] = halves(f), [farSpin, farFixed] = f.far ? halves(f.far) : [null, null];
      return { R: f.R, W: f.W, seat: { radius: f.R, width: f.W }, spin, fixed, farSpin, farFixed };
    }
    const w = WHEELS[p.pid](rear, q), fixed = ch.fender ? [...w.fixed, fender(ch.fender, w.R, w.W)] : w.fixed;
    return { R: w.R, W: w.W, seat: null, spin: keep(fuse(side > 0 ? w.spin : mirrored(w.spin))), fixed: keep(fuse(side > 0 ? fixed : mirrored(fixed))), farSpin: null, farFixed: null };
  }); };
  /**
   * One axle of a build (right side): where the hub is, how far the wheel is scaled to the seat, and the wishbones (the
   * model mirrors the mesh for the left). A closed body from a file has no wishbones: geo is null.
   * The mount is the hub of the seat's own wheel: a narrower wheel moves out until its outer face is the seat's.
   */
  const arm = (chassisId, wheelsId, rear) => { const ch = frame(chassisId), p = pick(WHEELS, wheelsId, 'wheels'); return memo(`s:${ch.key}:${p.key}:${rear ? 1 : 0}`, () => {
    const mount = rear ? 'wheel_rr' : 'wheel_fr', seat = ch.seats[mount], w = wheel(wheelsId, rear, 1, chassisId), std = w.seat || seatOf(mount), sr = seat.radius / std.radius, sw = seat.width / std.width;
    const W = w.W * sw, hubX = ch.mounts[mount][0] + (seat.width - W) / 2, base = { hubX, z: ch.mounts[mount][2], sr, sw, R: w.R * sr, W };
    if (!ch.hard.pivot) return { ...base, geo: null, px: 0, mid: 0, len: 1 };
    const [px, yLo, yHi] = ch.hard.pivot[rear ? 'r' : 'f'], len = hubX - W / 2 - 0.05 - px, mid = (yLo + yHi) / 2;
    return { ...base, geo: keep(fuse([wishbones(len, yLo - mid, yHi - mid)])), px, mid, len };
  }); };
  return {
    quality, flameGeo, chassis, reactor, wing, wheel, arm,
    /** A recycled material of `kind` ('lit', 'ghost' or 'flame'), or a new one from `make()`. The caller sets every value it shows. */
    take(kind, make) { return pool[kind].pop() || make(); },
    /** Hand a material back for the next model. After dispose() it is freed at once. */
    give(kind, material) { if (gone) material.dispose(); else pool[kind].push(material); },
    /** Geometries and triangles held so far, and materials waiting for their next model. */
    stats() { let t = 0; for (const g of owned) t += g.index.count / 3; return { geometries: owned.length + 1, triangles: t, materials: pool.lit.length + pool.ghost.length + pool.flame.length }; },
    /** Frees every geometry and every waiting material. Do not use the kit afterwards. */
    dispose() { gone = true; for (const k of Object.keys(pool)) { for (const m of pool[k]) m.dispose(); pool[k].length = 0; } for (const g of [...owned, ...loose]) g.dispose(); owned.length = loose.length = 0; cache.clear(); flameGeo.dispose(); },
  };
}

/**
 * request: { parts: { chassis, wheels, reactor, wing }, pieces?: { <kit slot>: piece id } (default: stock), livery: what carMaterial.setLivery takes (loadouts.paintOf(loadout)),
 *            glow: hex, trail?: hex of the exhaust flame and the trails (default: glow),
 *            partFiles?: false builds every part generated, even where a model file has been adopted (default true),
 *            detail?: 'full' (default) or 'far': every part that is saved with a reduced copy is drawn from the copy.
 *              A part without one is drawn in full either way.
 *            role: 'player' | 'rival' | 'ghost', envMap?, envMapIntensity? }
 * Returns a ShipModel with update(cue, dt), plus setLivery, setGlow, setTrail, anchors, corners, info and `detail`.
 * Every part is placed from the chassis' mounts (contracts CAR_MOUNTS): the reactor in `reactor`, the aero kit's rear
 * element on `wing`, the wheels at the four wheel mounts.
 * `envMap` null lets the material use scene.environment (the garage studio); a race passes the cars' own capture.
 */
export function buildCarModel(kit, request) {
  const { pieces = null, livery, glow, role = 'player', envMap = null, envMapIntensity = 1 } = request, ghost = role === 'ghost';
  const parts = request.partFiles === false ? Object.fromEntries(Object.entries(request.parts).map(([slot, x]) => [slot, x + GEN])) : request.parts;
  const ch = kit.chassis(parts.chassis, pieces), re = kit.reactor(parts.reactor), wi = kit.wing(parts.wing, parts.chassis), M = ch.mounts;
  const std = re.size || CAR_MOUNTS.reactor.seat, seat = ch.seats.reactor, rs = Math.min(seat.width / std.width, seat.height / std.height);      // a smaller socket takes a smaller reactor
  const rc = [M.reactor[0], M.reactor[1], Math.min(M.reactor[2], ENV.tail - 0.01 - re.exit * rs)];      // the reactor slides forward until its nozzle is inside the envelope
  const material = ghost ? kit.take('ghost', () => createGhostMaterial(glow)) : kit.take('lit', () => createCarMaterial());
  if (ghost) glowColor(glow, CAR_GLOW.ghost, material.color);
  else { material.envMap = envMap; material.envMapIntensity = envMapIntensity; setLivery(material, livery); setLamps(material, glow); }
  const root = new Group(), body = new Group(); root.add(body);
  const put = (geo, pos, parent = body) => { if (!geo) return null; const m = new Mesh(geo, material); if (pos) m.position.set(pos[0], pos[1], pos[2]); parent.add(m); return m; };
  // `far`: where a part has a reduced copy, the car is drawn from it
  const far = request.detail === 'far', of = (geo, farGeo) => (far && farGeo) || geo, copy = far && !!ch.farGeo;
  put(copy ? ch.farGeo : ch.geo); put(of(re.geo, re.farGeo), rc).scale.setScalar(rs); const rear = put(of(wi.rear, wi.farRear), M.wing); if (rear) rear.scale.setScalar(wi.k); put(wi.front);

  for (const p of copy ? ch.farPanes : ch.panes) { const m = put(p.geo); if (!ghost) { m.material = paneMaterial(material, p.opacity); m.renderOrder = RENDER_ORDER.glass; } }

  // animated nodes
  const nodes = [];
  const at = (o, p, k = 1) => [o[0] + p[0] * k, o[1] + p[1] * k, o[2] + p[2] * k];
  const addNode = (n, origin, k = 1) => { const mesh = put(of(n.geo, n.farGeo), at(origin, n.pos, k)); if (mesh && n.kind !== 'iris') mesh.scale.setScalar(k); nodes.push({ kind: n.kind, side: n.side, k, rest: n.rest, mesh, v: 0 }); };
  for (const n of re.nodes) addNode(n, rc, rs);
  for (const n of wi.nodes) addNode(n, n.kind === 'flap' ? M.wing : [0, 0, 0], n.kind === 'flap' ? wi.k : 1);

  // wheels and wishbones
  const wheels = [], corners = [];
  for (let i = 0; i < 4; i++) {
    const side = i % 2 ? 1 : -1, rear = i >= 2, w = kit.wheel(parts.wheels, rear, side, parts.chassis), a = kit.arm(parts.chassis, parts.wheels, rear), z = a.z, rest = ENV.road + a.R;
    const g = new Group(); g.position.set(side * a.hubX, rest, z); g.scale.set(a.sw, a.sr, a.sr); put(of(w.spin, w.farSpin), null, g); put(of(w.fixed, w.farFixed), null, g); root.add(g); wheels.push(g);
    const arm = put(a.geo, [side * a.px, a.mid, z]); if (arm) arm.scale.x = side;
    corners.push({ side, rear, rest, R: a.R, W: a.W, hubX: a.hubX, len: a.len, y: rest, arm });
  }
  // flames
  const flames = [];
  if (!ghost) for (const f of re.flames) {
    const mat = kit.take('flame', () => { const fm = new ShaderMaterial({ vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG, uniforms: { uColor: { value: new Color() }, uBoost: { value: 0 }, uTime: { value: 0 } }, transparent: true, blending: AdditiveBlending, depthWrite: false }); fm.userData.glow = true; return fm; });
    const m = new Mesh(kit.flameGeo, mat); m.position.set(...at(rc, f.pos, rs)); const sp = m.userData.spec = { ...f, r: f.r * rs }; m.scale.set(sp.r * sp.sx, sp.r * sp.sy, 0.6); m.renderOrder = RENDER_ORDER.effect; m.visible = false; body.add(m); flames.push(m);
  }
  const state = { flame: 0, lean: 0, brake: 0, glow, trail: request.trail ?? glow, ownTrail: request.trail !== undefined && request.trail !== null }; let freed = false;
  const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));

  function update(cue, dt) {
    const s = cue.suspension || 0;
    body.position.y = -(1 - RIG.travelGain) * s;                              // the body shows 35% of the travel, the wheels all of it
    state.lean = damp(state.lean, -cue.steer * Math.min(cue.speed / RIG.leanSpeed, 1) * RIG.lean, RIG.leanLambda, dt);
    const roll = body.rotation.z = state.lean + (cue.bank || 0);             // `bank` is set by the aero lab's drift test only
    for (let i = 0; i < 4; i++) {
      const c = corners[i], g = wheels[i];
      c.y = damp(c.y, cue.isAirborne ? c.rest - RIG.droop : c.rest - s, cue.isAirborne ? RIG.wheelLambdaAir : RIG.wheelLambdaGround, dt);
      g.position.y = c.y;
      if (!c.rear) g.rotation.y = -cue.steer * RIG.steerLock;
      const sp = g.children[0]; sp.rotation.x -= Math.min(cue.speed / c.R, 40) * dt; if (sp.rotation.x < -Math.PI * 2) sp.rotation.x += Math.PI * 2;
      if (c.arm) c.arm.rotation.z = c.side * Math.atan2(c.y - body.position.y - c.side * c.hubX * roll - c.arm.position.y, c.len);   // the arm lives in the rolled body, the wheel does not
    }
    const limp = !!cue.isLimpMode, boost = cue.boost || 0;
    // exhaust: nothing at rest and when coasting, a thin plume under power, a longer brighter one with shock diamonds in a boost
    state.flame = damp(state.flame, limp ? 0 : 0.55 * cue.throttle + 1.2 * boost, RIG.flameLambda, dt);
    const lit = Math.min(1, state.flame / 0.3);
    for (const f of flames) {
      const sp = f.userData.spec; f.visible = state.flame > 0.03; f.scale.set(sp.r * sp.sx * (1 + 0.06 * boost), sp.r * sp.sy * (1 + 0.06 * boost), state.flame * (0.55 + 1.2 * sp.r));
      glowColor(state.trail, (CAR_GLOW.flameCruise + (CAR_GLOW.flameBoost - CAR_GLOW.flameCruise) * boost) * lit, f.material.uniforms.uColor.value); f.material.uniforms.uBoost.value = boost; f.material.uniforms.uTime.value = cue.time || 0;
    }
    for (const n of nodes) {
      if (n.kind === 'iris') { n.v = damp(n.v, boost, RIG.nodeLambda, dt); const k = (0.86 + 0.24 * n.v) * n.k; n.mesh.scale.set(k, k, n.k); }
      else if (n.kind === 'flap') { const brake = (1 - cue.throttle) * Math.min(cue.speed / 40, 1); n.v = damp(n.v, cue.driftDir ? 0.62 : brake, RIG.nodeLambda, dt); n.mesh.rotation.x = -(n.rest + 0.40 * n.v); }
      else if (n.kind === 'canard') { n.v = damp(n.v, cue.isAirborne ? 0.5 : cue.steer * n.side, RIG.nodeLambda, dt); n.mesh.rotation.x = -0.22 * n.v; }
    }
    // lamps: tail lamps brighten off the throttle at speed (the same cue raises the air brake); amber hazard flash in Limp Mode
    state.brake = damp(state.brake, (1 - cue.throttle) * Math.min(cue.speed / RIG.brakeSpeed, 1), RIG.brakeLambda, dt);
    if (!ghost) setLamps(material, state.glow, limp ? { hazard: ((cue.time * RIG.hazardHz) % 1) < 0.5 ? 1 : RIG.hazardLow } : { brake: state.brake });
  }
  // rest pose
  update({ speed: 0, steer: 0, throttle: 0, suspension: 0, isAirborne: false, boost: 0, driftDir: 0, driftTier: 0, isLimpMode: false, time: 0 }, 1);
  let tris = 0, meshes = 0; root.traverse((o) => { if (o.isMesh) { meshes++; tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; } });
  return {
    root, wheels, flames, glowMaterials: [], bodyMaterials: ghost ? [] : [material], update,
    body, material, corners, detail: far ? 'far' : 'full', info: { triangles: Math.round(tris), meshes },
    anchors: { trail: [M.trail_l, M.trail_r], nozzle: re.flames.map((f) => at(rc, f.pos, rs)), wingMount: M.wing, frontNose: ch.hard.frontNose, rearCore: rc, mounts: M },
    setLivery(l) { if (!ghost) setLivery(material, l); },
    /** The glow colour. The flame follows it unless the build has a trail colour of its own (request.trail, setTrail). */
    setGlow(hex) { state.glow = hex; if (!state.ownTrail) state.trail = hex; if (!ghost) setLamps(material, hex, { brake: state.brake }); else glowColor(hex, CAR_GLOW.ghost, material.color); },
    /** The colour of the exhaust flame; null or undefined hands it back to the glow colour. */
    setTrail(hex) { state.ownTrail = hex !== undefined && hex !== null; state.trail = state.ownTrail ? hex : state.glow; },
    /** Hands the materials back to the kit, once. The geometries belong to the kit as well: a model frees nothing itself. */
    dispose() { if (freed) return; freed = true; kit.give(ghost ? 'ghost' : 'lit', material); for (const f of flames) kit.give('flame', f.material); },
  };
}
