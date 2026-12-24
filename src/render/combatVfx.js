// src/render/combatVfx.js — projectiles, their lights, ribbons, shield domes, sparks, shock rings and speed lines
// (Stage 2, 6.13).
//
// createRibbonPool({ parent, count, points, width }) -> { mesh, acquire(hex, level), push(id, p, side), release(id), update(dt), dispose() }
// createCombatVfx({ track, prep, def, camera, lights, ships, quality })
//   -> { group, setLook(def), setQuality(profile), setReducedMotion(on), onEvent(e), update(race, view, dt), dispose() }
//
// Every pool is created at build time and every effect reuses a slot (a full pool overwrites its oldest slot). The four
// point lights are the scene's own: they are moved and dimmed, never added, removed or hidden, so the light count and the
// shader programs never change during a fight. Rendering reads active, kind, s and x of a projectile and nothing else.
// Directions, speeds and lives come from one seeded mulberry32 stream. Nothing in update allocates.
import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CapsuleGeometry, Color, ConeGeometry, DoubleSide, FrontSide,
  DynamicDrawUsage, Group, IcosahedronGeometry, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  OctahedronGeometry, PlaneGeometry, RingGeometry, ShaderMaterial, Vector3,
} from 'three';
import { FIXED_DT, RACE_EVENTS as EV, WEAPONS, createTrackFrame } from '../contracts.js';
import { mulberry32 } from '../engine/prng.js';
import { contactOffset } from './roadProfile.js';
import { jetToWorld } from '../engine/jetPhysics.js';
import { GLOW, RENDER_ORDER, glowColor, bloomGuard } from './glow.js';

export const VFX = Object.freeze({
  pool: 24, lightCount: 4, light: Object.freeze({ intensity: 40, distance: 20, decay: 2 }),
  ribbons: 8, ribbonPoints: 24, ribbonWidth: 0.35, ribbonStep: 0.6, ribbonFade: 0.4,
  sparks: 256, sparkGravity: 12, sparkSpeed: Object.freeze([4, 14]), sparkConeDeg: 70, sparkInherit: 0.6, sparkLife: Object.freeze([0.35, 0.6]),
  rings: 12, ringTime: 0.35, deflectTime: 0.2, domes: 8,
  streakNear: 2, streakFar: 60, streakRadius: Object.freeze([2.5, 9]), streakV0: 55, streakV1: 110,
  emitRange: 400, driftColors: Object.freeze([0x4da6ff, 0xffa028]),
  eyeFade: Object.freeze([1.5, 6]),                   // m: bolts and seekers this close to the eye shrink and dim (Opus addition)
  sparkFade: Object.freeze([0.5, 3]),                 // m: sparks do too
});
const SHOTS = new Set(WEAPONS);
const STREAKS_MAX = 800, EVENT_RING = 32, NEW_JUMP = 30, SEED = 0x5f3c2a17;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (e0, e1, v) => { const u = clamp01((v - e0) / (e1 - e0)); return u * u * (3 - 2 * u); };
const wrap01 = (v) => v - Math.floor(v);
const flag = (m) => { m.userData.glow = true; return m; };

