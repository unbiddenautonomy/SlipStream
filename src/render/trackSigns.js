// src/render/trackSigns.js — turn boards and fork boards (Stage 2, 6.8).
//
// planSigns(track) -> [{ kind: 'turn', t, frame, dir, side, sharp } | { kind: 'fork', t, frame, vertical }]   pure; port of
//   planSigns in reference/worldPlan.mjs
// createTrackSigns({ track, def }) -> { group, stats, setLook(def), update(clock), dispose() }
//
// Two InstancedMeshes with the basis (binormal, normal, -tangent), matrices written once: the boards (one shader draws
// chevrons, fork arrows and the frame from an instanced aSign = (dir, kind, width, height)) and their posts.
import {
  BoxGeometry, DoubleSide, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial, PlaneGeometry, ShaderMaterial,
} from 'three';
import { FRAME_COUNT, createTrackFrame } from '../contracts.js';
import { GLOW, RENDER_ORDER, glowColor, bloomGuard } from './glow.js';

const N = FRAME_COUNT;
export const SIGN = Object.freeze({
  sharpClass: 2,            // a frame is "sharp" when its speedClass is at or below this
  mergeGap: 60,             // metres: two sharp runs of the same direction closer than this are one turn
  minRun: 25,               // metres: shorter runs get no boards
  turnLeads: [140, 100, 60],// metres before the turn entry, as far as the straight before it reaches
  forkLeads: [120, 60],     // metres before the first split frame
});

/**
 * Turn boards and fork boards of one track, ascending in t.
 *   dir   +1 = the turn goes right, -1 = left (sign of curveLat)
 *   side  the road edge the board stands on: the OUTSIDE of the turn, -dir
 *   sharp true when the turn contains a speedClass 1 frame
 */
export function planSigns(track) {
  const F = track.frames, L = track.length, ds = L / N, out = [];
  // 1. maximal cyclic runs of sharp frames
  let start = -1;
  for (let i = 0; i < N && start < 0; i++) if (F[i].speedClass <= SIGN.sharpClass && F[(i + N - 1) % N].speedClass > SIGN.sharpClass) start = i;
  const runs = [];
  if (start >= 0) {
    let i = start;
    do {
      if (F[i].speedClass <= SIGN.sharpClass && F[(i + N - 1) % N].speedClass > SIGN.sharpClass) {
        let len = 0, sum = 0, sharp = false;
        while (len < N && F[(i + len) % N].speedClass <= SIGN.sharpClass) { const f = F[(i + len) % N]; sum += f.curveLat; if (f.speedClass === 1) sharp = true; len++; }
        runs.push({ a: i, len, dir: sum >= 0 ? 1 : -1, sharp });
        i = (i + len) % N;
      } else i = (i + 1) % N;
    } while (i !== start);
  }
  // 2. merge neighbours of the same direction that are closer than mergeGap (in lap order, cyclic)
  let merged = true;
  while (merged && runs.length > 1) {
    merged = false;
    for (let k = 0; k < runs.length; k++) {
      const A = runs[k], B = runs[(k + 1) % runs.length];
      if (A === B) break;
      const gap = ((B.a - (A.a + A.len)) % N + N) % N;
      if (A.dir === B.dir && gap * ds < SIGN.mergeGap) { A.len += gap + B.len; A.sharp = A.sharp || B.sharp; runs.splice((k + 1) % runs.length, 1); merged = true; break; }
    }
  }
  // 3. boards
  for (let k = 0; k < runs.length; k++) {
    const r = runs[k], p = runs[(k + runs.length - 1) % runs.length];
    if (r.len * ds < SIGN.minRun) continue;
    // a board never stands before or inside the corner in front of its own: it would point the wrong way there
    const free = p === r ? L : ((((r.a - (p.a + p.len)) % N) + N) % N) * ds;
    for (const lead of SIGN.turnLeads) {
      if (lead > free) continue;
      const i = ((r.a - Math.round(lead / ds)) % N + N) % N, f = F[i];
      if (f.profileType !== 'open' || !f.hasRails || f.isGap) continue;
      out.push({ kind: 'turn', t: f.t, frame: i, dir: r.dir, side: -r.dir, sharp: r.sharp });
    }
  }
  // 4. fork boards
  for (let i = 0; i < N; i++) {
    if (F[i].profileType !== 'split' || F[(i + N - 1) % N].profileType === 'split') continue;
    let len = 0; while (len < N && F[(i + len) % N].profileType === 'split') len++;
    const vertical = F[(i + (len >> 1)) % N].splitLift > 0.5;
    for (const lead of SIGN.forkLeads) {
      const j = ((i - Math.round(lead / ds)) % N + N) % N, f = F[j];
      if (f.profileType !== 'open' || !f.hasRails || f.isGap) continue;      // its gantry stands on the lips
      out.push({ kind: 'fork', t: f.t, frame: j, vertical });
    }
  }
  return out.sort((p, q) => p.t - q.t);
}

