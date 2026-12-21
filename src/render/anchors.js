// src/render/anchors.js — landmarks: a beacon at every anchor, gantries, hoops and bridge masts on the road (Stage 2, 6.7).
//
// planLandmarks(track) -> { parts, beacons, hoops, gantries, masts, dropped, minFit }   pure; port of planLandmarks in
//   reference/worldPlan.mjs. A part is { geo, mat, p, X, Y, Z, s, phase, anchor } with unit, right-handed axes.
// beaconReach(rows) -> metres                                                          pure
// createLandmarks({ track, def, skip? }) -> { group, stats, setLook(def), update(clock), dispose() }
//
// The beacons stand upright in the world whatever the road does, each around a level ring: in a corkscrew or an inverted
// tunnel they are what is still level on screen. One InstancedMesh per (geometry, material) pair that has parts,
// matrices written once; the glow pulses with the render clock and shows through the fog.
import {
  BoxGeometry, ConeGeometry, CylinderGeometry, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial,
  ShaderMaterial, TorusGeometry,
} from 'three';
import { FRAME_COUNT } from '../contracts.js';
import { GLOW, glowColor, bloomGuard } from './glow.js';

const N = FRAME_COUNT;
export const LGEO = Object.freeze({ BOX: 0, TUBE: 1, RING: 2, CONE: 3, HOOP: 4 });
export const LMAT = Object.freeze({ BODY: 0, GLOW: 1 });
export const LM = Object.freeze({
  minFit: 10,            // metres: a beacon is not built when less than this is clear around the anchor
  sphereMargin: 6,       // metres kept between the beacon's sphere and any road edge (the generator guarantees 8 on even frames)
  hoopStride: 5, hoopOut: 3.2, hoopLift: 1.2,   // a hoop every 5th frame; its radius is W/2 + hoopOut, centred hoopLift above the road
  farArc: 120, partClear: 8,                    // a road-bound part is dropped if road more than farArc metres away along the lap comes within partClear of it
  legOut: 0.45, legSize: 0.5, legFoot: 0.35, archHeight: 9.0, startHeight: 8.0, mastHeight: 14, mastOffset: 2,
});
const { BOX, TUBE, RING, CONE } = LGEO, { BODY, GLOW: LIT } = LMAT;
// rows: [geo, mat, x, y, z, sx, sy, sz, phase, tiltDegAboutZ]. Local axes: X points at the road (level), Y is world up, Z = X x Y.
const MAST = [TUBE, BODY, 0, -1.5, 0, 3.2, 53, 3.2, 0], RING0 = [RING, LIT, 0, 0, 0, 44, 44, 44, 0.5];
const SPOKES = [[BOX, BODY, 0, 0, 0, 44, 0.5, 0.5, 0], [BOX, BODY, 0, 0, 0, 0.5, 0.5, 44, 0]];
const TIP = [CONE, LIT, 0, 27, 0, 3, 5, 3, 1];
const ring = (y, d, phase) => [RING, LIT, 0, y, 0, d, d, d, phase];
export const BEACONS = Object.freeze({
  start: [MAST, RING0, ...SPOKES, TIP, ring(-16, 26, 0.2), ring(16, 26, 0.8)],
  corkscrew: [MAST, RING0, ...SPOKES, TIP, ring(-12, 28, 0.25), ring(12, 28, 0.75)],
  inversion: [MAST, RING0, ...SPOKES, TIP, ring(-22, 14, 0.1), ring(-12, 28, 0.3), ring(12, 28, 0.7), ring(22, 14, 0.9)],
  jump: [MAST, RING0, ...SPOKES, TIP, ring(24, 20, 0.9)],
  drop: [MAST, ...SPOKES, TIP, ring(20, 40, 0.0), ring(8, 32, 0.25), ring(-4, 24, 0.5), ring(-16, 16, 0.75)],        // a funnel that points down; the pulse runs down
  spire: [MAST, ...SPOKES, [CONE, LIT, 0, 25.5, 0, 4, 8, 4, 1], ring(-20, 40, 0.0), ring(-8, 32, 0.25), ring(4, 24, 0.5), ring(16, 16, 0.75)],   // points up; the pulse runs up
  canyon: [[BOX, BODY, 0, -1.5, 0, 4, 53, 12, 0], RING0, ...SPOKES, [BOX, LIT, 2.15, -1.5, 5.5, 0.3, 53, 0.3, 0.5], [BOX, LIT, 2.15, -1.5, -5.5, 0.3, 53, 0.3, 0.5]],
  fork: [[TUBE, BODY, 0, -14, 0, 3.2, 28, 3.2, 0], RING0, ...SPOKES,
    [TUBE, BODY, 4.5, 11.1, 0, 2.4, 24, 2.4, 0, -22], [TUBE, BODY, -4.5, 11.1, 0, 2.4, 24, 2.4, 0, 22],
    [CONE, LIT, 9.75, 24.1, 0, 3, 4, 3, 1, -22], [CONE, LIT, -9.75, 24.1, 0, 3, 4, 3, 1, 22]],
  bridge: [[TUBE, BODY, 7, -3, 0, 2, 50, 2, 0], [TUBE, BODY, -7, -3, 0, 2, 50, 2, 0], RING0, ...SPOKES,
    [BOX, BODY, 0, -14, 0, 14, 0.6, 0.6, 0], [BOX, BODY, 0, 4, 0, 14, 0.6, 0.6, 0], [BOX, BODY, 0, 20, 0, 14, 0.6, 0.6, 0],
    [CONE, LIT, 7, 24, 0, 2.4, 4, 2.4, 1], [CONE, LIT, -7, 24, 0, 2.4, 4, 2.4, 1]],
});

