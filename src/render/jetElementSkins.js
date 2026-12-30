// src/render/jetElementSkins.js — what a jet flies through, drawn (Stage 4 prompt 8.5): the gates of the route (eight-sided
// frames, twice the size of a ring and in their own colour), rings, the four aerial hazards with their gate posts and deck markings, and the corridor cues (grids near a bound, the funnel before a tunnel mouth).
//
// createJetElementSkins({ track, def, quality })
//   -> { group, setRace(elements, corridor), update(race, view, dt), onEvent(e), setLook(def), hitParts, dispose() }
//
// Everything is placed with the plain frame (world = P + x B + y N) and built once per race in setRace: InstancedMeshes
// of a few unit shapes, posed per instance. Every hazard is a physical object whose blocking parts match its blocked box
// (aerialBox) exactly, and has a red outline, because it stands where the jets fly (engine/jetPacing.js); the gate posts and
// masts stand outside the side walls, where no jet can fly. Only the lines of gates, rings and outlines give light, and the
// grids are faint. update allocates nothing.
import {
  BoxGeometry, CircleGeometry, Color, DoubleSide, DynamicDrawUsage, BufferAttribute, BufferGeometry, Group, InstancedMesh,
  LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, TorusGeometry, Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createTrackFrame } from '../contracts.js';
import { JE, aerialBox } from '../engine/jetElements.js';
import { GATE } from '../engine/jetGates.js';
import { TUNING } from '../engine/tuning.js';
import { GLOW, RENDER_ORDER, glowColor, bloomGuard } from './glow.js';

const J = TUNING.jet, PROUD = 0.5;        // m an outline is deeper than what it is drawn on, so that it shows from far away
export const SKIN = Object.freeze({
  gateTube: 0.55, gateLine: 0.2, gateColor: 0xffd24a,         // m; the same colour in every theme and on the HUD's marker (ui.css)
  ringTube: 0.3, ringLine: 0.1, ringPulse: 0.25, ringPulseScale: 0.12, discOpacity: 0.06,
  dangerLine: 0.4, dangerColor: 0xff4a2e,                     // m; the outline of everything in the air that can be hit, the same in every theme
  outside: J.SIDE_MARGIN + 0.5,           // masts and gate posts: beyond the side wall, where no jet can be
  post: 0.5, postAbove: 4, cable: 0.06, cell: 3, edgeBar: 0.2, depth: 0.25,
  drones: 9, droneStep: 5, droneY0: 4, sheetOpacity: 0.3,
  slabDepth: 1.5, slabTumble: 2 * Math.PI / 180, slabRate: 0.15,
  shutterDepth: 0.8, stripe: 0.3, ticks: [JE.SHUTTER_MID - JE.SHUTTER_AMP, JE.SHUTTER_MID + JE.SHUTTER_AMP],
  markLength: 1.2, markLift: 0.03,
  grid: Object.freeze({ cell: 6, ahead: 60, near: 8, near0: 0.25, outside: 0.6, color: 0xcfd8e3, segments: 512 }),
  funnelBack: 400,
});
const BOX = [0, 0, 0, 0];
const PART = Object.freeze({ CABLE: 0, BAR: 1, POST: 2, SHEET: 3, SLAB: 4, SHUTTER: 5, STRIPE: 6, DRONE: 7, MARK: 8, TICK: 9 });

/** World-space hazard stripes (amber and black, 0.6 m period) on a bloom-guarded standard material. */
function stripeMaterial() {
  const m = new MeshStandardMaterial({ color: 0xffffff, metalness: 0.2, roughness: 0.6 });
  bloomGuard(m); const guard = m.onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    guard(shader, renderer);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vStripeW;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n\tvStripeW = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xyz;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vStripeW;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb *= step( 0.5, fract( ( vStripeW.x + vStripeW.y + vStripeW.z ) / 0.6 ) ) > 0.5 ? vec3( 0.78, 0.52, 0.06 ) : vec3( 0.025 );');
  };
  m.customProgramCacheKey = () => 'jetStripe';
  return m;
}

