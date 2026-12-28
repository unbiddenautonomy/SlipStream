// src/render/shipRig.js — the cars: the stock space car, its pose on the drawn deck, wheels, flames, blob shadows and the
// respawn drone (Stage 2, 6.11).
//
// HULL_STATIONS, WHEELS, hullGeometry(), createStockKit(), buildStockModel(request, kit)   port of reference/web/ship.js
// RIVAL_GLOWS                                                                              racer ids 1..7, the same in every theme
// createShipRig({ track, prep, def, hooks, quality, carEnv })
//   -> { group, setLook(def, carEnv), setFirstPerson(on), update(race, view, dt), getMatrix(racerId), glowOf(racerId),
//        getTrail(racerId), getTips(racerId), dispose() }
//
// A racer's model is built the first time update sees it: hooks.parts.createShipModel?.(request) ?? the stock car. The rig
// owns root.matrix; the model owns everything below. Racers, the ghost and the interpolated poses are read exactly where
// debugScene.js reads them (race.racers, race.ghost.state, view.racers, view.ghost). A car has no barrel roll: its only
// roll is the physics value. Nothing in update allocates.
// Stage 4: a jet (vehicleType 'jet') is posed in the plain frame (jetPose.js), with its whole roll; its shadow lies on
// the deck under it and never fades out at height, and there is none over a gap (prompt 8.2).
// Stage 3: a request carries the racer's build (RaceConfig.loadouts, race.ghost.loadout), its id and the cars' own
// reflection capture (themeManager's assets(id).carEnv); getTrail hands the trail anchors of a garage model to carTrails.js.
import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, Group,
  InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, ShaderMaterial,
  SphereGeometry, TorusGeometry, Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createTrackFrame } from '../contracts.js';
import { surfaceBasis } from '../engine/trackProfile.js';
import { contactOffset } from './roadProfile.js';
import { GLOW, RENDER_ORDER, glowColor, bloomGuard } from './glow.js';
import { CAR_ENV } from './carEnv.js';
import { jetBasis } from './jetPose.js';
import { createJetKit, buildJetModel } from './jetRig.js';
import { deckHeight } from '../engine/jetPhysics.js';
import { sample } from '../engine/carPhysics.js';
import { TUNING } from '../engine/tuning.js';

// ---------------------------------------------------------------------------------------------------------------------
// The stock car (port of reference/web/ship.js). Nose toward -Z, up +Y, origin on the hull floor (0.35 m above the road
// for a car at rest). A car is 14 meshes and 2,228 triangles: paint, dark, glass, lights, four tyres, four rims, two flames.
// ---------------------------------------------------------------------------------------------------------------------

// hull loft stations: z, half width, floor y, roof y, corner exponent (2 = ellipse, higher = boxier)
export const HULL_STATIONS = [
  [-2.10, 0.16, 0.14, 0.24, 2.2], [-1.75, 0.46, 0.06, 0.32, 2.6], [-1.20, 0.72, 0.01, 0.42, 3.0], [-0.50, 0.84, 0.00, 0.52, 3.2],
  [0.30, 0.90, 0.00, 0.56, 3.2], [1.10, 0.90, 0.00, 0.55, 3.2], [1.75, 0.84, 0.04, 0.50, 3.0], [2.10, 0.72, 0.12, 0.42, 2.6],
];
const SEG = 16;   // points per station ring

/** [x, z] of the wheel centres: front left, front right, rear left, rear right. */
export const WHEELS = [[-0.83, -1.28], [0.83, -1.28], [-0.83, 1.30], [0.83, 1.30]];
export const WHEEL_REST_Y = -0.02;   // wheel centre against the hull floor: 0.33 m above the road, which is the tyre radius
export const WHEEL_RADIUS = 0.33;