/** Largest distance from the beacon's origin to any corner of any part, in metres at fit 30 (must stay under 30). */
export function beaconReach(rows) {
  let reach = 0;
  for (const [geo, , x, y, z, sx, sy, sz, , tilt = 0] of rows) {
    const a = tilt * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a), tube = geo === RING ? 0.008 * sx : 0;
    for (const cx of [-0.5, 0.5]) for (const cy of [-0.5, 0.5]) for (const cz of [-0.5, 0.5]) {
      const lx = cx * sx, ly = geo === RING ? 0 : cy * sy, lz = cz * sz;                // the ring lies flat: no height
      const px = x + lx * ca - ly * sa, py = y + lx * sa + ly * ca, pz = z + lz;
      reach = Math.max(reach, Math.hypot(px, py, geo === RING ? 0 : pz) + tube, geo === RING ? Math.hypot(y, 0.5 * sx) + tube : 0);
    }
  }
  return reach;
}

/**
 * Every landmark part of one track. Returns { parts, beacons, hoops, gantries, masts, dropped, minFit }.
 * The beacon is scaled by fit / 30, where fit = min(anchor.radius, real clearance - sphereMargin): on the catalog that is 30
 * everywhere; a Studio track can carry a 12 m fallback anchor that is not guaranteed clear, so the clearance is measured here.
 */