// ---------------------------------------------------------------------------------------------------------------------
// Ribbons: one mesh for the whole pool (Stage 3 uses it for car trails)
// ---------------------------------------------------------------------------------------------------------------------
export function createRibbonPool({ parent, count = VFX.ribbons, points = VFX.ribbonPoints, width = VFX.ribbonWidth }) {
  const P = points, nv = count * P * 2;
  const position = new BufferAttribute(new Float32Array(nv * 3), 3), color = new BufferAttribute(new Float32Array(nv * 3), 3);
  position.setUsage(DynamicDrawUsage); color.setUsage(DynamicDrawUsage);
  const index = new Uint32Array(count * (P - 1) * 6);
  let q = 0;
  for (let r = 0; r < count; r++) for (let k = 0; k < P - 1; k++) {
    const a = (r * P + k) * 2;
    index[q++] = a; index[q++] = a + 1; index[q++] = a + 2; index[q++] = a + 1; index[q++] = a + 3; index[q++] = a + 2;
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', position); geo.setAttribute('color', color); geo.setIndex(new BufferAttribute(index, 1));
  const mat = flag(new MeshBasicMaterial({ vertexColors: true, transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide }));
  const ribbon = new Mesh(geo, mat);
  ribbon.frustumCulled = false; ribbon.renderOrder = RENDER_ORDER.effect;
  if (parent) parent.add(ribbon);
  // per ribbon: samples (head first), sides, sample count, state 0 free / 1 live / 2 fading, fade, age, base colour
  const pts = new Float32Array(count * P * 3), sides = new Float32Array(count * P * 3), n = new Int32Array(count);
  const state = new Uint8Array(count), fade = new Float32Array(count), born = new Float64Array(count), base = new Float32Array(count * 3);
  const c = new Color();
  let stamp = 0;
  return {
    mesh: ribbon,
    /** A ribbon of colour glowColor(hex, level); the oldest one is taken when all are in use. Returns its id. */
    acquire(hex, level) {
      let id = -1, oldest = Infinity, oi = 0;
      for (let r = 0; r < count; r++) { if (state[r] === 0) { id = r; break; } if (born[r] < oldest) { oldest = born[r]; oi = r; } }
      if (id < 0) id = oi;
      state[id] = 1; fade[id] = 1; n[id] = 0; born[id] = ++stamp;
      glowColor(hex, level, c); base[id * 3] = c.r; base[id * 3 + 1] = c.g; base[id * 3 + 2] = c.b;
      return id;
    },
    /** Moves the head to p, or appends a sample once the head is more than ribbonStep from the previous one. */
    push(id, p, side) {
      if (id < 0 || state[id] !== 1) return;
      const o = id * P * 3;
      if (n[id] >= 2) {
        const dx = pts[o + 3] - p.x, dy = pts[o + 4] - p.y, dz = pts[o + 5] - p.z;
        if (dx * dx + dy * dy + dz * dz <= VFX.ribbonStep * VFX.ribbonStep) {
          pts[o] = p.x; pts[o + 1] = p.y; pts[o + 2] = p.z; sides[o] = side.x; sides[o + 1] = side.y; sides[o + 2] = side.z;
          return;
        }
      }
      pts.copyWithin(o + 3, o, o + (P - 1) * 3); sides.copyWithin(o + 3, o, o + (P - 1) * 3);
      pts[o] = p.x; pts[o + 1] = p.y; pts[o + 2] = p.z; sides[o] = side.x; sides[o + 1] = side.y; sides[o + 2] = side.z;
      if (n[id] < P) n[id]++;
    },
    /** The ribbon fades out over ribbonFade seconds and its slot is freed. */
    release(id) { if (id >= 0 && state[id] === 1) state[id] = 2; },
    update(dt) {
      const pa = position.array, ca = color.array, w = width / 2;
      for (let r = 0; r < count; r++) {
        if (state[r] === 2) { fade[r] -= dt / VFX.ribbonFade; if (fade[r] <= 0) { fade[r] = 0; state[r] = 0; } }
        const o = r * P * 3, cnt = state[r] ? n[r] : 0;
        for (let k = 0; k < P; k++) {
          const v = (r * P + k) * 6, j = o + Math.min(k, Math.max(cnt - 1, 0)) * 3;
          const u = k / (P - 1), hw = w * (1 - u), lv = k < cnt ? (1 - u) * (1 - u) * fade[r] : 0;
          const px = cnt ? pts[j] : 0, py = cnt ? pts[j + 1] : 0, pz = cnt ? pts[j + 2] : 0;
          const sx = cnt ? sides[j] * hw : 0, sy = cnt ? sides[j + 1] * hw : 0, sz = cnt ? sides[j + 2] * hw : 0;
          pa[v] = px + sx; pa[v + 1] = py + sy; pa[v + 2] = pz + sz; pa[v + 3] = px - sx; pa[v + 4] = py - sy; pa[v + 5] = pz - sz;
          const br = base[r * 3] * lv, bg = base[r * 3 + 1] * lv, bb = base[r * 3 + 2] * lv;
          ca[v] = br; ca[v + 1] = bg; ca[v + 2] = bb; ca[v + 3] = br; ca[v + 4] = bg; ca[v + 5] = bb;
        }
      }
      position.needsUpdate = true; color.needsUpdate = true;
    },
    dispose() { ribbon.removeFromParent(); geo.dispose(); mat.dispose(); },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------------------------------------------------
/** The aegis dome: fresnel rim and hexes (the glass shader's hexEdge), a flash on a block, faded out at the eye. */
function domeMaterial(def) {
  const m = new ShaderMaterial({
    transparent: true, depthWrite: false, side: FrontSide,
    uniforms: { uColor: { value: glowColor(def.palette.rechargePad, 1.0) } },
    vertexShader: /* glsl */`
      attribute vec2 aDome; varying vec2 vDome; varying vec3 vObj; varying vec3 vView;
      void main() { vDome = aDome; vObj = position; vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; varying vec2 vDome; varying vec3 vObj; varying vec3 vView;
      float hexEdge(vec2 p) { p.x *= 1.1547; p.y += mod(floor(p.x), 2.0) * 0.5; p = abs(fract(p) - 0.5); return smoothstep(0.42, 0.5, max(p.x * 1.5 + p.y, p.y * 2.0)); }
      void main() {
        vec3 n = normalize(cross(dFdx(vView), dFdy(vView)));
        float fres = pow(max(1.0 - abs(dot(n, normalize(vView))), 0.0), 2.0);
        float hexes = hexEdge(vec2(atan(vObj.z, vObj.x) * 6.0, vObj.y * 5.0));
        float fade = vDome.x, flash = vDome.y;
        float level = mix(${GLOW.aegisBody.toFixed(3)}, ${GLOW.aegisRim.toFixed(3)}, fres) + ${GLOW.aegisRim.toFixed(3)} * flash;
        float alpha = (0.10 + 0.55 * fres + 0.25 * hexes + 0.6 * flash) * fade * smoothstep(1.0, 4.0, -vView.z);
        gl_FragColor = vec4(uColor * level * (0.6 + 0.4 * hexes), alpha);
      }`,
  });
  return flag(m);
}

/** Speed lines in camera space: streaks that run past the eye, longer and brighter with speed. */
function streakMaterial(def) {
  const m = new ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: true, blending: AdditiveBlending,
    uniforms: { uTravel: { value: 0 }, uLevel: { value: 0 }, uColor: { value: glowColor(def.palette.rail, GLOW.speedLine) } },
    vertexShader: /* glsl */`
      attribute vec4 aSeed; uniform float uTravel; uniform float uLevel; varying float vFade;
      void main() {
        float ph = fract(aSeed.z + uTravel), z = mix(-${VFX.streakFar.toFixed(1)}, -${VFX.streakNear.toFixed(1)}, ph);
        vec3 radial = vec3(cos(aSeed.x), sin(aSeed.x), 0.0), tang = vec3(-radial.y, radial.x, 0.0);
        vec3 p = radial * aSeed.y + tang * position.x * 0.03 + vec3(0.0, 0.0, z + position.y * aSeed.w * uLevel);
        vFade = smoothstep(0.0, 0.15, ph) * (1.0 - smoothstep(0.75, 1.0, ph));
        gl_Position = projectionMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uLevel; varying float vFade;
      void main() { gl_FragColor = vec4(uColor * uLevel * vFade, 1.0); }`,
  });
  return flag(m);
}

// ---------------------------------------------------------------------------------------------------------------------
// The effects kit
// ---------------------------------------------------------------------------------------------------------------------
const KIND = Object.freeze({ PLASMA_BOLT: 0, SEEKER_MISSILE: 1, SHOCK_MINE: 2 });
const HEIGHT = [0.7, 0.9, 0.25];

/**
 * @param {{track: Object, prep: Object, def: Object, camera: Object, lights: Object[], ships: Object, quality: Object}} opts
 *   the TrackDef, roadProfile's prepFrames result, the active ThemeDef, the camera (the speed lines hang on it), the
 *   scene's four PointLights, the ship rig (getMatrix, glowOf) and the QualityProfile.
 */
export function createCombatVfx({ track, prep, def, camera, lights, ships, quality }) {
  const group = new Group();
  group.name = 'vfx';
  const L = track.length, rng = mulberry32(SEED);
  let palette = def.palette, reduced = false, race = null;
  const geos = [], mats = [], meshes = [];
  const white = new Color(0xffffff);
  const mk = (geo, mat, cap, order = RENDER_ORDER.effect, colored = false) => {
    const im = new InstancedMesh(geo, mat, cap);
    im.frustumCulled = false; im.renderOrder = order; im.count = 0;
    if (colored) im.setColorAt(0, white);                 // instanceColor exists before the first compile
    group.add(im); geos.push(geo); meshes.push(im);
    return im;
  };
  const glowMat = (hex, level, opts = {}) => { const m = flag(new MeshBasicMaterial({ color: glowColor(hex, level), depthWrite: false, ...opts })); mats.push(m); return m; };

  // ---- projectiles
  const boltMat = glowMat(palette.weaponPad, GLOW.bolt), seekerMat = glowMat(palette.weaponPad, GLOW.seeker);
  const mineMat = bloomGuard(new MeshStandardMaterial({ color: def.trim.dark, metalness: 0.8, roughness: 0.4 })); mats.push(mineMat);
  const coreMat = glowMat(0xffffff, 1);
  const bolts = mk(new CapsuleGeometry(0.09, 2.2, 4, 8).rotateX(Math.PI / 2), boltMat, VFX.pool);
  const seekers = mk(new ConeGeometry(0.16, 0.9, 8).rotateX(-Math.PI / 2), seekerMat, VFX.pool);
  const mines = mk(new OctahedronGeometry(0.45).scale(1, 0.55, 1), mineMat, VFX.pool, 0);
  const cores = mk(new OctahedronGeometry(0.16), coreMat, VFX.pool, RENDER_ORDER.effect, true);
  const byKind = [bolts, seekers, mines];
  const slot = {
    active: new Uint8Array(VFX.pool), kind: new Int8Array(VFX.pool).fill(-1), seenS: new Float64Array(VFX.pool), seenTime: new Float64Array(VFX.pool),
    speed: new Float64Array(VFX.pool), age: new Float64Array(VFX.pool), ribbon: new Int8Array(VFX.pool).fill(-1),
    pos: new Float32Array(VFX.pool * 3), up: new Float32Array(VFX.pool * 3),
  };
  const ribbons = createRibbonPool({ parent: group });
  const lightD = new Float64Array(VFX.lightCount), lightP = new Float32Array(VFX.lightCount * 3), lightF = new Float32Array(VFX.lightCount);

  // ---- sparks
  const NS = VFX.sparks;
  const sparkMat = glowMat(0xffffff, 1, { transparent: true, blending: AdditiveBlending });      // a dying spark fades, it does not turn black
  const sparks = mk(new BoxGeometry(0.035, 0.035, 0.45), sparkMat, NS, RENDER_ORDER.effect, true);
  const sp = new Float32Array(NS * 3), sv = new Float32Array(NS * 3), sg = new Float32Array(NS * 3), sl = new Float32Array(NS), sm = new Float32Array(NS), sh = new Float32Array(NS * 3);
  const sz = new Float32Array(NS).fill(1);
  let sparkCursor = 0;
  const cosHalf = Math.cos((VFX.sparkConeDeg / 2) * Math.PI / 180);

  // ---- shock rings
  const NR = VFX.rings;
  const ringMat = glowMat(0xffffff, 1, { transparent: true, blending: AdditiveBlending, side: DoubleSide });
  const rings = mk(new RingGeometry(0.85, 1.0, 32).rotateX(-Math.PI / 2), ringMat, NR, RENDER_ORDER.effect, true);
  const rp = new Float32Array(NR * 3), rb = new Float32Array(NR * 9), rEnd = new Float32Array(NR), rAge = new Float32Array(NR).fill(1e9), rh = new Float32Array(NR * 3);
  const rDur = new Float32Array(NR).fill(VFX.ringTime);              // Stage 4: a deflection's ring is shorter
  let ringCursor = 0;

  // ---- aegis domes
  const domeMat = domeMaterial(def); mats.push(domeMat);
  const domeGeo = new IcosahedronGeometry(1, 3), domeAttr = new InstancedBufferAttribute(new Float32Array(VFX.domes * 2), 2);
  domeGeo.setAttribute('aDome', domeAttr);
  const domes = mk(domeGeo, domeMat, VFX.domes);
  const domeFade = new Float32Array(VFX.domes), domeFlash = new Float32Array(VFX.domes);
  const domeLocal = new Matrix4().makeScale(2.0, 1.5, 2.9).setPosition(0, 0.3, 0);

  // ---- speed lines (children of the camera)
  const streakGeo = new PlaneGeometry(1, 1), streakMat = streakMaterial(def);
  const seeds = new Float32Array(STREAKS_MAX * 4), srng = mulberry32(SEED + 1);
  for (let i = 0; i < STREAKS_MAX; i++) {
    seeds[i * 4] = srng() * Math.PI * 2; seeds[i * 4 + 1] = VFX.streakRadius[0] + (VFX.streakRadius[1] - VFX.streakRadius[0]) * srng();
    seeds[i * 4 + 2] = srng(); seeds[i * 4 + 3] = 1.5 + 2.5 * srng();
  }
  streakGeo.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 4));
  const streaks = new InstancedMesh(streakGeo, streakMat, STREAKS_MAX);
  streaks.frustumCulled = false; streaks.renderOrder = RENDER_ORDER.speedLine; streaks.visible = false;
  streaks.count = Math.min(STREAKS_MAX, quality.speedStreaks);
  camera.add(streaks);

  // ---- events: a ring of preallocated records, applied in update
  const events = [];
  for (let i = 0; i < EVENT_RING; i++) events.push({ type: '', racerId: -1, value: 0, detail: '' });
  let evHead = 0, evCount = 0;
  const scrapeAcc = new Float32Array(8), driftAcc = new Float32Array(8);

  // scratch
  const fr = createTrackFrame(), P = new Vector3(), D = new Vector3(), G = new Vector3(), V = new Vector3(), U = new Vector3(), W = new Vector3();
  const m = new Matrix4(), col = new Color();

  // ---------------------------------------------------------------------------------------------------------------
  function emit(px, py, pz, dx, dy, dz, gx, gy, gz, count, hex, vx, vy, vz, size = 1) {
    if (reduced) count = Math.max(1, Math.round(count / 2));
    glowColor(hex, 1, col);
    // a basis around the cone axis d
    const ax = Math.abs(dx) < 0.9 ? 1 : 0, ay = ax ? 0 : 1;
    U.set(ay * dz, -ax * dz, ax * dy - ay * dx).normalize();          // a x d
    W.set(dy * U.z - dz * U.y, dz * U.x - dx * U.z, dx * U.y - dy * U.x);   // d x u
    for (let c = 0; c < count; c++) {
      const i = sparkCursor; sparkCursor = (sparkCursor + 1) % NS;
      const cosT = 1 - rng() * (1 - cosHalf), sinT = Math.sqrt(1 - cosT * cosT), phi = rng() * Math.PI * 2, cp = Math.cos(phi), s2 = Math.sin(phi);
      const speed = VFX.sparkSpeed[0] + (VFX.sparkSpeed[1] - VFX.sparkSpeed[0]) * rng();
      const ex = dx * cosT + (U.x * cp + W.x * s2) * sinT, ey = dy * cosT + (U.y * cp + W.y * s2) * sinT, ez = dz * cosT + (U.z * cp + W.z * s2) * sinT;
      sp[i * 3] = px; sp[i * 3 + 1] = py; sp[i * 3 + 2] = pz;
      sv[i * 3] = ex * speed + VFX.sparkInherit * vx; sv[i * 3 + 1] = ey * speed + VFX.sparkInherit * vy; sv[i * 3 + 2] = ez * speed + VFX.sparkInherit * vz;
      sg[i * 3] = gx; sg[i * 3 + 1] = gy; sg[i * 3 + 2] = gz;
      sm[i] = sl[i] = VFX.sparkLife[0] + (VFX.sparkLife[1] - VFX.sparkLife[0]) * rng();
      sh[i * 3] = col.r; sh[i * 3 + 1] = col.g; sh[i * 3 + 2] = col.b; sz[i] = size;
    }
  }

  /** A shock ring at (t, x) on the deck, or at plain-frame height y in a jet race (y not NaN); level and duration optional. */
  function ring(t, x, end, hex, y = NaN, level = 1, dur = VFX.ringTime) {
    const i = ringCursor; ringCursor = (ringCursor + 1) % NR;
    if (y === y) jetToWorld(track, t, x, y, P, fr);
    else { track.getFrameAt(t, fr); track.trackToWorld(t, x, contactOffset(track, prep, t, x, 0.9) + 0.05, P); }
    rp[i * 3] = P.x; rp[i * 3 + 1] = P.y; rp[i * 3 + 2] = P.z;
    const B = fr.binormal, N = fr.normal, T = fr.tangent;
    rb[i * 9] = B.x; rb[i * 9 + 1] = B.y; rb[i * 9 + 2] = B.z; rb[i * 9 + 3] = N.x; rb[i * 9 + 4] = N.y; rb[i * 9 + 5] = N.z;
    rb[i * 9 + 6] = -T.x; rb[i * 9 + 7] = -T.y; rb[i * 9 + 8] = -T.z;
    rEnd[i] = end; rAge[i] = 0; rDur[i] = dur;
    glowColor(hex, level, col); rh[i * 3] = col.r; rh[i * 3 + 1] = col.g; rh[i * 3 + 2] = col.b;
  }

  // ---- emitters at a car: a point in the model's local frame, a direction along one of its axes
  /** Sparks at local (lx, ly, lz) of racer id's model; axis 0 right, 1 up, 2 back, with sign; gravity is minus the car's up. */
  function sparksAt(id, r, lx, ly, lz, axis, sign, count, hex) {
    const M = ships.getMatrix(id);
    if (!M) return;
    const e = M.elements;
    P.set(lx, ly, lz).applyMatrix4(M);
    const a = axis * 4;
    D.set(e[a] * sign, e[a + 1] * sign, e[a + 2] * sign);
    G.set(-e[4], -e[5], -e[6]);
    V.set(-e[8] * r.speed, -e[9] * r.speed, -e[10] * r.speed);      // the car moves along -Z of its model
    emit(P.x, P.y, P.z, D.x, D.y, D.z, G.x, G.y, G.z, count, hex, V.x, V.y, V.z);
  }
  const clampRound = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(v)));

  function inRange(r, player) {
    const d = Math.abs(r.t - player.t), cyc = Math.min(d, 1 - d) * L;
    return cyc <= VFX.emitRange;
  }

  function applyEvent(e, racers, player) {
    const id = e.racerId;
    if (id < 0 || id >= racers.length) return;
    const r = racers[id];
    if (!inRange(r, player)) return;
    const y = race && race.jetRace ? r.y : NaN;               // Stage 4: rings at the jet's height, not on the deck
    switch (e.type) {
      case EV.WEAPON_FIRE:
        if (e.detail === 'PLASMA_BOLT' || e.detail === 'SEEKER_MISSILE') sparksAt(id, r, 0, 0.3, -2.1, 1, 1, 6, palette.weaponPad);
        break;
      case EV.HIT:
        // a weapon, or a jet that hit an obstacle; what a car's body hits is shown by contactFx.js, without a ring
        sparksAt(id, r, 0, 0.4, 0, 1, 1, 24, palette.hazardGlow);
        if (e.detail === 'SHOCK_MINE') ring(r.t, r.x, 14, palette.weaponPad, y); else if (SHOTS.has(e.detail)) ring(r.t, r.x, 9, palette.hazardGlow, y);
        break;
      case EV.SHIELD_BLOCK:
        if (id < VFX.domes) domeFlash[id] = 1;
        sparksAt(id, r, 0, 0.5, 0, 1, 1, 10, palette.rechargePad);
        break;
      case EV.WRECK:
        if (e.detail === 'crash') break;                      // the drone fetches a car whose crash was shown when it happened
        sparksAt(id, r, 0, 0.4, 0, 1, 1, 40, palette.hazardGlow);
        if (e.detail !== 'gap' && e.detail !== 'abyss') ring(r.t, r.x, 9, palette.hazardGlow, y);
        break;
      case EV.WALL_SCRAPE: {
        const side = r.x >= 0 ? 1 : -1;
        sparksAt(id, r, side * 0.95, 0.2, 0, 0, -side, clampRound(1.5 * e.value, 4, 16), palette.rail);
        break;
      }
      case EV.JUMP_LAND:
        if (e.detail !== 'hop') {
          const hex = e.detail === 'perfect' ? palette.boostPad : palette.rail;
          ring(r.t, r.x, 6, hex);
          sparksAt(id, r, 0, -0.35, 0, 1, 1, clampRound(e.value / 2, 4, 14), hex);
        }
        break;
      case EV.BOOST: sparksAt(id, r, 0, 0.26, 2.1, 2, 1, 8, ships.glowOf(id)); break;
      case EV.DRIFT_RELEASE:
        if (e.value >= 1) sparksAt(id, r, 0, 0.26, 2.1, 2, 1, 10, VFX.driftColors[Math.min(e.value, 2) - 1]);
        break;
      case EV.LIMP_ENTER: sparksAt(id, r, 0, 0.4, 0, 1, 1, 16, palette.hazardGlow); break;
      case EV.RESPAWN: ring(r.t, r.x, 6, palette.rail, y); break;
      case EV.DEFLECT: ring(r.t, r.x, 3, palette.weaponPad, y, GLOW.seeker / 2, VFX.deflectTime); break;   // a roll turned a shot away
      default: break;
    }
  }

  /** Continuous emitters from the public state: rail scrapes and drift sparks. */
  function stateSparks(racers, player, dt) {
    for (let id = 0; id < racers.length && id < 8; id++) {
      const r = racers[id];
      if (r.respawnTimer > 0 || !inRange(r, player)) { scrapeAcc[id] = 0; driftAcc[id] = 0; continue; }
      if (r.isScraping) {
        const hit = race.contact[id], side = hit.kind === 'rail' && !race.jetRace ? -hit.nx : r.x >= 0 ? 1 : -1;      // in a branch of a split either rail can be on either side
        scrapeAcc[id] += dt;
        for (let k = 0; scrapeAcc[id] >= 1 / 30 && k < 4; k++) { scrapeAcc[id] -= 1 / 30; sparksAt(id, r, side * 0.95, 0.2, 0, 0, -side, 2, palette.rail); }
      } else scrapeAcc[id] = 0;
      if (r.driftTier >= 1 && !r.isAirborne) {
        const out = r.driftDir ? -r.driftDir : (r.steer >= 0 ? -1 : 1), tier = Math.min(r.driftTier, 2);
        driftAcc[id] += dt;
        for (let k = 0; driftAcc[id] >= 1 / 40 && k < 4; k++) { driftAcc[id] -= 1 / 40; sparksAt(id, r, out * 0.83, -0.3, 1.3, 1, 1, tier, VFX.driftColors[tier - 1]); }
      } else driftAcc[id] = 0;
    }
  }

  // ---- projectiles
  function endProjectile(i) {
    const k = slot.kind[i];
    if (k === 0 || k === 1) {
      emit(slot.pos[i * 3], slot.pos[i * 3 + 1], slot.pos[i * 3 + 2], slot.up[i * 3], slot.up[i * 3 + 1], slot.up[i * 3 + 2],
        -slot.up[i * 3], -slot.up[i * 3 + 1], -slot.up[i * 3 + 2], 8, palette.weaponPad, 0, 0, 0);
    }
    if (slot.ribbon[i] >= 0) { ribbons.release(slot.ribbon[i]); slot.ribbon[i] = -1; }
    slot.active[i] = 0; slot.kind[i] = -1;
  }

  function projectiles(r, alpha, player) {
    const pool = r.projectiles, n = pool ? Math.min(pool.length, VFX.pool) : 0, now = r.time, ps = player.t * L;
    let nb = 0, nsk = 0, nm = 0;
    lightD.fill(Infinity);
    for (let i = 0; i < VFX.pool; i++) {
      const p = i < n ? pool[i] : null, k = p && p.active ? KIND[p.kind] ?? -1 : -1;
      if (k < 0) { if (slot.active[i]) endProjectile(i); continue; }
      if (!slot.active[i] || k !== slot.kind[i] || Math.abs(p.s - slot.seenS[i]) > NEW_JUMP) {
        if (slot.active[i]) endProjectile(i);
        slot.active[i] = 1; slot.kind[i] = k; slot.age[i] = 0; slot.speed[i] = 0; slot.seenS[i] = p.s; slot.seenTime[i] = now;
        if (k === 1) slot.ribbon[i] = ribbons.acquire(palette.weaponPad, 0.6 * GLOW.seeker);
      } else if (now > slot.seenTime[i]) {
        const dtR = now - slot.seenTime[i];
        slot.speed[i] = (p.s - slot.seenS[i]) / dtR; slot.age[i] += dtR; slot.seenS[i] = p.s; slot.seenTime[i] = now;
      }
      const sDraw = p.s - (1 - alpha) * slot.speed[i] * FIXED_DT, t = wrap01(sDraw / L);
      if (r.jetRace) jetToWorld(track, t, p.x, p.y, P, fr);     // Stage 4: a shot or a mine at its own height
      else { track.getFrameAt(t, fr); track.trackToWorld(t, p.x, HEIGHT[k], P); }
      const B = fr.binormal, N = fr.normal, T = fr.tangent;
      // a shot right at the eye (one's own, just fired in first person) shrinks and dims instead of filling the screen
      const ce = camera.matrixWorld.elements, eye = Math.hypot(P.x - ce[12], P.y - ce[13], P.z - ce[14]);
      const near = k === 2 ? 1 : smooth(VFX.eyeFade[0], VFX.eyeFade[1], eye);
      slot.pos[i * 3] = P.x; slot.pos[i * 3 + 1] = P.y; slot.pos[i * 3 + 2] = P.z;
      slot.up[i * 3] = N.x; slot.up[i * 3 + 1] = N.y; slot.up[i * 3 + 2] = N.z;
      m.set(B.x * near, N.x * near, -T.x * near, P.x, B.y * near, N.y * near, -T.y * near, P.y, B.z * near, N.z * near, -T.z * near, P.z, 0, 0, 0, 1);
      const j = k === 0 ? nb++ : k === 1 ? nsk++ : nm++;
      byKind[k].setMatrixAt(j, m);
      if (k === 2) {
        const a = slot.age[i], arming = a < 0.4, hz = arming ? 8 : 2, on = a * hz - Math.floor(a * hz) < 0.5;
        glowColor(palette.weaponPad, arming ? (on ? 0.5 : 0.1) : (on ? GLOW.mine : 0.4), col);
        m.set(B.x, N.x, -T.x, P.x + N.x * 0.35, B.y, N.y, -T.y, P.y + N.y * 0.35, B.z, N.z, -T.z, P.z + N.z * 0.35, 0, 0, 0, 1);
        cores.setMatrixAt(j, m); cores.setColorAt(j, col);
      } else {
        if (k === 1 && slot.ribbon[i] >= 0) ribbons.push(slot.ribbon[i], P, B);
        // the four bolts and seekers nearest the player along the lap get a light
        const d0 = Math.abs(sDraw - ps) % L, d = Math.min(d0, L - d0);
        for (let q = 0; q < VFX.lightCount; q++) {
          if (d < lightD[q]) {
            for (let z = VFX.lightCount - 1; z > q; z--) { lightD[z] = lightD[z - 1]; lightF[z] = lightF[z - 1]; lightP[z * 3] = lightP[z * 3 - 3]; lightP[z * 3 + 1] = lightP[z * 3 - 2]; lightP[z * 3 + 2] = lightP[z * 3 - 1]; }
            lightD[q] = d; lightF[q] = near; lightP[q * 3] = P.x; lightP[q * 3 + 1] = P.y; lightP[q * 3 + 2] = P.z;
            break;
          }
        }
      }
    }
    bolts.count = nb; seekers.count = nsk; mines.count = nm; cores.count = nm;
    bolts.instanceMatrix.needsUpdate = true; seekers.instanceMatrix.needsUpdate = true; mines.instanceMatrix.needsUpdate = true;
    cores.instanceMatrix.needsUpdate = true; cores.instanceColor.needsUpdate = true;
    for (let q = 0; q < lights.length; q++) {
      const li = lights[q];
      if (q < VFX.lightCount && lightD[q] < Infinity) {
        li.position.set(lightP[q * 3], lightP[q * 3 + 1], lightP[q * 3 + 2]);
        li.color.setHex(palette.weaponPad); li.intensity = VFX.light.intensity * lightF[q]; li.distance = VFX.light.distance; li.decay = VFX.light.decay;
      } else li.intensity = 0;
    }
  }

  function updateDomes(racers, dt) {
    let n = 0;
    const kIn = 1 - Math.exp(-dt / 0.05);
    for (let id = 0; id < VFX.domes; id++) {
      const r = id < racers.length ? racers[id] : null;
      domeFade[id] += ((r ? Math.min(1, r.aegisTimer / 0.3) : 0) - domeFade[id]) * kIn;
      domeFlash[id] = Math.max(0, domeFlash[id] - dt / 0.25);
      const M = r ? ships.getMatrix(id) : null;
      if (!M || domeFade[id] < 0.005) continue;
      m.multiplyMatrices(M, domeLocal);
      domes.setMatrixAt(n, m);
      domeAttr.array[n * 2] = domeFade[id]; domeAttr.array[n * 2 + 1] = domeFlash[id];
      n++;
    }
    domes.count = n; domes.instanceMatrix.needsUpdate = true; domeAttr.needsUpdate = true;
  }

  function simulate(dt) {
    // sparks: gravity toward the road where each was born, long axis along the velocity
    let n = 0;
    const ia = sparks.instanceColor.array;
    for (let i = 0; i < NS; i++) {
      if (sl[i] <= 0) continue;
      sl[i] -= dt;
      if (sl[i] <= 0) continue;
      const o = i * 3, g = VFX.sparkGravity * dt;
      sv[o] += sg[o] * g; sv[o + 1] += sg[o + 1] * g; sv[o + 2] += sg[o + 2] * g;
      sp[o] += sv[o] * dt; sp[o + 1] += sv[o + 1] * dt; sp[o + 2] += sv[o + 2] * dt;
      const vl = Math.hypot(sv[o], sv[o + 1], sv[o + 2]) || 1, zx = sv[o] / vl, zy = sv[o + 1] / vl, zz = sv[o + 2] / vl;
      const ax = Math.abs(zy) < 0.9 ? 0 : 1, ay = ax ? 0 : 1;           // a reference axis not parallel to z
      let xx = ay * zz, xy = -ax * zz, xz = ax * zy - ay * zx;          // (a x z)
      const xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
      const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
      // smaller as it dies, and gone before it is a slab across the eye
      const f = sl[i] / sm[i], ce = camera.matrixWorld.elements;
      const q = sz[i] * (0.4 + 0.6 * f) * smooth(VFX.sparkFade[0], VFX.sparkFade[1], Math.hypot(sp[o] - ce[12], sp[o + 1] - ce[13], sp[o + 2] - ce[14]));
      m.set(xx * q, yx * q, zx * q, sp[o], xy * q, yy * q, zy * q, sp[o + 1], xz * q, yz * q, zz * q, sp[o + 2], 0, 0, 0, 1);
      sparks.setMatrixAt(n, m);
      const lv = GLOW.spark * f * f;
      ia[n * 3] = sh[o] * lv; ia[n * 3 + 1] = sh[o + 1] * lv; ia[n * 3 + 2] = sh[o + 2] * lv;
      n++;
    }
    sparks.count = n; sparks.instanceMatrix.needsUpdate = true; sparks.instanceColor.needsUpdate = true;
    // shock rings
    let nr = 0;
    const ra = rings.instanceColor.array;
    for (let i = 0; i < NR; i++) {
      if (rAge[i] >= rDur[i]) continue;
      rAge[i] += dt;
      const u = Math.min(1, rAge[i] / rDur[i]), rad = 1 + (rEnd[i] - 1) * u, b = i * 9, o = i * 3;
      m.set(rb[b] * rad, rb[b + 3], rb[b + 6] * rad, rp[o], rb[b + 1] * rad, rb[b + 4], rb[b + 7] * rad, rp[o + 1], rb[b + 2] * rad, rb[b + 5], rb[b + 8] * rad, rp[o + 2], 0, 0, 0, 1);
      rings.setMatrixAt(nr, m);
      const lv = GLOW.shockRing * (1 - u);
      ra[nr * 3] = rh[o] * lv; ra[nr * 3 + 1] = rh[o + 1] * lv; ra[nr * 3 + 2] = rh[o + 2] * lv;
      nr++;
    }
    rings.count = nr; rings.instanceMatrix.needsUpdate = true; rings.instanceColor.needsUpdate = true;
    ribbons.update(dt);
  }

  function reset() {
    for (let i = 0; i < VFX.pool; i++) if (slot.active[i]) { if (slot.ribbon[i] >= 0) ribbons.release(slot.ribbon[i]); slot.ribbon[i] = -1; slot.active[i] = 0; slot.kind[i] = -1; }
    sl.fill(0); rAge.fill(1e9); domeFade.fill(0); domeFlash.fill(0); scrapeAcc.fill(0); driftAcc.fill(0); evCount = 0;
    for (const im of meshes) im.count = 0;
    for (const li of lights) li.intensity = 0;
  }

  function update(r, view, dt) {
    if (r !== race) { reset(); race = r; }
    const racers = race && race.racers;
    if (!racers || !racers.length) { reset(); streaks.visible = false; ribbons.update(dt); return; }
    const player = racers[0];
    for (; evCount > 0; evCount--) { applyEvent(events[(evHead - evCount + EVENT_RING) % EVENT_RING], racers, player); }
    projectiles(race, view && view.alpha !== undefined ? view.alpha : 1, player);
    stateSparks(racers, player, dt);
    updateDomes(racers, dt);
    simulate(dt);
    // speed lines
    const u = streakMat.uniforms, boost = player.boostTimer > 0 || player.isOverdrive ? 1 : 0;
    u.uTravel.value = wrap01(u.uTravel.value + player.speed * dt / 58);
    u.uLevel.value = smooth(VFX.streakV0, VFX.streakV1, player.speed) * (0.6 + 0.4 * boost);
    streaks.visible = !reduced && u.uLevel.value >= 0.01;
  }

  return {
    group,
    /** Restyle for another theme: projectile, mine, dome and speed-line colours (sparks and rings take theirs when born). */
    setLook(nextDef) {
      palette = nextDef.palette;
      glowColor(palette.weaponPad, GLOW.bolt, boltMat.color); glowColor(palette.weaponPad, GLOW.seeker, seekerMat.color);
      mineMat.color.set(nextDef.trim.dark);
      glowColor(palette.rechargePad, 1.0, domeMat.uniforms.uColor.value);
      glowColor(palette.rail, GLOW.speedLine, streakMat.uniforms.uColor.value);
    },
    setQuality(profile) { streaks.count = Math.min(STREAKS_MAX, profile.speedStreaks); },
    /** Reduced motion: no speed lines, half the sparks. */
    setReducedMotion(on) { reduced = !!on; if (reduced) streaks.visible = false; },
    /** Copies the event into a ring of 32 records; update applies it when the race and the car matrices are current. */
    onEvent(e) {
      if (!e || e.racerId === undefined || e.racerId < 0) return;
      const rec = events[evHead];
      rec.type = e.type; rec.racerId = e.racerId; rec.value = e.value || 0; rec.detail = e.detail || '';
      evHead = (evHead + 1) % EVENT_RING; if (evCount < EVENT_RING) evCount++;
    },
    update,
    /** Sparks for contactFx.js: `count` at p in a cone about d, falling against `up`, with the velocity v; size 1 as here. */
    spray(p, d, up, v, count, hex, size) { emit(p.x, p.y, p.z, d.x, d.y, d.z, -up.x, -up.y, -up.z, count, hex, v.x, v.y, v.z, size); },
    get stats() { return { bolts: bolts.count, seekers: seekers.count, mines: mines.count, sparks: sparks.count, rings: rings.count, domes: domes.count, streaks: streaks.visible ? streaks.count : 0 }; },
    dispose() {
      reset();
      group.removeFromParent(); streaks.removeFromParent();
      for (const im of meshes) im.dispose();
      streaks.dispose();
      for (const g of geos) g.dispose();
      for (const mt of mats) mt.dispose();
      streakGeo.dispose(); streakMat.dispose();
      ribbons.dispose();
    },
  };
}