export function hullGeometry(stations = HULL_STATIONS) {
  const n = stations.length, pos = [], idx = [];
  for (const [z, hw, y0, y1, e] of stations) {
    const cy = (y0 + y1) / 2, hh = (y1 - y0) / 2;
    for (let k = 0; k < SEG; k++) {
      const a = (k / SEG) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      // superellipse: |x/hw|^e + |y/hh|^e = 1
      const m = Math.pow(Math.pow(Math.abs(c), e) + Math.pow(Math.abs(s), e), -1 / e);
      pos.push(hw * c * m, cy + hh * s * m, z);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < SEG; k++) {
    const a = i * SEG + k, b = i * SEG + (k + 1) % SEG, c = a + SEG, d = b + SEG;
    idx.push(a, b, c, b, d, c);      // outward faces for a loft that runs toward +Z with rings counter-clockwise seen from +Z
  }
  // end caps (fans)
  const cap = (i, flip) => { const base = pos.length / 3, [z, , y0, y1] = stations[i]; pos.push(0, (y0 + y1) / 2, z); for (let k = 0; k < SEG; k++) { const a = i * SEG + k, b = i * SEG + (k + 1) % SEG; if (flip) idx.push(base, b, a); else idx.push(base, a, b); } };
  cap(0, true); cap(n - 1, false);   // the nose cap faces -Z, the tail cap +Z
  const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// One part of a merged geometry: non-indexed, position and normal only, moved to its place. mergeGeometries needs every
// part to have the same attributes and the same indexing, and the lofted hull has no uv.
function part(g, x = 0, y = 0, z = 0) {
  const p = g.index ? g.toNonIndexed() : g;
  if (p !== g) g.dispose();
  p.deleteAttribute('uv');
  return p.translate(x, y, z);
}
function merged(parts) { const g = mergeGeometries(parts); for (const p of parts) p.dispose(); return g; }

/** What all stock cars of a rig share: seven geometries and the two dark materials. The rig builds it once and disposes it. */
export function createStockKit() {
  const box = (w, h, d, x, y, z) => part(new BoxGeometry(w, h, d), x, y, z);
  const geo = {
    // hull, rear wing and its end plates
    paint: merged([part(hullGeometry()), box(1.7, 0.04, 0.38, 0, 0.82, 1.82), box(0.03, 0.16, 0.44, -0.85, 0.86, 1.82), box(0.03, 0.16, 0.44, 0.85, 0.86, 1.82)]),
    // side skirts, splitter, wing struts, thruster nozzles
    dark: merged([
      box(0.10, 0.16, 2.3, -0.90, 0.06, 0.15), box(0.10, 0.16, 2.3, 0.90, 0.06, 0.15), box(1.25, 0.04, 0.5, 0, 0.05, -1.80),
      box(0.05, 0.34, 0.24, -0.55, 0.64, 1.80), box(0.05, 0.34, 0.24, 0.55, 0.64, 1.80),
      part(new CylinderGeometry(0.17, 0.21, 0.32, 16, 1, true).rotateX(Math.PI / 2), -0.42, 0.26, 2.14),
      part(new CylinderGeometry(0.17, 0.21, 0.32, 16, 1, true).rotateX(Math.PI / 2), 0.42, 0.26, 2.14),
    ]),
    glass: new SphereGeometry(1, 20, 12).scale(0.50, 0.27, 1.02).translate(0, 0.50, -0.12),
    // nose blade, two tail bars, two thruster cores
    lights: merged([
      box(0.9, 0.025, 0.05, 0, 0.20, -1.86), box(0.34, 0.05, 0.03, -0.50, 0.44, 2.11), box(0.34, 0.05, 0.03, 0.50, 0.44, 2.11),
      part(new CylinderGeometry(0.15, 0.15, 0.02, 16).rotateX(Math.PI / 2), -0.42, 0.26, 2.06),
      part(new CylinderGeometry(0.15, 0.15, 0.02, 16).rotateX(Math.PI / 2), 0.42, 0.26, 2.06),
    ]),
    tyre: new CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.26, 20).rotateZ(Math.PI / 2),          // axle along X
    rim: new TorusGeometry(0.25, 0.035, 6, 18, Math.PI * 5 / 3).rotateY(Math.PI / 2),                // a 300 degree arc: the gap makes the spin visible
    flame: new ConeGeometry(0.15, 1.0, 12, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5),       // base at z = 0, tip at z = +1: scale.z is its length in metres
  };
  const dark = bloomGuard(new MeshStandardMaterial({ color: 0x0c0f16, metalness: 0.6, roughness: 0.45 }));
  const glass = bloomGuard(new MeshStandardMaterial({ color: 0x05080d, metalness: 1.0, roughness: 0.08 }));
  return { geo, dark, glass, dispose() { for (const k in geo) geo[k].dispose(); dark.dispose(); glass.dispose(); } };
}

/**
 * The stock car of one racer.
 * @param {{role?: 'player'|'rival'|'ghost', body?: number, glow?: number}} request  A ShipModelRequest (contract set 3).
 * @param {ReturnType<typeof createStockKit>} kit
 * @returns the ShipModel: { root, wheels, flames, glowMaterials, bodyMaterials, dispose }
 */
export function buildStockModel({ role = 'player', body = 0xffffff, glow = 0x22e0ff } = {}, kit) {
  const ghost = role === 'ghost', own = [];
  const emitter = (m) => { m.userData.glow = true; own.push(m); return m; };
  // the ghost is one additive hologram material on every part
  const holo = ghost ? emitter(new MeshBasicMaterial({ color: glowColor(glow, GLOW.ghost), transparent: true, opacity: 0.35, blending: AdditiveBlending, depthWrite: false })) : null;
  let paint = holo, lights = holo, flame = null;
  if (!ghost) {
    paint = bloomGuard(new MeshStandardMaterial({ color: body, metalness: 0.85, roughness: 0.22 })); own.push(paint);
    lights = emitter(new MeshBasicMaterial({ color: glowColor(glow, GLOW.shipLight) }));
    flame = emitter(new MeshBasicMaterial({ color: glowColor(glow, GLOW.flameIdle), transparent: true, opacity: 0.55, blending: AdditiveBlending, depthWrite: false, side: DoubleSide }));
  }
  const root = new Group(); root.matrixAutoUpdate = false;
  root.add(new Mesh(kit.geo.paint, paint), new Mesh(kit.geo.dark, holo ?? kit.dark), new Mesh(kit.geo.glass, holo ?? kit.glass), new Mesh(kit.geo.lights, lights));
  // a wheel is: group (the rig moves position.y and turns rotation.y) -> spinner (the rig turns rotation.x) -> tyre + rim
  const wheels = [];
  for (const [x, z] of WHEELS) {
    const w = new Group(), spin = new Group(), rim = new Mesh(kit.geo.rim, lights);
    w.position.set(x, WHEEL_REST_Y, z); rim.position.x = Math.sign(x) * 0.135;
    spin.add(new Mesh(kit.geo.tyre, holo ?? kit.dark), rim); w.add(spin); root.add(w); wheels.push(w);
  }
  const flames = [];
  if (flame) for (const s of [-1, 1]) { const f = new Mesh(kit.geo.flame, flame); f.position.set(s * 0.42, 0.26, 2.28); f.scale.z = 0.6; root.add(f); flames.push(f); }
  return {
    root, wheels, flames,
    glowMaterials: ghost ? [] : [lights],      // the rig recolours these (limp flicker). The hologram is left alone.
    bodyMaterials: ghost ? [] : [paint],
    dispose() { for (const m of own) m.dispose(); },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The rig
// ---------------------------------------------------------------------------------------------------------------------
export const RIVAL_GLOWS = Object.freeze([0xff5a5a, 0xffa93a, 0xffe14a, 0x6dff7a, 0x4ad8ff, 0x8f7dff, 0xff6ad5]);   // racer ids 1..7

const CAR_LIFT = 0.35, HANG = 4, HANG_LOWER = 0.3;     // m above the road; the drone holds a respawning car 4 m up, lowering it over 0.3 s
const GHOST_ID = 8, SLOTS = 9;
const BOOST_RATE = 8, FLAME_RATE = 12, WHEEL_RATE_GROUND = 30, WHEEL_RATE_AIR = 10;
const WHEEL_DROOP = -0.14, STEER_ANGLE = 0.35, SPIN_MAX = 40, LIMP_HZ = 5;
const SHADOW_W = 2.6, SHADOW_L = 5.2, SHADOW_FADE = 0.55, SHADOW_TOP = 6, SHADOW_LIFT = 0.03;
const DRONE_Y = 1.6, TAU = Math.PI * 2;
const JET_SHADOW_W = 4.8, JET_SHADOW_L = 5.4, JET_SHADOW_GROW = 60, JET_SHADOW_FADE = 0.55, JET_SHADOW_THIN = 0.75, JET_SHADOW_TOP = 48;
const ALPHA_VIS = TUNING.jet.ALPHA_VIS;
const damp = (k, dt) => 1 - Math.exp(-k * dt);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (e0, e1, v) => { const u = clamp01((v - e0) / (e1 - e0)); return u * u * (3 - 2 * u); };

function shadowMaterial() {
  const m = new ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    vertexShader: /* glsl */`
      attribute float aFade; varying float vFade; varying vec2 vUv;
      void main() { vFade = aFade; vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      varying float vFade; varying vec2 vUv;
      void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, vFade * (1.0 - smoothstep(0.2, 1.0, length(vUv * 2.0 - 1.0)))); }`,
  });
  return m;
}

/**
 * @param {{track: Object, prep: Object, def: Object, hooks: Object, quality: string, carEnv?: Object|null}} opts  the
 *   TrackDef, roadProfile's prepFrames result (for the drawn deck), the active ThemeDef, the StageHooks (hooks.parts), the
 *   QualityLevel and the look's reflection capture for car bodies (a PMREM render target, or null for the scene's own).
 */
export function createShipRig({ track, prep, def, hooks, quality, carEnv = null }) {
  const group = new Group();
  group.name = 'ships';
  const kit = createStockKit();
  let jetKit = null;                                  // only when the hooks give no jet model (debug scenes)
  let palette = def.palette, firstPerson = false, clock = 0, race = null;
  const slots = [];                                   // racer id -> { model, cue, glow, boost, flame, limp, shown } (id 8: the ghost)
  const trail = { anchors: null, glow: 0 };           // getTrail's reused record

  // blob shadows
  const shadowGeo = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), shadowMat = shadowMaterial();
  const shadows = new InstancedMesh(shadowGeo, shadowMat, SLOTS);
  const fade = new InstancedBufferAttribute(new Float32Array(SLOTS), 1);
  shadowGeo.setAttribute('aFade', fade);
  shadows.renderOrder = RENDER_ORDER.shadow; shadows.frustumCulled = false; shadows.count = 0;
  // respawn drones: body, flat rotor ring, tether
  const rotorMat = new MeshBasicMaterial({ color: glowColor(palette.rail, GLOW.shipLight) });
  const tetherMat = new MeshBasicMaterial({ color: glowColor(palette.rail, GLOW.shipLight / 2) });
  rotorMat.userData.glow = true; tetherMat.userData.glow = true;
  const droneGeos = [new BoxGeometry(0.9, 0.22, 0.9), new TorusGeometry(0.7, 0.03, 6, 24).rotateX(Math.PI / 2), new BoxGeometry(0.04, 1.6, 0.04)];
  const drones = [new InstancedMesh(droneGeos[0], kit.dark, 8), new InstancedMesh(droneGeos[1], rotorMat, 8), new InstancedMesh(droneGeos[2], tetherMat, 8)];
  for (const im of [shadows, ...drones]) { im.frustumCulled = false; im.count = 0; group.add(im); }

  // scratch
  const fr = createTrackFrame(), eX = new Vector3(), nL = new Vector3(), P = new Vector3();
  const fwd0 = new Vector3(), fwd = new Vector3(), up = new Vector3(), right = new Vector3(), back = new Vector3();
  const m = new Matrix4(), local = new Matrix4(), col = new Color();

  function disposeModels() {
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s) continue;
      s.model.root.removeFromParent();
      s.model.dispose();
      slots[i] = null;
    }
  }

  function build(id, r) {
    const ghost = id === GHOST_ID, player = !ghost && r.isPlayer;
    const loadouts = (race.config && race.config.loadouts) || null;              // contract set 4: the builds of this race
    let body, glow, trailHex, loadout = null;
    if (ghost) { body = palette.ghostCar; glow = palette.ghostCar; loadout = (race.ghost && race.ghost.loadout) || (loadouts && loadouts[0]) || null; }
    else if (player) {
      loadout = (loadouts && loadouts[id]) || hooks.parts.getDefaultLoadout();
      const livery = hooks.parts.describeLivery(loadout);
      body = livery && livery.body !== undefined ? livery.body : palette.playerCar;
      glow = livery && livery.glow !== undefined ? livery.glow : palette.rail;
      trailHex = livery && livery.trail !== undefined ? livery.trail : undefined;      // contract set 8: the build's own trail colour
    } else { body = palette.rivalCar; glow = RIVAL_GLOWS[(id - 1) % RIVAL_GLOWS.length]; loadout = (loadouts && loadouts[id]) || null; }
    const request = {
      vehicleType: r.vehicleType || 'car', role: ghost ? 'ghost' : player ? 'player' : 'rival', body, glow, trail: trailHex ?? glow, loadout, quality,
      racerId: id, envMap: carEnv ? carEnv.texture : null, envMapIntensity: CAR_ENV.intensity,
    };
    const jet = request.vehicleType === 'jet';
    const model = (hooks.parts.createShipModel && hooks.parts.createShipModel(request))
      || (jet ? buildJetModel(jetKit || (jetKit = createJetKit({ quality: quality === 'HIGH' ? 'high' : 'low' })), request) : buildStockModel(request, kit));
    model.root.matrixAutoUpdate = false;
    group.add(model.root);
    const cue = { speed: 0, steer: 0, throttle: 0, suspension: 0, isAirborne: false, boost: 0, driftDir: 0, driftTier: 0, isLimpMode: false, time: 0, overdrive: false, pitchIn: 0, roll: 0 };
    return { model, cue, glow, trail: trailHex ?? glow, boost: 0, flame: 0, limp: false, shown: false, jet };
  }

  /** Writes the root matrix from an interpolated pose; returns the height the drone holds it at. */
  function pose(model, p, respawnTimer, jet) {
    const hang = respawnTimer > 0 ? HANG * smooth(0, HANG_LOWER, respawnTimer) : 0;
    if (jet) {
      jetBasis(track, p, P, fwd, up, fr, true, hang);
      right.crossVectors(fwd, up); back.copy(fwd).negate();
      model.root.matrix.makeBasis(right, up, back).setPosition(P);
      model.root.matrixWorldNeedsUpdate = true;
      return;
    }
    const lift = contactOffset(track, prep, p.t, p.x, 0.9) * (1 - clamp01(p.y / 0.5));
    track.getFrameAt(p.t, fr);
    surfaceBasis(fr, p.x, eX, nL);
    track.trackToWorld(p.t, p.x, p.y + CAR_LIFT + p.suspension + lift + hang, P);
    const ch = Math.cos(p.heading), sh = Math.sin(p.heading), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
    fwd0.copy(fr.tangent).multiplyScalar(ch).addScaledVector(eX, sh).normalize();
    fwd.copy(fwd0).multiplyScalar(cp).addScaledVector(nL, sp);                     // pitched toward nL
    up.copy(nL).multiplyScalar(cp).addScaledVector(fwd0, -sp);
    if (p.roll !== 0) up.applyAxisAngle(fwd, p.roll);                             // the physics lean only: no barrel rolls
    right.crossVectors(fwd, up);
    back.copy(fwd).negate();
    model.root.matrix.makeBasis(right, up, back).setPosition(P);
    model.root.matrixWorldNeedsUpdate = true;
  }

  function animate(s, r, p, dt) {
    const cue = s.cue, model = s.model;
    cue.speed = r.speed; cue.steer = r.steer; cue.throttle = r.throttle; cue.suspension = r.suspension; cue.isAirborne = r.isAirborne;
    cue.driftDir = r.driftDir; cue.driftTier = r.driftTier; cue.isLimpMode = r.isLimpMode; cue.time = clock;
    cue.overdrive = r.isOverdrive; cue.roll = p.roll; cue.airBrake = r.airBrakeOpen;
    // a jet's stick, recovered from pitch = gamma + ALPHA_VIS x pitchIn (prompt 8.1); 0 for a car
    cue.pitchIn = s.jet ? Math.max(-1, Math.min(1, (r.pitch - Math.asin(Math.max(-1, Math.min(1, r.vy / Math.max(r.speed, 1))))) / ALPHA_VIS)) : 0;
    s.boost += ((r.boostTimer > 0 || r.isOverdrive ? 1 : 0) - s.boost) * damp(BOOST_RATE, dt);
    cue.boost = s.boost;
    if (model.update) { model.update(cue, dt); return; }
    const air = r.isAirborne, wy = air ? WHEEL_DROOP : WHEEL_REST_Y - p.suspension, wk = damp(air ? WHEEL_RATE_AIR : WHEEL_RATE_GROUND, dt);
    const spin = Math.min(r.speed / WHEEL_RADIUS, SPIN_MAX) * dt;
    for (let i = 0; i < model.wheels.length; i++) {
      const w = model.wheels[i];
      w.position.y += (wy - w.position.y) * wk;
      if (i < 2) w.rotation.y = -r.steer * STEER_ANGLE;
      const sp = w.children[0];
      sp.rotation.x -= spin;
      if (sp.rotation.x < -TAU || sp.rotation.x > TAU) sp.rotation.x %= TAU;
    }
    const limp = r.isLimpMode;
    s.flame += ((limp ? 0 : 0.25 + 0.5 * r.throttle + 1.2 * s.boost) - s.flame) * damp(FLAME_RATE, dt);
    if (model.flames.length) {
      glowColor(s.glow, GLOW.flameIdle + (GLOW.flameBoost - GLOW.flameIdle) * s.boost, model.flames[0].material.color);
      for (const f of model.flames) { f.scale.z = s.flame; f.visible = s.flame >= 0.02; }
    }
    if (limp) {
      glowColor(palette.hazardGlow, GLOW.shipLight * (clock * LIMP_HZ - Math.floor(clock * LIMP_HZ) < 0.5 ? 1 : 0.15), col);
      for (const mat of model.glowMaterials) mat.color.copy(col);
    } else if (s.limp) {
      glowColor(s.glow, GLOW.shipLight, col);
      for (const mat of model.glowMaterials) mat.color.copy(col);
    }
    s.limp = limp;
  }

  /** A jet's shadow: on the deck under it, growing and fading with height but never gone; none over a gap. */
  function jetShadow(n, p, out) {
    track.getFrameAt(p.t, fr);
    const tk = race.tk;
    if (out || fr.isGap || !tk) return n;
    const q = (p.t * tk.L) / tk.ds, floor = deckHeight(fr.profileType, sample(tk.W, q), sample(tk.blend, q), p.x, sample(tk.lift, q));
    P.copy(fr.position).addScaledVector(fr.binormal, p.x).addScaledVector(fr.normal, floor + SHADOW_LIFT);
    const h = Math.max(0, p.y - floor), k = 1 + h / JET_SHADOW_GROW, sx = JET_SHADOW_W * k, sz = JET_SHADOW_L * k;
    const T = fr.tangent, B = fr.binormal, N = fr.normal;
    m.set(B.x * sx, N.x, -T.x * sz, P.x,
      B.y * sx, N.y, -T.y * sz, P.y,
      B.z * sx, N.z, -T.z * sz, P.z,
      0, 0, 0, 1);
    shadows.setMatrixAt(n, m);
    fade.array[n] = JET_SHADOW_FADE * (1 - JET_SHADOW_THIN * Math.min(1, h / JET_SHADOW_TOP));
    return n + 1;
  }

  /** One blob shadow on the drawn deck under (t, x); returns the next free instance. */
  function shadow(n, p, out) {
    track.getFrameAt(p.t, fr);
    if (out || fr.isGap) return n;
    surfaceBasis(fr, p.x, eX, nL);
    track.trackToWorld(p.t, p.x, contactOffset(track, prep, p.t, p.x, 0.9) + SHADOW_LIFT, P);
    const k = 1 + 0.25 * Math.min(Math.max(p.y, 0), SHADOW_TOP) / SHADOW_TOP, sx = SHADOW_W * k, sz = SHADOW_L * k;
    const T = fr.tangent;
    m.set(eX.x * sx, nL.x, -T.x * sz, P.x,
      eX.y * sx, nL.y, -T.y * sz, P.y,
      eX.z * sx, nL.z, -T.z * sz, P.z,
      0, 0, 0, 1);
    shadows.setMatrixAt(n, m);
    fade.array[n] = SHADOW_FADE * (1 - clamp01(p.y / SHADOW_TOP));
    return n + 1;
  }

  function drone(n, model) {
    const spin = clock * 9;
    local.makeTranslation(0, DRONE_Y, 0); m.multiplyMatrices(model.root.matrix, local); drones[0].setMatrixAt(n, m);
    local.makeRotationY(spin).setPosition(0, DRONE_Y + 0.14, 0); m.multiplyMatrices(model.root.matrix, local); drones[1].setMatrixAt(n, m);
    local.makeTranslation(0, DRONE_Y / 2, 0); m.multiplyMatrices(model.root.matrix, local); drones[2].setMatrixAt(n, m);
    return n + 1;
  }

  function hideAll() {
    for (const s of slots) if (s) { s.model.root.visible = false; s.shown = false; }
    shadows.count = 0;
    for (const im of drones) im.count = 0;
  }

  function update(r, view, dt) {
    clock = (clock + dt) % 3600;
    if (r !== race) { disposeModels(); race = r; }
    if (!race || !view || !view.racers || !race.racers || !race.racers.length) { hideAll(); return; }
    let ns = 0, nd = 0;
    const racers = race.racers;
    for (let id = 0; id < racers.length; id++) {
      const rs = racers[id], p = view.racers[id];
      let s = slots[id];
      if (!s) s = slots[id] = build(id, rs);
      const hidden = !p || (id === 0 && (firstPerson || view.hidePlayer));
      s.shown = !hidden;
      s.model.root.visible = !hidden;
      if (hidden) continue;
      pose(s.model, p, rs.respawnTimer, s.jet);
      animate(s, rs, p, dt);
      ns = s.jet ? jetShadow(ns, p, rs.respawnTimer > 0) : shadow(ns, p, rs.respawnTimer > 0);
      if (rs.respawnTimer > 0 && nd < 8) nd = drone(nd, s.model);
    }
    const g = race.ghost && race.ghost.state;
    if (g) {
      let s = slots[GHOST_ID];
      if (!s) s = slots[GHOST_ID] = build(GHOST_ID, g);
      s.shown = !!view.ghost;
      s.model.root.visible = s.shown;
      if (s.shown) { pose(s.model, view.ghost, 0, s.jet); animate(s, g, view.ghost, dt); }
    } else if (slots[GHOST_ID]) { slots[GHOST_ID].model.root.visible = false; slots[GHOST_ID].shown = false; }
    shadows.count = ns; shadows.instanceMatrix.needsUpdate = true; fade.needsUpdate = true;
    for (const im of drones) { im.count = nd; im.instanceMatrix.needsUpdate = true; }
  }

  return {
    group,
    /** Restyle for another theme: models are disposed and built again in the new palette and capture; drone colours. */
    setLook(nextDef, nextCarEnv = null) {
      palette = nextDef.palette;
      carEnv = nextCarEnv;
      disposeModels();
      glowColor(palette.rail, GLOW.shipLight, rotorMat.color);
      glowColor(palette.rail, GLOW.shipLight / 2, tetherMat.color);
    },
    /** Hides the player's model and its shadow. */
    setFirstPerson(on) { firstPerson = !!on; },
    update,
    /** The root matrix of a shown model, or null. Local -Z is the nose, +Z the tail, +X the right side. */
    getMatrix(id) { const s = slots[id]; return s && s.shown ? s.model.root.matrix : null; },
    /** The model of a shown racer (ShipModel), or null. */
    getModel(id) { const s = slots[id]; return s && s.shown ? s.model : null; },
    /** The glow colour of racer id's model (the rail colour before it is built). */
    glowOf(id) { const s = slots[id]; return s ? s.glow : palette.rail; },
    /** The trail anchors (two model-space points) and the glow colour of a shown model that has them, or null. One reused record. */
    getTrail(id) {
      const s = slots[id], a = s && s.shown && s.model.anchors ? s.model.anchors.trail : null;
      if (!a) return null;
      trail.anchors = a; trail.glow = s.trail;
      return trail;
    },
    /** The two wing tips (model space, following the sweep) of a shown jet model, or null. */
    getTips(id) { const s = slots[id]; return s && s.shown && s.model.tips ? s.model.tips : null; },
    /** Number of models built and shown (debug overlay, art check). */
    get counts() { let built = 0, shown = 0; for (const s of slots) if (s) { built++; if (s.shown) shown++; } return { built, shown, shadows: shadows.count, drones: drones[0].count }; },
    dispose() {
      group.removeFromParent();
      disposeModels();
      for (const im of [shadows, ...drones]) im.dispose();
      shadowGeo.dispose(); shadowMat.dispose(); rotorMat.dispose(); tetherMat.dispose();
      for (const g of droneGeos) g.dispose();
      kit.dispose();
      if (jetKit) jetKit.dispose();
    },
  };
}