export function planLandmarks(track) {
  const F = track.frames, L = track.length, ds = L / N, parts = [], stat = { beacons: 0, hoops: 0, gantries: 0, masts: 0, dropped: 0, minFit: 1e9 };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const v3 = (o) => [o.x, o.y, o.z];
  const farClear = (i, c, r) => {
    for (let j = 0; j < N; j++) {
      const sep = Math.abs(j - i) * ds; if (Math.min(sep, L - sep) < LM.farArc) continue;
      const q = F[j]; if (Math.hypot(q.position.x - c[0], q.position.y - c[1], q.position.z - c[2]) < r + 0.5 * q.width + LM.partClear) return false;
    }
    return true;
  };
  const gantry = (i, height, anchor) => {
    const f = F[i], W = f.width, P = v3(f.position), B = v3(f.binormal), Nn = v3(f.normal), T = v3(f.tangent);
    if (f.profileType !== 'open' || !f.hasRails || f.isGap) return false;
    const c = [P[0] + Nn[0] * height / 2, P[1] + Nn[1] * height / 2, P[2] + Nn[2] * height / 2];
    if (!farClear(i, c, Math.hypot(W / 2 + 1, height / 2 + 0.5))) { stat.dropped++; return false; }
    const at = (x, y) => [P[0] + B[0] * x + Nn[0] * y, P[1] + B[1] * x + Nn[1] * y, P[2] + B[2] * x + Nn[2] * y];
    const legH = height + LM.legFoot;
    const Zb = [-T[0], -T[1], -T[2]];     // (binormal, normal, -tangent) is the right-handed set; with +tangent every instance would be inside out
    for (const s of [-1, 1]) parts.push({ geo: BOX, mat: BODY, p: at(s * (W / 2 + LM.legOut), (height - LM.legFoot) / 2), X: B, Y: Nn, Z: Zb, s: [LM.legSize, legH, LM.legSize], phase: 0, anchor });
    parts.push({ geo: BOX, mat: BODY, p: at(0, height), X: B, Y: Nn, Z: Zb, s: [W + 2 * LM.legOut + LM.legSize, 0.6, 0.6], phase: 0, anchor });
    parts.push({ geo: BOX, mat: LIT, p: at(0, height - 0.4), X: B, Y: Nn, Z: Zb, s: [W - 1, 0.16, 0.16], phase: 0.5, anchor });
    stat.gantries++; return true;
  };
  for (const an of track.anchors) {
    const chunk = track.chunks[an.chunkIndex], i0 = Math.ceil(chunk.tStart * N - 1e-9), i1 = Math.floor(chunk.tEnd * N - 1e-9);
    const mid = F[Math.round(an.t * N) % N];
    // ---- beacon ----
    let clear = 1e9;
    for (let j = 0; j < N; j++) { const q = F[j]; clear = Math.min(clear, Math.hypot(q.position.x - an.position.x, q.position.y - an.position.y, q.position.z - an.position.z) - 0.5 * q.width); }
    const fit = Math.min(an.radius, clear - LM.sphereMargin); stat.minFit = Math.min(stat.minFit, fit);
    if (fit >= LM.minFit) {
      const k = fit / 30;
      let X = [mid.position.x - an.position.x, 0, mid.position.z - an.position.z]; const xl = Math.hypot(X[0], X[2]);
      X = xl < 1e-6 ? [1, 0, 0] : [X[0] / xl, 0, X[2] / xl];
      const Y = [0, 1, 0], Z = cross(X, Y);
      for (const [geo, mat, x, y, z, sx, sy, sz, phase, tilt = 0] of BEACONS[an.kind]) {
        const a = tilt * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
        // a tilt turns the part about the beacon's Z axis: its own X and Y axes turn, its position does not
        const pX = [X[0] * ca + Y[0] * sa, X[1] * ca + Y[1] * sa, X[2] * ca + Y[2] * sa], pY = [-X[0] * sa + Y[0] * ca, -X[1] * sa + Y[1] * ca, -X[2] * sa + Y[2] * ca];
        parts.push({ geo, mat, p: [an.position.x + k * (X[0] * x + Z[0] * z), an.position.y + k * y, an.position.z + k * (X[2] * x + Z[2] * z)], X: pX, Y: pY, Z, s: [sx * k, sy * k, sz * k], phase, anchor: an.id });
      }
      stat.beacons++;
    }
    // ---- parts on the road ----
    if (an.kind === 'start') gantry(0, LM.startHeight, an.id);
    if (an.kind === 'jump') { for (let i = i0; i <= i1; i++) if (F[i % N].isGap) { gantry(((i - 1) % N + N) % N, LM.archHeight, an.id); break; } }
    if (an.kind === 'corkscrew' || an.kind === 'inversion' || an.kind === 'drop' || an.kind === 'spire') {
      const list = []; for (let i = i0 + 2; i <= i1 - 2; i += LM.hoopStride) list.push(i % N);
      list.forEach((i, n) => {
        const f = F[i]; if (f.profileType !== 'open' || f.isGap) return;
        const W = f.width, r = W / 2 + LM.hoopOut, T = v3(f.tangent), B = v3(f.binormal), c = [f.position.x + f.normal.x * LM.hoopLift, f.position.y + f.normal.y * LM.hoopLift, f.position.z + f.normal.z * LM.hoopLift];
        if (!farClear(i, c, r + 0.6)) { stat.dropped++; return; }
        parts.push({ geo: LGEO.HOOP, mat: LIT, p: c, X: B, Y: T, Z: cross(B, T), s: [2 * r, 2 * r, 2 * r], phase: list.length > 1 ? n / list.length : 0, anchor: an.id });
        stat.hoops++;
      });
    }
    if (an.kind === 'bridge') {
      let a = -1, b = -1; for (let i = i0; i <= i1; i++) if (!F[i % N].hasRails) { if (a < 0) a = i; b = i; }
      if (a >= 0) for (const i of [((a - LM.mastOffset) % N + N) % N, (b + LM.mastOffset + 1) % N]) {
        const f = F[i]; if (f.profileType !== 'open' || !f.hasRails || f.isGap) continue;
        const W = f.width, P = v3(f.position), B = v3(f.binormal), Nn = v3(f.normal), T = v3(f.tangent).map((v) => -v), H = LM.mastHeight;
        for (const s of [-1, 1]) {
          const x = s * (W / 2 + LM.legOut), at = (y) => [P[0] + B[0] * x + Nn[0] * y, P[1] + B[1] * x + Nn[1] * y, P[2] + B[2] * x + Nn[2] * y];
          parts.push({ geo: TUBE, mat: BODY, p: at((H - LM.legFoot) / 2), X: B, Y: Nn, Z: T, s: [0.5, H + LM.legFoot, 0.5], phase: 0, anchor: an.id });
          parts.push({ geo: CONE, mat: LIT, p: at(H + 0.6), X: B, Y: Nn, Z: T, s: [0.9, 1.2, 0.9], phase: s > 0 ? 0 : 0.5, anchor: an.id });
          stat.masts++;
        }
      }
    }
  }
  return { parts, ...stat };
}