export function createJetElementSkins({ track, def, quality = 'MEDIUM' }) {
  const group = new Group(); group.name = 'jetElements';
  const low = quality === 'LOW', fr = createTrackFrame(), m = new Matrix4(), P = new Vector3(), col = new Color();
  // unit shapes and materials, made once
  const ringSeg = low ? 32 : 48;
  const strut = (a) => new BoxGeometry(0.22, 0.9, 0.22).translate(0, JE.RING_RADIUS + SKIN.ringTube + 0.4, 0).rotateZ(a);
  const ringParts = [new TorusGeometry(JE.RING_RADIUS, SKIN.ringTube, 8, ringSeg), ...[0, 1, 2, 3].map((k) => strut(Math.PI / 4 + (k * Math.PI) / 2))];
  for (const g of ringParts) { g.deleteAttribute('uv'); }
  const geo = {
    ring: mergeGeometries(ringParts),
    line: new TorusGeometry(JE.RING_RADIUS - SKIN.ringTube, SKIN.ringLine, 4, ringSeg * 2),
    disc: new CircleGeometry(JE.RING_RADIUS - SKIN.ringTube, ringSeg),
    box: new BoxGeometry(1, 1, 1),
    drone: (() => { const parts = [new BoxGeometry(0.9, 0.3, 0.9), ...[[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([a, b]) => new TorusGeometry(0.2, 0.025, 4, 12).rotateX(Math.PI / 2).translate(0.42 * a, 0.12, 0.42 * b))]; for (const g of parts) g.deleteAttribute('uv'); const g = mergeGeometries(parts); for (const p of parts) p.dispose(); return g; })(),
  };
  for (const g of ringParts) g.dispose();
  // a gate: eight straight sides, their inner faces GATE.RADIUS from the centre, one of them flat on top
  const octagon = (r, tube, sides) => new TorusGeometry(r / Math.cos(Math.PI / 8), tube, sides, 8).rotateZ(Math.PI / 8);
  geo.gate = octagon(GATE.RADIUS + SKIN.gateTube, SKIN.gateTube, 6);
  geo.gateLine = octagon(GATE.RADIUS, SKIN.gateLine, 4);
  const mat = {
    metal: bloomGuard(new MeshStandardMaterial({ color: 0x9aa1aa, metalness: 0.85, roughness: 0.32 })),
    dark: bloomGuard(new MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.6, roughness: 0.5 })),
    slab: bloomGuard(new MeshStandardMaterial({ color: 0x6f675c, metalness: 0.45, roughness: 0.8 })),
    sheet: bloomGuard(new MeshStandardMaterial({ color: 0xc8705c, metalness: 0.1, roughness: 0.6, transparent: true, opacity: SKIN.sheetOpacity, depthWrite: false, side: DoubleSide })),
    stripe: stripeMaterial(),
    line: new MeshBasicMaterial({ color: 0xffffff }), gateLine: new MeshBasicMaterial({ color: 0xffffff }), danger: new MeshBasicMaterial({ color: 0xffffff }),
    disc: new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: SKIN.discOpacity, depthWrite: false, side: DoubleSide }),
  };
  mat.line.userData.glow = true; mat.gateLine.userData.glow = true; mat.danger.userData.glow = true; glowColor(SKIN.dangerColor, GLOW.gate, mat.danger.color); mat.disc.userData.glow = true;
  let palette = def.palette;
  const disc = new Mesh(geo.disc, mat.disc); disc.visible = false; disc.matrixAutoUpdate = false; disc.renderOrder = RENDER_ORDER.curtain; group.add(disc);

  // corridor cues: three grids (ceiling, left, right) rewritten each frame from preallocated buffers
  const G = SKIN.grid;
  const grids = [0, 1, 2].map(() => {
    const g = new BufferGeometry(), a = new BufferAttribute(new Float32Array(G.segments * 6), 3); a.setUsage(DynamicDrawUsage); g.setAttribute('position', a); g.setDrawRange(0, 0);
    const lm = new LineBasicMaterial({ color: G.color, transparent: true, opacity: 0, depthWrite: false }); lm.userData.glow = true;
    const ls = new LineSegments(g, lm); ls.frustumCulled = false; ls.visible = false; group.add(ls); return ls;
  });

  let race = null;                                    // { elements, corridor, meshes, ... } of the race shown
  const hitParts = [];                                // { hazard, part, mesh, index }: the parts that are the blocked volume

  /** Instance matrix in the plain frame of frame `fr`: a box centred at (x, y, z) in (B, N, T), scaled (sx, sy, sz), turned by a about B. */
  function placeAt(mesh, i, x, y, z, sx, sy, sz, a = 0) {
    const B = fr.binormal, N = fr.normal, T = fr.tangent, c = Math.cos(a), s = Math.sin(a);
    // the local Y and Z axes turned about the local X (B) axis by a
    const yx = N.x * c + T.x * s, yy = N.y * c + T.y * s, yz = N.z * c + T.z * s, zx = T.x * c - N.x * s, zy = T.y * c - N.y * s, zz = T.z * c - N.z * s;
    P.copy(fr.position).addScaledVector(B, x).addScaledVector(N, y).addScaledVector(T, z);
    m.set(B.x * sx, yx * sy, zx * sz, P.x, B.y * sx, yy * sy, zy * sz, P.y, B.z * sx, yz * sy, zz * sz, P.z, 0, 0, 0, 1);
    if (i < 0) { mesh.matrix.copy(m); mesh.matrixWorldNeedsUpdate = true; } else mesh.setMatrixAt(i, m);
  }

  function clearRace() {
    if (!race) return;
    for (const im of race.meshes) { im.removeFromParent(); im.dispose(); }
    if (race.funnel) { race.funnel.removeFromParent(); race.funnel.geometry.dispose(); race.funnel.material.dispose(); }
    race = null; hitParts.length = 0; disc.visible = false;
    for (const g of grids) g.visible = false;
  }

  /** Plan-time layout: count the instances each part needs, make the meshes, pose the fixed parts. */
  function setRace(elements, corridor) {
    clearRace();
    if (!elements || !corridor) return;
    const N = track.frames.length, cnt = new Array(10).fill(0), hz = elements.hazards;
    const outlines = hz.reduce((a, h) => a + (h.kind === 'sky_net' ? 1 : h.kind === 'debris_block' ? 4 : 2), 0);
    const top = (i) => corridor.yh[i] + (J.HARD_UP - J.Y_MAX);
    const netCables = (i, h) => { const w = 2 * (corridor.xs[i] + SKIN.outside); return Math.ceil(w / SKIN.cell) + 1 + Math.max(1, Math.ceil((top(i) - h.y) / SKIN.cell)); };
    for (const h of hz) {
      const i = Math.round(h.t * N) % N;
      cnt[PART.POST] += 2; cnt[PART.MARK] += 1;
      if (h.kind === 'sky_net') { cnt[PART.CABLE] += netCables(i, h); cnt[PART.BAR] += 1; }
      else if (h.kind === 'drone_curtain') { cnt[PART.SHEET] += 1; cnt[PART.DRONE] += SKIN.drones; }
      else if (h.kind === 'debris_block') cnt[PART.SLAB] += 1;
      else { cnt[PART.SHUTTER] += 1; cnt[PART.STRIPE] += 2; cnt[PART.TICK] += 4; }
    }
    const mk = (g, mt, n, order) => { const im = new InstancedMesh(g, mt, Math.max(1, n)); im.count = n; im.frustumCulled = false; if (order !== undefined) im.renderOrder = order; group.add(im); return im; };
    const im = {
      ring: mk(geo.ring, mat.metal, elements.rings.length), line: mk(geo.line, mat.line, elements.rings.length),
      gate: mk(geo.gate, mat.dark, elements.gates.length), gateLine: mk(geo.gateLine, mat.gateLine, elements.gates.length),
      cable: mk(geo.box, mat.dark, cnt[PART.CABLE]), bar: mk(geo.box, mat.stripe, cnt[PART.BAR]), post: mk(geo.box, mat.metal, cnt[PART.POST]),
      sheet: mk(geo.box, mat.sheet, cnt[PART.SHEET], RENDER_ORDER.curtain), slab: mk(geo.box, mat.slab, cnt[PART.SLAB]),
      shutter: mk(geo.box, mat.dark, cnt[PART.SHUTTER]), stripe: mk(geo.box, mat.stripe, cnt[PART.STRIPE]), drone: mk(geo.drone, mat.dark, cnt[PART.DRONE]),
      mark: mk(geo.box, mat.stripe, cnt[PART.MARK], RENDER_ORDER.paint), tick: mk(geo.box, mat.stripe, cnt[PART.TICK]),
      danger: mk(geo.box, mat.danger, outlines),
    };
    const n = { cable: 0, bar: 0, post: 0, sheet: 0, slab: 0, shutter: 0, stripe: 0, drone: 0, mark: 0, tick: 0, danger: 0 };
    const E = SKIN.dangerLine;
    const moving = [];
    // rings: a torus facing along the track
    elements.rings.forEach((r, k) => { track.getFrameAt(r.t, fr); placeAt(im.ring, k, r.x, r.y, 0, 1, 1, 1); placeAt(im.line, k, r.x, r.y, 0, 1, 1, 1); });
    elements.gates.forEach((g, k) => { track.getFrameAt(g.t, fr); const s = g.r / GATE.RADIUS; placeAt(im.gate, k, g.x, g.y, 0, s, s, 1); placeAt(im.gateLine, k, g.x, g.y, 0, s, s, 1); });
    // hazards
    for (const h of hz) {
      const i = Math.round(h.t * N) % N, xs = corridor.xs[i], yT = top(i), out = xs + SKIN.outside, W = track.frames[i].width;
      track.getFrameAt(i / N, fr);
      for (const sd of [-1, 1]) placeAt(im.post, n.post++, sd * (out + SKIN.post / 2), (corridor.yh[i] + SKIN.postAbove) / 2, 0, SKIN.post, corridor.yh[i] + SKIN.postAbove, SKIN.post);
      placeAt(im.mark, n.mark++, 0, SKIN.markLift, 0, W, 0.02, SKIN.markLength);
      if (h.kind === 'sky_net') {
        // the lower edge is a striped bar exactly at the cut height; cables up to the hard ceiling, mast to mast
        hitParts.push({ hazard: h, part: 'bar', mesh: im.bar, index: n.bar });
        placeAt(im.bar, n.bar++, 0, h.y + SKIN.edgeBar / 2, 0, 2 * out, SKIN.edgeBar, SKIN.edgeBar);
        placeAt(im.danger, n.danger++, 0, h.y + SKIN.edgeBar + E / 2, 0, 2 * out, E, E);
        const nv = Math.ceil((2 * out) / SKIN.cell) + 1, nh = Math.max(1, Math.ceil((yT - h.y) / SKIN.cell));
        for (let k = 0; k < nv; k++) { const x = -out + Math.min(2 * out, k * SKIN.cell); hitParts.push({ hazard: h, part: 'cable', mesh: im.cable, index: n.cable }); placeAt(im.cable, n.cable++, x, (h.y + yT) / 2, 0, SKIN.cable, yT - h.y, SKIN.cable); }
        for (let k = 1; k <= nh; k++) { const y = Math.min(yT, h.y + k * SKIN.cell) - SKIN.cable / 2; hitParts.push({ hazard: h, part: 'cable', mesh: im.cable, index: n.cable }); placeAt(im.cable, n.cable++, 0, y, 0, 2 * out, SKIN.cable, SKIN.cable); }
      } else if (h.kind === 'drone_curtain') {
        const c = h.lane * JE.CURTAIN_AT * xs, hw = JE.CURTAIN_HALF * xs;
        hitParts.push({ hazard: h, part: 'sheet', mesh: im.sheet, index: n.sheet });
        placeAt(im.sheet, n.sheet++, c, yT / 2, 0, 2 * hw, yT, 0.05);
        for (const sd of [-1, 1]) placeAt(im.danger, n.danger++, c + sd * (hw - E / 2), yT / 2, 0, E, yT, E);
        for (let k = 0; k < SKIN.drones; k++) placeAt(im.drone, n.drone++, c, Math.min(yT - 1, SKIN.droneY0 + k * SKIN.droneStep), 0, 1, 1, 1);
      } else if (h.kind === 'debris_block') {
        hitParts.push({ hazard: h, part: 'slab', mesh: im.slab, index: n.slab });
        moving.push({ kind: 'slab', h, i, index: n.slab++ });
        const c = h.lane * JE.CURTAIN_AT * xs, hw = JE.BLOCK_HALF_U * xs, hh = JE.BLOCK_HALF_Y;
        for (const sd of [-1, 1]) { placeAt(im.danger, n.danger++, c + sd * (hw - E / 2), h.y, 0, E, 2 * hh, SKIN.slabDepth + PROUD); placeAt(im.danger, n.danger++, c, h.y + sd * (hh - E / 2), 0, 2 * hw, E, SKIN.slabDepth + PROUD); }
      } else {
        hitParts.push({ hazard: h, part: 'shutter', mesh: im.shutter, index: n.shutter });
        moving.push({ kind: 'shutter', h, i, index: n.shutter++, stripe: n.stripe, danger: n.danger }); n.stripe += 2; n.danger += 2;
        for (const sd of [-1, 1]) for (const y of SKIN.ticks) placeAt(im.tick, n.tick++, sd * (out - 0.05), y, 0, 0.9, 0.12, 0.9);
      }
    }
    // the funnel before each tunnel mouth: four edge lines over the run where the corridor narrows toward the tube
    const fpos = [];
    const edge = (a, b) => {
      for (const [sx, top] of [[-1, 0], [1, 0], [-1, 1], [1, 1]]) for (let f = a; f < b; f += 2) {
        for (const g of [f, Math.min(b, f + 2)]) { track.getFrameAt(((g % N) + N) % N / N, fr); const gi = ((g % N) + N) % N; P.copy(fr.position).addScaledVector(fr.binormal, sx * corridor.xs[gi]).addScaledVector(fr.normal, top ? corridor.yh[gi] : J.Y_MIN); fpos.push(P.x, P.y, P.z); }
      }
    };
    for (let i = 0; i < N; i++) {
      if (!corridor.tube[i] || corridor.tube[(i + N - 1) % N]) continue;
      let a = i, steps = 0; const maxSteps = Math.round(SKIN.funnelBack / (track.length / N));
      while (steps < maxSteps) { const p = ((a - 1) % N + N) % N, q = ((a % N) + N) % N; if (corridor.xs[p] > corridor.xs[q] + 1e-6 || corridor.yh[p] > corridor.yh[q] + 1e-6) { a--; steps++; } else break; }
      if (steps > 2) edge(a, i);
    }
    let funnel = null;
    if (fpos.length) {
      const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(fpos), 3));
      const lm = new LineBasicMaterial({ color: G.color, transparent: true, opacity: 0.35, depthWrite: false }); lm.userData.glow = true;
      funnel = new LineSegments(g, lm); funnel.frustumCulled = false; group.add(funnel);
    }
    for (const k of Object.keys(im)) im[k].instanceMatrix.needsUpdate = true;
    const pulse = new Float32Array(elements.rings.length);
    race = { elements, corridor, im, meshes: Object.values(im), moving, funnel, pulse, nextRing: -1, nextGate: -1 };
    setLevels();
    updateMoving(0);
  }

  function setLevels() {
    if (!race) return;
    const { im, elements } = race;
    // the next ring glows, the rest of its line half as much
    const line = race.nextRing >= 0 ? elements.rings[race.nextRing].line : -1;
    for (let k = 0; k < elements.rings.length; k++) {
      const level = k === race.nextRing ? GLOW.padFar : elements.rings[k].line === line ? GLOW.padFar / 2 : GLOW.padNear;
      im.line.setColorAt(k, glowColor(palette.boostPad, level, col));
    }
    if (im.line.instanceColor) im.line.instanceColor.needsUpdate = true;
    // the next gate glows, the one after it half as much, the rest are only lit
    const M = elements.gates.length;
    for (let k = 0; k < M; k++) im.gateLine.setColorAt(k, glowColor(SKIN.gateColor, k === race.nextGate ? GLOW.gateNext : race.nextGate >= 0 && k === (race.nextGate + 1) % M ? GLOW.gateNext / 2 : GLOW.gate, col));
    if (im.gateLine.instanceColor) im.gateLine.instanceColor.needsUpdate = true;
    glowColor(palette.boostPad, 1, mat.disc.color);
  }

  /** Pose the moving parts at race time `time`. */
  function updateMoving(time) {
    if (!race) return;
    const { im, corridor, moving } = race, N = track.frames.length, box = BOX;
    for (const mv of moving) {
      const h = mv.h, xs = corridor.xs[mv.i], out = xs + SKIN.outside;
      track.getFrameAt(mv.i / N, fr);
      aerialBox(h, xs, time, box);
      if (mv.kind === 'slab') {
        // a slow tumble about the lateral axis, scaled so that the turned slab never leaves its box
        const a = SKIN.slabTumble * Math.sin(2 * Math.PI * SKIN.slabRate * time + h.id), hgt = box[3] - box[2];
        const k = Math.min(1, (hgt - SKIN.slabDepth * Math.abs(Math.sin(a))) / (hgt * Math.cos(a)));
        placeAt(im.slab, mv.index, (box[0] + box[1]) / 2, (box[2] + box[3]) / 2, 0, box[1] - box[0], hgt * k, SKIN.slabDepth, a);
      } else {
        const y = (box[2] + box[3]) / 2, hgt = box[3] - box[2];
        placeAt(im.shutter, mv.index, 0, y, 0, 2 * out, hgt, SKIN.shutterDepth);
        placeAt(im.stripe, mv.stripe, 0, box[3] - SKIN.stripe / 2, 0, 2 * out + 0.02, SKIN.stripe, SKIN.shutterDepth + 0.02);
        for (const sd of [0, 1]) placeAt(im.danger, mv.danger + sd, 0, sd ? box[3] - SKIN.stripe - SKIN.dangerLine / 2 : box[2] + SKIN.stripe + SKIN.dangerLine / 2, 0, 2 * out, SKIN.dangerLine, SKIN.shutterDepth + PROUD);
        placeAt(im.stripe, mv.stripe + 1, 0, box[2] + SKIN.stripe / 2, 0, 2 * out + 0.02, SKIN.stripe, SKIN.shutterDepth + 0.02);
      }
    }
    im.slab.instanceMatrix.needsUpdate = true; im.shutter.instanceMatrix.needsUpdate = true; im.stripe.instanceMatrix.needsUpdate = true; im.danger.instanceMatrix.needsUpdate = true;
  }

  /** The player's next gate and next ring (the walk over the planes starts at the engine's cursor of the air). */
  function findNext(r) {
    const a = r.aux && r.aux[0], el = race.elements;
    if (!a || !a.jet) return;
    if (a.jet.nextGateK !== race.nextGate) { race.nextGate = a.jet.nextGateK; setLevels(); }
    if (!el.planes.length) return;
    let k = a.jet.nextPlaneK, first = -1;
    for (let n = 0; n < el.planes.length && k >= 0; n++) {
      const p = el.planes[k];
      if (p.ring) { first = p.ring.id; break; }
      k = (k + 1) % el.planes.length;
    }
    if (first !== race.nextRing) { race.nextRing = first; setLevels(); }
  }

  let gArr = null, gV = 0;
  /** One grid vertex at arc position s, plain-frame (x, y). Pairs make segments; a full buffer drops the rest. */
  function put(s, x, y) {
    if (gV + 3 > gArr.length) return;
    const L = track.length;
    track.getFrameAt((((s % L) + L) % L) / L, fr); P.copy(fr.position).addScaledVector(fr.binormal, x).addScaledVector(fr.normal, y);
    gArr[gV++] = P.x; gArr[gV++] = P.y; gArr[gV++] = P.z;
  }
  function updateGrids(view) {
    const p = view && view.player, c = race.corridor, tk = view && view.corridor;
    if (!p || !p.jet || !tk) { for (const g of grids) g.visible = false; return; }
    const N = track.frames.length, L = track.length, i0 = Math.floor(p.t * N) % N;
    const dist = [c.yh[i0] - p.y, p.x + c.xs[i0], c.xs[i0] - p.x];      // ceiling, left, right
    for (let w = 0; w < 3; w++) {
      const ls = grids[w], d = dist[w];
      if (d >= G.near) { ls.visible = false; continue; }
      ls.visible = true; ls.material.opacity = d < 0 ? G.outside : G.near0 * (1 - d / G.near);
      gArr = ls.geometry.attributes.position.array; gV = 0;
      const s0 = Math.ceil((p.t * L) / G.cell) * G.cell, steps = Math.round(G.ahead / G.cell);
      for (let k = 0; k < steps; k++) {
        const sa = s0 + k * G.cell, sb = sa + G.cell, ia = Math.floor((((sa % L) + L) % L) / L * N) % N, ib = Math.floor((((sb % L) + L) % L) / L * N) % N;
        if (w === 0) {
          // ceiling: lines along the track every cell across, and one across at each step
          for (let x = -Math.floor(c.xs[ia] / G.cell) * G.cell; x <= c.xs[ia] + 1e-9; x += G.cell) { put(sa, x, c.yh[ia]); put(sb, x, c.yh[ib]); }
          put(sa, -c.xs[ia], c.yh[ia]); put(sa, c.xs[ia], c.yh[ia]);
        } else {
          const sx = w === 1 ? -1 : 1;
          for (let y = J.Y_MIN; y <= c.yh[ia] + 1e-9; y += G.cell) { put(sa, sx * c.xs[ia], y); put(sb, sx * c.xs[ib], y); }
          put(sa, sx * c.xs[ia], J.Y_MIN); put(sa, sx * c.xs[ia], c.yh[ia]);
        }
      }
      ls.geometry.setDrawRange(0, Math.floor(gV / 6) * 2); ls.geometry.attributes.position.needsUpdate = true;
    }
  }

  return {
    group,
    /** The parts that are the blocked volume of each hazard (tests, art check). */
    hitParts,
    /** The plan and the corridor of a jet race (race.jetElements, race.tk.jet), or null to clear. */
    setRace,
    update(r, view, dt) {
      if (!race) return;
      updateMoving(r ? r.time : 0);
      if (r && r.aux) findNext(r);
      // rings just taken pulse once
      const { im, pulse, elements } = race; let moved = false;
      for (let k = 0; k < pulse.length; k++) {
        if (pulse[k] <= 0) continue;
        pulse[k] = Math.max(0, pulse[k] - dt);
        const u = 1 - pulse[k] / SKIN.ringPulse, s = 1 + SKIN.ringPulseScale * Math.sin(Math.PI * u), ring = elements.rings[k];
        track.getFrameAt(ring.t, fr); placeAt(im.ring, k, ring.x, ring.y, 0, s, s, 1); placeAt(im.line, k, ring.x, ring.y, 0, s, s, 1); moved = true;
      }
      if (moved) { im.ring.instanceMatrix.needsUpdate = true; im.line.instanceMatrix.needsUpdate = true; }
      // a faint disc across the next ring
      if (race.nextRing >= 0) { const ring = elements.rings[race.nextRing]; track.getFrameAt(ring.t, fr); placeAt(disc, -1, ring.x, ring.y, 0, 1, 1, 1); disc.visible = true; }
      else disc.visible = false;
      updateGrids(view);
    },
    onEvent(e) { if (race && e.type === 'ring' && e.racerId === 0 && e.value >= 0 && e.value < race.pulse.length) race.pulse[e.value] = SKIN.ringPulse; },
    setLook(nextDef) { palette = nextDef.palette; setLevels(); },
    /** The InstancedMeshes of the race shown, by part (tests, art check). */
    get meshes() { return race ? race.im : null; },
    get counts() { return race ? { gates: race.im.gate.count, rings: race.im.ring.count, hazards: race.elements.hazards.length, parts: race.meshes.reduce((a, m) => a + m.count, 0) } : null; },
    dispose() {
      clearRace();
      group.removeFromParent();
      for (const g of Object.values(geo)) g.dispose();
      for (const mm of Object.values(mat)) mm.dispose();
      for (const g of grids) { g.geometry.dispose(); g.material.dispose(); }
    },
  };
}
