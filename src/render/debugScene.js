// src/render/debugScene.js — flat-shaded stand-in for the Stage 2 art (plan 06 section 6.4).
//
// createDebugScene() -> { scene, loadTrack(track, hooks), setObstacles(defs), update(race, view, dt), setStudioTime(tau),
//                         setDebugVisible(on), dispose() }
//
// Presentation only: reads TrackDef, ObstacleDef and RacerState, never race.aux. Everything placed on the road goes
// through track.getFrameAt / track.trackToWorld, so it sits on the eased surface (plan 03 section 3.13).
// During a race `view` is { racers: [{ t, x, y, heading, pitch, roll, suspension }], hidePlayer } (render-interpolated
// poses, 06 section 6.1); the state cues come from race.racers.
import {
  BoxGeometry, BufferGeometry, Color, CylinderGeometry, DirectionalLight, DoubleSide, Float32BufferAttribute, Fog, Group,
  HemisphereLight, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D,
  Scene, SphereGeometry, Vector3,
} from 'three';
import { THEME_PALETTES, createStageHooks, createTrackFrame, laneCenterX } from '../contracts.js';
import { blockedIntervals, obstacleX, O } from '../engine/obstacles.js';
import { surfaceBasis } from '../engine/trackProfile.js';

const RINGS = 1600;
const frac = (x) => x - Math.floor(x);

/** Lighten a colour by a fraction of its HSL lightness. */
function lighten(hex, k) {
  const c = new Color(hex), hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  return c.setHSL(hsl.h, hsl.s, Math.min(1, hsl.l * (1 + k)));
}