/** The road skin's landmark level (roadSkins.js): 1 for neon, lower for asphalt. */
const landmarkGain = (def) => (def.roadGlow && def.roadGlow.landmark !== undefined ? def.roadGlow.landmark : 1);

/** The landmark light (port of the harness landmark shader, text for text): dim near the eye, bright from afar, a pulse. */
function landmarkGlowMaterial(def) {
  // uColor has unit luminance. A ring that is level with the eye and 40 m away is a bar across the whole picture: at full
  // level it floods the frame with bloom (11 percent of the pixels in one measured view). So, like the pad paint, a landmark
  // light is under the bloom threshold near the eye and above it from afar.
  const m = new ShaderMaterial({
    uniforms: { uColor: { value: glowColor(def.landmarkGlow, 1.0) }, uTime: { value: 0 }, uNear: { value: GLOW.landmarkNear * landmarkGain(def) }, uFar: { value: GLOW.landmarkFar * landmarkGain(def) } }, fog: false,
    vertexShader: /* glsl */`attribute float aPhase; varying float vPhase; varying float vDepth;
      void main() { vPhase = aPhase; vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */`uniform vec3 uColor; uniform float uTime; uniform float uNear; uniform float uFar; varying float vPhase; varying float vDepth;
      void main() {
        float u = fract(uTime * 0.5 - vPhase), pulse = smoothstep(0.0, 0.12, u) * (1.0 - smoothstep(0.12, 0.55, u));
        float level = mix(uNear, uFar, smoothstep(60.0, 240.0, vDepth));
        gl_FragColor = vec4(uColor * level * (0.55 + 0.45 * pulse), 1.0);
      }`,
  });
  m.userData.glow = true; return m;
}

const UNIT = [
  () => new BoxGeometry(1, 1, 1),
  () => new CylinderGeometry(0.5, 0.5, 1, 12),
  () => new TorusGeometry(0.5, 0.008, 6, 48).rotateX(Math.PI / 2),
  () => new ConeGeometry(0.5, 1, 12),
  () => new TorusGeometry(0.5, 0.005, 6, 48).rotateX(Math.PI / 2),
];

/**
 * @param {{track: Object, def: Object, skip?: Set<number>}} opts  the TrackDef, the active ThemeDef, and the ids of anchors
 *   a theme has built itself (their parts are left out).
 */
export function createLandmarks({ track, def, skip }) {
  const group = new Group();
  group.name = 'landmarks';
  const plan = planLandmarks(track);
  const parts = skip && skip.size ? plan.parts.filter((p) => !skip.has(p.anchor)) : plan.parts;
  const body = bloomGuard(new MeshStandardMaterial({ color: def.trim.metal, metalness: 0.9, roughness: 0.38 }));
  const glow = landmarkGlowMaterial(def);
  const meshes = [], m = new Matrix4();
  for (let g = 0; g < UNIT.length; g++) for (const mt of [BODY, LIT]) {
    const list = parts.filter((p) => p.geo === g && p.mat === mt);
    if (!list.length) continue;
    const im = new InstancedMesh(UNIT[g](), mt === BODY ? body : glow, list.length);
    im.frustumCulled = false;
    const phase = new Float32Array(list.length);
    list.forEach((p, i) => {
      const { X, Y, Z, s } = p;
      m.set(X[0] * s[0], Y[0] * s[1], Z[0] * s[2], p.p[0], X[1] * s[0], Y[1] * s[1], Z[1] * s[2], p.p[1], X[2] * s[0], Y[2] * s[1], Z[2] * s[2], p.p[2], 0, 0, 0, 1);
      im.setMatrixAt(i, m);
      phase[i] = p.phase;
    });
    im.geometry.setAttribute('aPhase', new InstancedBufferAttribute(phase, 1));
    group.add(im); meshes.push(im);
  }

  return {
    group,
    stats: { parts: parts.length, beacons: plan.beacons, hoops: plan.hoops, gantries: plan.gantries, masts: plan.masts, dropped: plan.dropped },
    /** Restyle for another theme: metal colour and the light's colour. */
    setLook(nextDef) {
      body.color.set(nextDef.trim.metal);
      glowColor(nextDef.landmarkGlow, 1.0, glow.uniforms.uColor.value);
      glow.uniforms.uNear.value = GLOW.landmarkNear * landmarkGain(nextDef); glow.uniforms.uFar.value = GLOW.landmarkFar * landmarkGain(nextDef);
    },
    /** clock: the render clock (the pulse). */
    update(clock) { glow.uniforms.uTime.value = clock; },
    dispose() {
      group.removeFromParent();
      for (const im of meshes) { im.geometry.dispose(); im.dispose(); }
      body.dispose(); glow.dispose();
    },
  };
}
