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
import { CHASSIS, WHEELS, REACTORS, WINGS, fender, wishbones, ENV, QUALITY } from './carVisuals.js';
import { createCarMaterial, createGhostMaterial, setLivery, setLamps, CAR_GLOW } from './carMaterial.js';
import { mirrorX } from './carGeo.js';
import { DEFAULT_PARTS } from './carParts.js';
import { glowColor, RENDER_ORDER } from '../render/glow.js';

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
const mirrored = (list) => list.map((g) => { const m = mirrorX(g); g.dispose(); return m; });

/**
 * The geometry of every part at one detail level ('high' or 'low'), built on first use and cached. One kit per level serves
 * the garage and every race of a session; dispose it only when the page goes away. Unknown ids fall back to DEFAULT_PARTS.
 */
export function createCarKit({ quality = 'high' } = {}) {
  const q = QUALITY[quality] || QUALITY.high, cache = new Map(), owned = [];
  const memo = (key, make) => { let v = cache.get(key); if (v === undefined) { v = make(); cache.set(key, v); } return v; };
  const keep = (g) => { if (g) owned.push(g); return g; };
  const id = (table, x, slot) => (table[x] ? x : DEFAULT_PARTS[slot]);
  const pool = { lit: [], ghost: [], flame: [] }; let gone = false;
  // the exhaust plume: an outer cone and a short inner core (both open, unit radius at the nozzle, unit length along +Z)
  const cone = (r0, r1, len) => new CylinderGeometry(r1, r0, len, 20, 6, true).rotateX(Math.PI / 2).translate(0, 0, len / 2);
  const plume = [cone(1, 0.22, 1), cone(0.56, 0.08, 0.5)], flameGeo = mergeGeometries(plume); for (const g of plume) g.dispose();
  const node = (n) => ({ kind: n.kind, side: n.side || 0, pos: n.pos, geo: keep(fuse(n.list)) });

  const chassis = (x) => memo('c:' + id(CHASSIS, x, 'chassis'), () => { const c = CHASSIS[id(CHASSIS, x, 'chassis')](q); return { id: id(CHASSIS, x, 'chassis'), geo: keep(fuse(c.list)), hard: c.hard, fender: c.fender }; });
  const reactor = (x) => memo('r:' + id(REACTORS, x, 'reactor'), () => { const r = REACTORS[id(REACTORS, x, 'reactor')](q); return { geo: keep(fuse(r.list)), exit: r.exit, flames: r.flames, nodes: r.nodes.map(node) }; });
  /** An aero kit is fitted to its chassis: the room above and behind the wing mount and the nose differ. */
  const wing = (x, chassisId) => { const ch = chassis(chassisId); return memo('a:' + id(WINGS, x, 'wing') + ':' + ch.id, () => {
    const H = ch.hard, w = WINGS[id(WINGS, x, 'wing')](q, { top: ENV.top - H.wingMount[1], tailRoom: ENV.tail - 0.01 - H.wingMount[2], nose: H.frontNose, noseHalf: H.noseHalf });
    return { rear: keep(fuse(w.rear)), front: keep(fuse(w.front)), nodes: w.nodes.map(node) };
  }); };
  /** One wheel: `side` -1 left, +1 right. The fixed half carries the chassis' fender, if it has one. */
  const wheel = (x, rear, side, chassisId) => { const ch = chassis(chassisId), wid = id(WHEELS, x, 'wheels'); return memo(`w:${wid}:${rear ? 1 : 0}:${side}:${ch.fender ? ch.id : '-'}`, () => {
    const w = WHEELS[wid](rear, q), fixed = ch.fender ? [...w.fixed, fender(ch.fender, w.R, w.W)] : w.fixed;
    return { R: w.R, W: w.W, spin: keep(fuse(side > 0 ? w.spin : mirrored(w.spin))), fixed: keep(fuse(side > 0 ? fixed : mirrored(fixed))) };
  }); };
  /** The wishbones of one axle (right side; the model mirrors the mesh for the left). */
  const arm = (chassisId, wheelsId, rear) => { const ch = chassis(chassisId), wid = id(WHEELS, wheelsId, 'wheels'); return memo(`s:${ch.id}:${wid}:${rear ? 1 : 0}`, () => {
    const w = wheel(wid, rear, 1, chassisId), [px, yLo, yHi] = ch.hard.pivot[rear ? 'r' : 'f'], hubX = ENV.halfWidth - w.W / 2 - (ch.fender ? ch.fender.over : 0), len = hubX - w.W / 2 - 0.05 - px, mid = (yLo + yHi) / 2;
    return { geo: keep(fuse([wishbones(len, yLo - mid, yHi - mid)])), px, mid, len, hubX };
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
    dispose() { gone = true; for (const k of Object.keys(pool)) { for (const m of pool[k]) m.dispose(); pool[k].length = 0; } for (const g of owned) g.dispose(); owned.length = 0; cache.clear(); flameGeo.dispose(); },
  };
}

/**
 * request: { parts: { chassis, wheels, reactor, wing }, livery: { primary, secondary, metalness, roughness }, glow: hex,
 *            role: 'player' | 'rival' | 'ghost', envMap?, envMapIntensity? }
 * Returns a ShipModel with update(cue, dt), plus setLivery, setGlow, anchors, corners and info.
 * `envMap` null lets the material use scene.environment (the garage studio); a race passes the cars' own capture.
 */
export function buildCarModel(kit, request) {
  const { parts, livery, glow, role = 'player', envMap = null, envMapIntensity = 1 } = request, ghost = role === 'ghost';
  const ch = kit.chassis(parts.chassis), re = kit.reactor(parts.reactor), wi = kit.wing(parts.wing, parts.chassis), H = ch.hard;
  const rc = [0, H.rearCore[1], Math.min(H.rearCore[2], ENV.tail - 0.01 - re.exit)];      // the reactor slides forward until its nozzle is inside the envelope
  const material = ghost ? kit.take('ghost', () => createGhostMaterial(glow)) : kit.take('lit', () => createCarMaterial());
  if (ghost) glowColor(glow, CAR_GLOW.ghost, material.color);
  else { material.envMap = envMap; material.envMapIntensity = envMapIntensity; setLivery(material, livery); setLamps(material, glow); }
  const root = new Group(), body = new Group(); root.add(body);
  const put = (geo, pos, parent = body) => { if (!geo) return null; const m = new Mesh(geo, material); if (pos) m.position.set(pos[0], pos[1], pos[2]); parent.add(m); return m; };
  put(ch.geo); put(re.geo, rc); put(wi.rear, H.wingMount); put(wi.front);

  // animated nodes
  const nodes = [];
  const addNode = (n, origin) => nodes.push({ kind: n.kind, side: n.side, mesh: put(n.geo, [origin[0] + n.pos[0], origin[1] + n.pos[1], origin[2] + n.pos[2]]), v: 0 });
  for (const n of re.nodes) addNode(n, rc);
  for (const n of wi.nodes) addNode(n, n.kind === 'flap' ? H.wingMount : [0, 0, 0]);

  // wheels and wishbones
  const wheels = [], corners = [];
  for (let i = 0; i < 4; i++) {
    const side = i % 2 ? 1 : -1, rear = i >= 2, w = kit.wheel(parts.wheels, rear, side, parts.chassis), a = kit.arm(parts.chassis, parts.wheels, rear), z = rear ? ENV.axleRear : ENV.axleFront, rest = w.R - 0.35;
    const g = new Group(); g.position.set(side * a.hubX, rest, z); put(w.spin, null, g); put(w.fixed, null, g); root.add(g); wheels.push(g);
    const arm = put(a.geo, [side * a.px, a.mid, z]); arm.scale.x = side;
    corners.push({ side, rear, rest, R: w.R, W: w.W, hubX: a.hubX, len: a.len, y: rest, arm });
  }
  // flames
  const flames = [];
  if (!ghost) for (const f of re.flames) {
    const mat = kit.take('flame', () => { const fm = new ShaderMaterial({ vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG, uniforms: { uColor: { value: new Color() }, uBoost: { value: 0 }, uTime: { value: 0 } }, transparent: true, blending: AdditiveBlending, depthWrite: false }); fm.userData.glow = true; return fm; });
    const m = new Mesh(kit.flameGeo, mat); m.position.set(rc[0] + f.pos[0], rc[1] + f.pos[1], rc[2] + f.pos[2]); m.userData.spec = f; m.scale.set(f.r * f.sx, f.r * f.sy, 0.6); m.renderOrder = RENDER_ORDER.effect; m.visible = false; body.add(m); flames.push(m);
  }
  const state = { flame: 0, lean: 0, brake: 0, glow }; let freed = false;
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
      c.arm.rotation.z = c.side * Math.atan2(c.y - body.position.y - c.side * c.hubX * roll - c.arm.position.y, c.len);   // the arm lives in the rolled body, the wheel does not
    }
    const limp = !!cue.isLimpMode, boost = cue.boost || 0;
    // exhaust: nothing at rest and when coasting, a thin plume under power, a longer brighter one with shock diamonds in a boost
    state.flame = damp(state.flame, limp ? 0 : 0.55 * cue.throttle + 1.2 * boost, RIG.flameLambda, dt);
    const lit = Math.min(1, state.flame / 0.3);
    for (const f of flames) {
      const sp = f.userData.spec; f.visible = state.flame > 0.03; f.scale.set(sp.r * sp.sx * (1 + 0.06 * boost), sp.r * sp.sy * (1 + 0.06 * boost), state.flame * (0.55 + 1.2 * sp.r));
      glowColor(state.glow, (CAR_GLOW.flameCruise + (CAR_GLOW.flameBoost - CAR_GLOW.flameCruise) * boost) * lit, f.material.uniforms.uColor.value); f.material.uniforms.uBoost.value = boost; f.material.uniforms.uTime.value = cue.time || 0;
    }
    for (const n of nodes) {
      if (n.kind === 'iris') { n.v = damp(n.v, boost, RIG.nodeLambda, dt); const k = 0.86 + 0.24 * n.v; n.mesh.scale.set(k, k, 1); }
      else if (n.kind === 'flap') { const brake = (1 - cue.throttle) * Math.min(cue.speed / 40, 1); n.v = damp(n.v, cue.driftDir ? 0.62 : brake, RIG.nodeLambda, dt); n.mesh.rotation.x = -(0.10 + 0.40 * n.v); }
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
    body, material, corners, info: { triangles: Math.round(tris), meshes },
    anchors: { trail: [[-H.trail[0], H.trail[1], H.trail[2]], H.trail.slice()], nozzle: re.flames.map((f) => [rc[0] + f.pos[0], rc[1] + f.pos[1], rc[2] + f.pos[2]]), wingMount: H.wingMount, frontNose: H.frontNose, rearCore: rc },
    setLivery(l) { if (!ghost) setLivery(material, l); },
    setGlow(hex) { state.glow = hex; if (!ghost) setLamps(material, hex, { brake: state.brake }); else glowColor(hex, CAR_GLOW.ghost, material.color); },
    /** Hands the materials back to the kit, once. The geometries belong to the kit as well: a model frees nothing itself. */
    dispose() { if (freed) return; freed = true; kit.give(ghost ? 'ghost' : 'lit', material); for (const f of flames) kit.give('flame', f.material); },
  };
}