/** The board shader (port of the harness sign material, text for text). */
function boardMaterial(def) {
  const m = new ShaderMaterial({
    uniforms: { uColor: { value: glowColor(def.signColor, 1.0) }, uSharp: { value: glowColor(def.palette.hazardGlow, 1.0) }, uTime: { value: 0 }, uLit: { value: GLOW.signLit }, uDim: { value: GLOW.signDim } }, fog: false, side: DoubleSide,
    vertexShader: /* glsl */`attribute vec4 aSign; varying vec4 vSign; varying vec2 vUv; void main() { vSign = aSign; vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform vec3 uSharp; uniform float uTime; uniform float uLit; uniform float uDim; varying vec4 vSign; varying vec2 vUv;
      // vSign = (direction +1 right / -1 left, kind 0 turn / 1 sharp turn / 2 fork side by side / 3 fork over and under, board width m, board height m)
      float bar(float d, float hw) { return 1.0 - smoothstep(hw, hw + 0.05, abs(d)); }      // "half" is a reserved word in GLSL ES
      void main() {
        if (!gl_FrontFacing) { gl_FragColor = vec4(0.012, 0.014, 0.02, 1.0); return; }
        vec2 p = vec2(vUv.x * vSign.z, (vUv.y - 0.5) * vSign.w);              // metres; p.y from the middle
        int kind = int(vSign.y + 0.5); float lum = 0.0; vec3 hue = kind == 1 ? uSharp : uColor;
        float frame = 1.0 - smoothstep(0.0, 0.05, min(min(p.x, vSign.z - p.x), 0.5 * vSign.w - abs(p.y)) - 0.06);
        if (kind < 2) {
          float x = vSign.x > 0.0 ? p.x : vSign.z - p.x, ay = abs(p.y);        // now the chevrons point toward +x
          for (int k = 0; k < 3; k++) {
            float tip = 1.25 + 1.5 * float(k), on = step(fract(uTime * 1.6 - float(k) / 3.0), 0.5);
            lum = max(lum, bar(x - (tip - 0.9 * ay), 0.17) * step(ay, 0.85) * mix(uDim, uLit, on));
          }
        } else {
          float h = 0.5 * vSign.z, side = p.x < h ? -1.0 : 1.0, q = abs(p.x - h), shape;   // q: metres from the middle of the board
          if (kind == 2) shape = bar(q - (2.1 - 0.9 * abs(p.y)), 0.17) * step(abs(p.y), 0.85);             // < >
          else shape = bar(p.y * -side - (0.5 - 0.9 * abs(q - 1.5)), 0.17) * step(abs(q - 1.5), 0.95);     // ^ on the left, v on the right
          lum = max(shape, bar(q, 0.04)) * mix(uDim, uLit, 0.75 + 0.25 * sin(uTime * 4.0));
        }
        gl_FragColor = vec4(hue * max(lum, frame * uDim) + vec3(0.012, 0.014, 0.02), 1.0);
      }`,
  });
  m.userData.glow = true; return m;
}

/**
 * @param {{track: Object, def: Object}} opts  the TrackDef and the active ThemeDef.
 */
export function createTrackSigns({ track, def }) {
  const group = new Group();
  group.name = 'signs';
  const list = planSigns(track);
  const mat = boardMaterial(def);
  const post = bloomGuard(new MeshStandardMaterial({ color: def.trim.dark, metalness: 0.7, roughness: 0.5 }));
  const boards = new InstancedMesh(new PlaneGeometry(1, 1), mat, Math.max(1, list.length));
  const posts = new InstancedMesh(new BoxGeometry(1, 1, 1), post, Math.max(1, list.length * 3));
  const info = new Float32Array(Math.max(1, list.length) * 4), m = new Matrix4(), f = createTrackFrame();
  let np = 0, turn = 0, sharp = 0, fork = 0;
  let P, B, Nn, Z;
  const set = (mesh, i, x, y, sx, sy, sz) => {
    m.set(B.x * sx, Nn.x * sy, Z[0] * sz, P.x + B.x * x + Nn.x * y,
      B.y * sx, Nn.y * sy, Z[1] * sz, P.y + B.y * x + Nn.y * y,
      B.z * sx, Nn.z * sy, Z[2] * sz, P.z + B.z * x + Nn.z * y,
      0, 0, 0, 1);
    mesh.setMatrixAt(i, m);
  };
  list.forEach((sg, i) => {
    track.getFrameAt(sg.t, f);
    const W = f.width;
    P = f.position; B = f.binormal; Nn = f.normal; Z = [-f.tangent.x, -f.tangent.y, -f.tangent.z];
    if (sg.kind === 'turn') {
      set(boards, i, sg.side * (W / 2 + 3.25), 2.7, 5.0, 2.2, 1); info.set([sg.dir, sg.sharp ? 1 : 0, 5.0, 2.2], i * 4);
      set(posts, np++, sg.side * (W / 2 + 0.6), 2.1, 0.3, 3.4, 0.3);
      turn++; if (sg.sharp) sharp++;
    } else {
      set(boards, i, 0, 7.4, 6.0, 2.2, 1); info.set([0, sg.vertical ? 3 : 2, 6.0, 2.2], i * 4);
      for (let sd = -1; sd <= 1; sd += 2) set(posts, np++, sd * (W / 2 + 0.45), 3.65, 0.5, 8.0, 0.5);
      set(posts, np++, 0, 7.4, W + 1.4, 0.5, 0.5);
      fork++;
    }
  });
  boards.geometry.setAttribute('aSign', new InstancedBufferAttribute(info, 4));
  boards.count = list.length; posts.count = np;
  boards.renderOrder = RENDER_ORDER.signBoard;
  for (const im of [boards, posts]) { im.frustumCulled = false; group.add(im); }

  return {
    group,
    stats: { boards: list.length, turn, sharp, fork, vertical: list.filter((s) => s.kind === 'fork' && s.vertical).length, posts: np },
    /** Restyle for another theme: board colours and the post colour. */
    setLook(nextDef) {
      glowColor(nextDef.signColor, 1.0, mat.uniforms.uColor.value);
      glowColor(nextDef.palette.hazardGlow, 1.0, mat.uniforms.uSharp.value);
      post.color.set(nextDef.trim.dark);
    },
    /** clock: the render clock (the chevrons run). */
    update(clock) { mat.uniforms.uTime.value = clock; },
    dispose() {
      group.removeFromParent();
      for (const im of [boards, posts]) { im.geometry.dispose(); im.dispose(); }
      mat.dispose(); post.dispose();
    },
  };
}