export function createDebugScene() {
  const scene = new Scene();
  let group = null;            // everything that belongs to the loaded track
  let track = null, hooks = null, palette = THEME_PALETTES.cyber_grid;
  let studioTime = 0;
  let obstacleState = null;    // per-kind instanced meshes and their placements
  let anchorGroup = null;
  const disposables = [];

  const hemi = new HemisphereLight(0xffffff, 0x0a1024, 1.1);
  const sun = new DirectionalLight(0xffffff, 1.4);
  sun.position.set(0.4, 1, 0.3);
  scene.add(hemi, sun);

  const fr = createTrackFrame();
  const vA = new Vector3(), vB = new Vector3(), nL = new Vector3(), eX = new Vector3();
  const m4 = new Matrix4();
  const tmpRight = new Vector3(), tmpUp = new Vector3(), tmpFwd = new Vector3(), tmpPos = new Vector3();
  const ZERO = new Matrix4().makeScale(0, 0, 0);

  function own(x) { disposables.push(x); return x; }

  // ---------------------------------------------------------------------------------------------------------------
  // geometry helpers
  // ---------------------------------------------------------------------------------------------------------------
  /** A triangle-list builder with vertex colours. */
  function triBuilder() {
    const pos = [], col = [];
    return {
      /** a-b on ring 1, d-c on ring 2. `color` is one Color or four (per vertex a, b, c, d). */
      quad(a, b, c, d, color) {
        const cs = Array.isArray(color) ? color : [color, color, color, color];
        const vs = [a, b, c, d];
        for (const i of [0, 1, 2, 0, 2, 3]) { const p = vs[i], q = cs[i]; pos.push(p.x, p.y, p.z); col.push(q.r, q.g, q.b); }
      },
      build() {
        const g = new BufferGeometry();
        g.setAttribute('position', new Float32BufferAttribute(pos, 3));
        g.setAttribute('color', new Float32BufferAttribute(col, 3));
        g.computeVertexNormals();
        return g;
      },
      get empty() { return pos.length === 0; },
    };
  }

  /** Lateral positions of a ring: 13 across an ordinary road, 7 per branch on a fork (left branch first). */
  function ringXs(f) {
    const W = f.width;
    if (f.profileType !== 'split') { const xs = []; for (let k = 0; k <= 12; k++) xs.push(-W / 2 + (k * W) / 12); return xs; }
    const extra = f.splitOffset - W / 4, xs = [];
    for (let k = 0; k <= 6; k++) xs.push(-W / 2 - extra + (k * (W / 2)) / 6);
    for (let k = 0; k <= 6; k++) xs.push(extra + (k * (W / 2)) / 6);
    return xs;
  }

  function buildRoad() {
    const rings = [];
    for (let j = 0; j < RINGS; j++) {
      const t = j / RINGS;
      track.getFrameAt(t, fr);
      const xs = ringXs(fr);
      rings.push({
        t, split: fr.profileType === 'split', gap: fr.isGap, rails: fr.hasRails, chunk: fr.chunkIndex,
        pts: xs.map((x) => track.trackToWorld(t, x, 0, new Vector3())),
        xs,
      });
    }
    const road = triBuilder();
    const cA = new Color(palette.road), cB = new Color(palette.roadAlt);
    const lA = lighten(palette.road, 0.15), lB = lighten(palette.roadAlt, 0.15);
    for (let j = 0; j < RINGS; j++) {
      const a = rings[j], b = rings[(j + 1) % RINGS];
      if (a.gap || b.gap || a.split !== b.split) continue;
      const odd = a.chunk % 2 === 1;
      const base = odd ? cB : cA, lit = odd ? lB : lA;
      const colAt = (k) => (!a.split && (k === 4 || k === 8) ? lit : base);   // lane boundaries at +-W/6
      const n = a.pts.length;
      for (let k = 0; k < n - 1; k++) {
        if (a.split && k === 6) continue;                  // the median between the two branches
        road.quad(a.pts[k], a.pts[k + 1], b.pts[k + 1], b.pts[k], [colAt(k), colAt(k + 1), colAt(k + 1), colAt(k)]);
      }
    }
    const mat = own(new MeshStandardMaterial({ vertexColors: true, flatShading: true, side: DoubleSide, roughness: 0.85, metalness: 0 }));
    const mesh = new Mesh(own(road.build()), mat);
    group.add(mesh);

    // rails: outer edges everywhere hasRails, plus the inner edges of a fork
    const rail = triBuilder();
    const railColor = new Color(palette.rail);
    const edge = (t, x, out) => track.trackToWorld(t, x, 0, out);
    const top = (t, x, out) => track.trackToWorld(t, x, 1.0, out);
    const p0 = new Vector3(), p1 = new Vector3(), p2 = new Vector3(), p3 = new Vector3();
    for (let j = 0; j < RINGS; j++) {
      const a = rings[j], b = rings[(j + 1) % RINGS];
      if (a.gap || b.gap || !a.rails || !b.rails || a.split !== b.split) continue;
      const tb = j + 1 === RINGS ? 1 - 1e-9 : b.t;
      const edgesA = a.split ? [a.xs[0], a.xs[6], a.xs[7], a.xs[13]] : [a.xs[0], a.xs[12]];
      const edgesB = b.split ? [b.xs[0], b.xs[6], b.xs[7], b.xs[13]] : [b.xs[0], b.xs[12]];
      for (let e = 0; e < edgesA.length; e++) {
        edge(a.t, edgesA[e], p0); top(a.t, edgesA[e], p1); top(tb, edgesB[e], p2); edge(tb, edgesB[e], p3);
        rail.quad(p0, p1, p2, p3, railColor);
      }
    }
    if (!rail.empty) group.add(new Mesh(own(rail.build()), own(new MeshBasicMaterial({ vertexColors: true, side: DoubleSide }))));

    // start line: a 4 m strip at t = 0, alternating every W/8
    const sl = triBuilder();
    track.getFrameAt(0, fr);
    const W0 = fr.width, dt4 = 4 / track.length;
    const light = new Color(0xe8f0ff), dark = new Color(0x10131a);
    for (let k = 0; k < 8; k++) {
      const xa = -W0 / 2 + (k * W0) / 8, xb = xa + W0 / 8;
      const q0 = track.trackToWorld(0, xa, 0.03, new Vector3()), q1 = track.trackToWorld(0, xb, 0.03, new Vector3());
      const q2 = track.trackToWorld(dt4, xb, 0.03, new Vector3()), q3 = track.trackToWorld(dt4, xa, 0.03, new Vector3());
      sl.quad(q0, q1, q2, q3, k % 2 ? dark : light);
    }
    group.add(new Mesh(own(sl.build()), own(new MeshBasicMaterial({ vertexColors: true, side: DoubleSide }))));
  }

  /** A strip on the road from tA to tB across [xa, xb] at height y, sampled about every 2 m. */
  function strip(builder, tA, tB, xa, xb, y, color) {
    let span = tB - tA; if (span < 0) span += 1;
    const n = Math.max(1, Math.ceil((span * track.length) / 2));
    const q0 = new Vector3(), q1 = new Vector3(), q2 = new Vector3(), q3 = new Vector3();
    for (let k = 0; k < n; k++) {
      const ta = tA + (span * k) / n, tb = tA + (span * (k + 1)) / n;
      track.trackToWorld(ta, xa, y, q0); track.trackToWorld(ta, xb, y, q1);
      track.trackToWorld(tb, xb, y, q2); track.trackToWorld(tb, xa, y, q3);
      builder.quad(q0, q1, q2, q3, color);
    }
  }

  function buildPadsAndGaps() {
    const b = triBuilder();
    const col = { boost: new Color(palette.boostPad), weapon: new Color(palette.weaponPad), recharge: new Color(palette.rechargePad) };
    for (const p of track.pads) strip(b, p.tStart, p.tEnd, p.x - p.halfWidth, p.x + p.halfWidth, 0.04, col[p.type] || col.boost);
    const lip = new Color(palette.gapLip), d = 1.5 / track.length;
    for (const g of track.gaps) {
      // the last non-gap ring before the gap and the first one after it
      const tBefore = (Math.ceil(g.tStart * RINGS - 1e-9) - 1) / RINGS;
      const tAfter = Math.ceil(g.tEnd * RINGS - 1e-9) / RINGS;
      for (const [ta, tb] of [[tBefore - d, tBefore], [tAfter, tAfter + d]]) {
        track.getFrameAt(ta, fr);
        strip(b, (ta + 1) % 1, (tb + 1) % 1, -fr.width / 2, fr.width / 2, 0.05, lip);
      }
    }
    if (!b.empty) group.add(new Mesh(own(b.build()), own(new MeshBasicMaterial({ vertexColors: true, side: DoubleSide }))));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // obstacles
  // ---------------------------------------------------------------------------------------------------------------
  /** Pose `out` at track position (t, x, y) with the local surface axes, scaled by (sx, sy, sz). */
  function poseAt(t, x, y, sx, sy, sz, out) {
    track.getFrameAt(t, fr);
    surfaceBasis(fr, x, eX, nL);
    track.trackToWorld(t, x, y, tmpPos);
    tmpRight.copy(eX).multiplyScalar(sx);
    tmpUp.copy(nL).multiplyScalar(sy);
    tmpFwd.copy(fr.tangent).multiplyScalar(-sz);
    out.makeBasis(tmpRight, tmpUp, tmpFwd);
    out.setPosition(tmpPos);
    return out;
  }

  function buildObstacles() {
    const defs = track.obstacles;
    const byKind = { pylon: [], barrier_low: [], laser_sweep: [], crusher: [], pulse_ring: [] };
    for (const d of defs) byKind[d.kind].push(d);
    const solid = own(new MeshStandardMaterial({ color: palette.obstacle, flatShading: true, roughness: 0.6 }));
    const glow = own(new MeshBasicMaterial({ color: palette.hazardGlow }));
    const ghost = own(new MeshBasicMaterial({ color: palette.hazardGlow, transparent: true, opacity: 0.15, depthWrite: false }));
    const box = own(new BoxGeometry(1, 1, 1));
    const cyl = own(new CylinderGeometry(0.5, 0.5, 1, 12));
    const mk = (geo, mat, n) => { const m = new InstancedMesh(geo, mat, Math.max(1, n)); m.count = n; m.frustumCulled = false; group.add(m); return m; };
    const st = {
      pylon: mk(cyl, solid, byKind.pylon.length),
      barrier_low: mk(box, solid, byKind.barrier_low.length),
      laser_sweep: mk(box, glow, byKind.laser_sweep.length),
      crusher: mk(box, solid, byKind.crusher.length),
      ringSolid: mk(box, glow, 2 * byKind.pulse_ring.length),
      ringGhost: mk(box, ghost, 2 * byKind.pulse_ring.length),
      byKind, visible: new Set(defs.map((d) => d.id)), base: new Map(),
    };
    // static placements and per-obstacle data
    byKind.pylon.forEach((d, k) => {
      track.getFrameAt(d.t, fr); const W = fr.width, h = (d.widthRatio * W) / 2, c = obstacleX(d, W);
      st.base.set(d.id, poseAt(d.t, c, 3, 2 * h, 6, 2 * h, new Matrix4()));
      st.pylon.setMatrixAt(k, st.base.get(d.id));
    });
    byKind.barrier_low.forEach((d, k) => {
      track.getFrameAt(d.t, fr); const W = fr.width, h = (d.widthRatio * W) / 2, c = laneCenterX(d.lane, W);
      st.base.set(d.id, poseAt(d.t, c, 0.6, 2 * h, 1.2, 1.0, new Matrix4()));
      st.barrier_low.setMatrixAt(k, st.base.get(d.id));
    });
    st.ringParts = byKind.pulse_ring.map((d) => {
      track.getFrameAt(d.t, fr);
      const W = fr.width, c = laneCenterX(d.lane, W), gate = (1 - d.widthRatio) * W, lim = (W - gate) / 2;
      const cg = Math.max(-lim, Math.min(lim, c));
      const parts = [[-W / 2, cg - gate / 2], [cg + gate / 2, W / 2]];
      return parts.map(([lo, hi]) => (hi - lo > 1e-6 ? poseAt(d.t, (lo + hi) / 2, 2, hi - lo, 4, 0.6, new Matrix4()) : ZERO.clone()));
    });
    obstacleState = st;
    applyVisibility();
    updateDynamic(studioTime);
  }

  function applyVisibility() {
    const st = obstacleState; if (!st) return;
    st.byKind.pylon.forEach((d, k) => st.pylon.setMatrixAt(k, st.visible.has(d.id) ? st.base.get(d.id) : ZERO));
    st.byKind.barrier_low.forEach((d, k) => st.barrier_low.setMatrixAt(k, st.visible.has(d.id) ? st.base.get(d.id) : ZERO));
    st.pylon.instanceMatrix.needsUpdate = true;
    st.barrier_low.instanceMatrix.needsUpdate = true;
  }

  const iv = [0, 0, 0, 0];
  function updateDynamic(tau) {
    const st = obstacleState; if (!st) return;
    st.byKind.laser_sweep.forEach((d, k) => {
      if (!st.visible.has(d.id)) { st.laser_sweep.setMatrixAt(k, ZERO); return; }
      track.getFrameAt(d.t, fr); const W = fr.width;
      blockedIntervals(d, W, tau, iv);
      poseAt(d.t, (iv[0] + iv[1]) / 2, 0.8 + 0.25, iv[1] - iv[0], 0.5, 0.5, m4);
      st.laser_sweep.setMatrixAt(k, m4);
    });
    st.byKind.crusher.forEach((d, k) => {
      if (!st.visible.has(d.id)) { st.crusher.setMatrixAt(k, ZERO); return; }
      track.getFrameAt(d.t, fr); const W = fr.width, h = (d.widthRatio * W) / 2, c = laneCenterX(d.lane, W);
      const p = frac(d.frequency * tau + d.phaseOffset);
      const lift = p < O.CRUSHER_DUTY ? 0 : p < 0.85 ? 6.5 : 6.5 * (1 - (p - 0.85) / 0.15);
      poseAt(d.t, c, 2.5 + lift, 2 * h, 5, 2, m4);
      st.crusher.setMatrixAt(k, m4);
    });
    st.byKind.pulse_ring.forEach((d, k) => {
      const p = frac(d.frequency * tau + d.phaseOffset);
      const on = st.visible.has(d.id);
      const solidOn = on && p < O.RING_DUTY, ghostOn = on && p >= 0.88;
      for (let q = 0; q < 2; q++) {
        st.ringSolid.setMatrixAt(2 * k + q, solidOn ? st.ringParts[k][q] : ZERO);
        st.ringGhost.setMatrixAt(2 * k + q, ghostOn ? st.ringParts[k][q] : ZERO);
      }
    });
    st.laser_sweep.instanceMatrix.needsUpdate = true;
    st.crusher.instanceMatrix.needsUpdate = true;
    st.ringSolid.instanceMatrix.needsUpdate = true;
    st.ringGhost.instanceMatrix.needsUpdate = true;
  }

  function buildAnchors() {
    anchorGroup = new Group();
    anchorGroup.visible = false;
    const mat = own(new MeshBasicMaterial({ color: palette.rail, wireframe: true }));
    for (const a of track.anchors) {
      const m = new Mesh(own(new IcosahedronGeometry(a.radius, 1)), mat);
      m.position.copy(a.position);
      anchorGroup.add(m);
    }
    group.add(anchorGroup);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // cars (06 section 6.4, "Cars, projectiles, extras")
  // ---------------------------------------------------------------------------------------------------------------
  const CAR_LIFT = 0.35, HANG = 4, LIMP_FLASH_HZ = 4;
  let carParts = null;          // shared geometries and materials, built once
  let cars = [];                // one record per racer of the current race
  let carsRace = null;
  let ghostCar = null;          // the best-lap ghost (06 section 6.7): palette.ghostCar at 35% opacity
  const fwd0 = new Vector3(), carFwd = new Vector3(), carUp = new Vector3(), carRight = new Vector3();

  /** A wedge for the nose: full hull width, tapering from the hull's height to a blade, nose toward -Z. */
  function wedgeGeometry(w, h, len) {
    const x = w / 2, v = [
      [-x, -h / 2, 0], [x, -h / 2, 0], [x, h / 2, 0], [-x, h / 2, 0],   // back face at z = 0
      [-x, -h / 2, -len], [x, -h / 2, -len],                            // blade at the front, on the floor
    ];
    const tris = [[0, 2, 1], [0, 3, 2], [0, 1, 5], [0, 5, 4], [3, 4, 5], [3, 5, 2], [0, 4, 3], [1, 2, 5]];
    const pos = [];
    for (const t of tris) for (const i of t) pos.push(...v[i]);
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return g;
  }

  function ensureCarParts() {
    if (carParts) return carParts;
    carParts = {
      hull: new BoxGeometry(1.8, 0.5, 4.2),
      cabin: new BoxGeometry(1.2, 0.45, 1.6),
      nose: wedgeGeometry(1.8, 0.5, 0.9),
      pod: new BoxGeometry(0.35, 0.35, 0.9),
      flame: new BoxGeometry(0.9, 0.3, 1.2),
      drone: new BoxGeometry(1.4, 0.35, 1.4),
      aegis: new SphereGeometry(2.8, 16, 10),
      cabinMat: new MeshStandardMaterial({ color: 0x0b0f18, flatShading: true, roughness: 0.3, metalness: 0.2 }),
      podMat: new MeshStandardMaterial({ color: 0x30384a, flatShading: true, roughness: 0.6 }),
      flameMat: new MeshBasicMaterial({ color: 0xffa040 }),
      droneMat: new MeshBasicMaterial({ color: 0xe8f0ff }),
      aegisMat: new MeshBasicMaterial({ color: 0x66ccff, wireframe: true }),
    };
    return carParts;
  }

  function disposeCars() {
    for (const c of cars) { scene.remove(c.group); c.hullMat.dispose(); }
    cars = []; carsRace = null;
    if (ghostCar) { scene.remove(ghostCar.group); ghostCar.hullMat.dispose(); ghostCar.flameMat.dispose(); ghostCar = null; }
    if (shots) shots.mesh.visible = false;
  }

  // projectiles: one InstancedMesh of POOL boxes posed from race.projectiles ({ active, kind, s, x }), coloured by kind
  const SHOT_LOOK = {
    PLASMA_BOLT: { color: new Color(0x66e0ff), size: [0.45, 0.45, 2.2], y: 0.6 },
    SEEKER_MISSILE: { color: new Color(0xff6a3d), size: [0.55, 0.55, 1.8], y: 0.9 },
    SHOCK_MINE: { color: new Color(0xffe14a), size: [1.3, 0.3, 1.3], y: 0.15 },
  };
  let shots = null;
  function ensureShots(n) {
    if (shots && shots.n >= n) return shots;
    if (shots) { scene.remove(shots.mesh); shots.mesh.geometry.dispose(); shots.mesh.material.dispose(); }
    const mesh = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ color: 0xffffff }), n);
    mesh.frustumCulled = false;
    for (let i = 0; i < n; i++) { mesh.setMatrixAt(i, ZERO); mesh.setColorAt(i, SHOT_LOOK.PLASMA_BOLT.color); }
    scene.add(mesh);
    shots = { mesh, n };
    return shots;
  }
  function updateShots(race) {
    const pool = race.projectiles;
    if (!pool || !pool.length) { if (shots) shots.mesh.visible = false; return; }
    const st = ensureShots(pool.length);
    st.mesh.visible = true;
    const L = track.length;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (!p.active) { st.mesh.setMatrixAt(i, ZERO); continue; }
      const look = SHOT_LOOK[p.kind] || SHOT_LOOK.PLASMA_BOLT;
      const t = ((p.s / L) % 1 + 1) % 1;
      poseAt(t, p.x, look.y, look.size[0], look.size[1], look.size[2], m4);
      st.mesh.setMatrixAt(i, m4);
      st.mesh.setColorAt(i, look.color);
    }
    st.mesh.instanceMatrix.needsUpdate = true;
    if (st.mesh.instanceColor) st.mesh.instanceColor.needsUpdate = true;
  }

  function buildCars(race) {
    disposeCars();
    const P = ensureCarParts();
    const livery = hooks.parts.describeLivery(hooks.parts.getDefaultLoadout());
    for (const r of race.racers) {
      const body = r.isPlayer ? (livery && livery.body !== undefined ? livery.body : palette.playerCar) : palette.rivalCar;
      const hullMat = new MeshStandardMaterial({ color: body, flatShading: true, roughness: 0.45, metalness: 0.1 });
      const group = new Group();
      group.matrixAutoUpdate = false;
      const add = (geo, mat, x, y, z) => { const m = new Mesh(geo, mat); m.position.set(x, y, z); group.add(m); return m; };
      add(P.hull, hullMat, 0, 0, 0);
      add(P.cabin, P.cabinMat, 0, 0.47, 0.5);
      add(P.nose, hullMat, 0, 0, -2.1);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(P.pod, P.podMat, sx * 1.05, -0.08, sz * 1.5);
      const flame = add(P.flame, P.flameMat, 0, 0.05, 2.75);
      const drone = add(P.drone, P.droneMat, 0, 1.6, 0);
      const aegis = add(P.aegis, P.aegisMat, 0, 0.2, 0);
      scene.add(group);
      cars.push({ group, hullMat, base: new Color(body), flame, drone, aegis });
    }
    if (race.ghost && race.ghost.state) {
      const hullMat = new MeshBasicMaterial({ color: palette.ghostCar, transparent: true, opacity: 0.35, depthWrite: false });
      const flameMat = new MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.35, depthWrite: false });
      const group = new Group();
      group.matrixAutoUpdate = false;
      const add = (geo, mat, x, y, z) => { const m = new Mesh(geo, mat); m.position.set(x, y, z); group.add(m); return m; };
      add(P.hull, hullMat, 0, 0, 0);
      add(P.cabin, hullMat, 0, 0.47, 0.5);
      add(P.nose, hullMat, 0, 0, -2.1);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(P.pod, hullMat, sx * 1.05, -0.08, sz * 1.5);
      const flame = add(P.flame, flameMat, 0, 0.05, 2.75);
      group.visible = false;
      scene.add(group);
      ghostCar = { group, hullMat, flameMat, flame };
    }
    carsRace = race;
  }

  /** Write a car's matrix from an interpolated pose (06 section 6.4, "Pose"). */
  function poseCar(car, pose, lift) {
    track.getFrameAt(pose.t, fr);
    surfaceBasis(fr, pose.x, eX, nL);
    track.trackToWorld(pose.t, pose.x, pose.y + CAR_LIFT + pose.suspension + lift, tmpPos);
    const ch = Math.cos(pose.heading), sh = Math.sin(pose.heading), cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch);
    fwd0.copy(fr.tangent).multiplyScalar(ch).addScaledVector(eX, sh).normalize();
    carFwd.copy(fwd0).multiplyScalar(cp).addScaledVector(nL, sp);                  // pitched toward nL
    carUp.copy(nL).multiplyScalar(cp).addScaledVector(fwd0, -sp);
    if (pose.roll !== 0) carUp.applyAxisAngle(carFwd, pose.roll);
    carRight.crossVectors(carFwd, carUp);
    tmpFwd.copy(carFwd).negate();
    car.group.matrix.makeBasis(carRight, carUp, tmpFwd).setPosition(tmpPos);
    car.group.matrixWorldNeedsUpdate = true;
  }

  function updateCars(race, view) {
    if (!race || !view || !view.racers) { if (cars.length) disposeCars(); return; }
    if (carsRace !== race) buildCars(race);
    updateShots(race);
    const flashOn = Math.floor(race.time * LIMP_FLASH_HZ * 2) % 2 === 0;
    for (let id = 0; id < cars.length; id++) {
      const car = cars[id], r = race.racers[id], pose = view.racers[id];
      car.group.visible = !(id === 0 && view.hidePlayer);
      if (!car.group.visible) continue;
      const hanging = r.respawnTimer > 0;
      poseCar(car, pose, hanging ? HANG : 0);
      car.flame.visible = !hanging && (r.boostTimer > 0 || r.isOverdrive);
      car.aegis.visible = r.aegisTimer > 0;
      car.drone.visible = hanging;
      const red = r.isLimpMode && flashOn;
      car.hullMat.color.set(red ? 0xff2020 : car.base);
    }
    if (ghostCar) {
      ghostCar.group.visible = !!view.ghost;
      if (view.ghost) {
        poseCar(ghostCar, view.ghost, 0);
        const g = race.ghost.state;
        ghostCar.flame.visible = g.boostTimer > 0 || g.isOverdrive;
      }
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // public API
  // ---------------------------------------------------------------------------------------------------------------
  function clearTrack() {
    disposeCars();
    if (group) scene.remove(group);
    for (const d of disposables) d.dispose();
    disposables.length = 0;
    group = null; obstacleState = null; anchorGroup = null;
  }

  function loadTrack(tr, stageHooks = createStageHooks()) {
    clearTrack();
    track = tr; hooks = stageHooks;
    palette = hooks.theme.palette || THEME_PALETTES[tr.recipe.themeId] || THEME_PALETTES.cyber_grid;
    scene.background = new Color(palette.sky);
    scene.fog = new Fog(palette.fog, 400, 3200);
    hemi.groundColor = new Color(palette.fog);
    group = new Group();
    buildRoad();
    buildPadsAndGaps();
    buildObstacles();
    buildAnchors();
    scene.add(group);
    // Stage hooks: no-ops in Stage 1. A null return keeps the debug mesh.
    const ctx = { track, scene: group, quality: 'debug' };
    hooks.theme.buildEnvironment(ctx);
    hooks.theme.skinRoad({ track, scene: group });
    for (const d of track.obstacles) { const o = hooks.theme.skinObstacle(d, { track, scene: group }); if (o && o instanceof Object3D) group.add(o); }
    for (const a of track.anchors) { const o = hooks.theme.buildAnchor(a, { track, scene: group }); if (o && o instanceof Object3D) group.add(o); }
  }

  /** Shows exactly the obstacles in `defs` (race.obstacles during a race, track.obstacles in the Studio). */
  function setObstacles(defs) {
    if (!obstacleState) return;
    obstacleState.visible = new Set(defs.map((d) => d.id));
    applyVisibility();
    updateDynamic(studioTime);
  }

  function setStudioTime(tau) { studioTime = tau; }

  function update(race, view, dt) {
    void dt;
    updateDynamic(race ? race.time : studioTime);
    updateCars(race, view);
  }

  function setDebugVisible(on) { if (anchorGroup) anchorGroup.visible = !!on; }

  function dispose() {
    clearTrack();
    if (hooks) hooks.theme.dispose();
    track = null;
  }

  /** Free the shared car meshes as well (leaving the page). */
  function disposeAll() {
    dispose();
    if (carParts) { for (const v of Object.values(carParts)) v.dispose(); carParts = null; }
    if (shots) { scene.remove(shots.mesh); shots.mesh.geometry.dispose(); shots.mesh.material.dispose(); shots = null; }
  }

  return { scene, loadTrack, setObstacles, update, setStudioTime, setDebugVisible, dispose, disposeAll, get track() { return track; } };
}
