// src/garage/aeroLab.js — what the aero lab draws (Stage 3 prompt section 6.10).
// What the aero lab draws on top of the studio. Thin moving streamlines around the build, three force
// arrows, and the drift test's thermal picture of the tyres. Every emitter here stays below the bloom threshold (0.85):
// the lab is a measuring instrument, not a light show.
import { BufferGeometry, BufferAttribute, Mesh, Group, ShaderMaterial, MeshBasicMaterial, DoubleSide, CylinderGeometry, ConeGeometry, Vector3, Matrix4, Quaternion } from 'three';
import { glowColor, RENDER_ORDER } from '../render/glow.js';
import { ENV } from './carVisuals.js';
import { FLOW, THERMAL, seeds, silhouette, streamlines, forces, driftTest, stepTemperature } from './aeroFlow.js';

export const LAB = Object.freeze({
  calm: 0xbfe6f2, loaded: 0xffb14a, wake: 0xd9577f, lineLevel: 0.62, lineWidth: 0.016, lineAlpha: 0.85, dashes: 7, dashSpeed: 0.55,
  down: 0x8fd8ee, drag: 0xffb14a, arrowLevel: 0.6, newtonsPerMetre: 12000, arrowGap: 0.06,
  // tyre temperatures: cyan below the working window, nothing (the tyre's own black) inside it, dull red to orange above it
  cold: 0x2fb7d6, warm: 0xb3261a, hot: 0xff7a1a, coldLevel: 0.16, warmLevel: 0.10, hotLevel: 0.72, coldAlpha: 0.75, hotAlpha: 0.88, window: 0.30,
  markLength: 2.6, markStart: 2.3, markRadius: 0.008,
  fade: 6,
  layer: 1,                 // streamlines, arrows and floor marks are on this layer: the garage camera sees it, the floor's mirror pass does not
});

const FLOW_VERT = [
  'attribute vec3 aOther;', 'attribute vec4 aLine;', 'uniform float uWidth;', 'varying vec4 vLine;',
  'void main() {',
  '\tvLine = aLine;',
  '\tvec4 mv = modelViewMatrix * vec4( position, 1.0 );',
  '\tvec3 t = ( modelViewMatrix * vec4( aOther, 1.0 ) ).xyz - mv.xyz;',
  '\tvec3 side = cross( normalize( t + vec3( 0.0, 0.0, 1e-5 ) ), normalize( mv.xyz ) );',
  '\tmv.xyz += normalize( side + vec3( 1e-5, 0.0, 0.0 ) ) * aLine.x * uWidth * 0.5;',
  '\tgl_Position = projectionMatrix * mv;',
  '}'].join('\n');
const FLOW_FRAG = [
  'uniform vec3 uCalm;', 'uniform vec3 uLoaded;', 'uniform vec3 uWake;', 'uniform float uLevel;', 'uniform float uAlpha;', 'uniform float uTime;', 'uniform float uDashes;', 'uniform float uSpeed;', 'varying vec4 vLine;',
  'void main() {',
  '\tfloat u = vLine.y, load = vLine.z;',
  '\tfloat d = fract( u * uDashes - uTime * uSpeed + vLine.w );',
  '\tfloat dash = smoothstep( 0.0, 0.12, d ) * ( 1.0 - smoothstep( 0.45, 0.85, d ) );',
  '\tfloat ends = smoothstep( 0.0, 0.07, u ) * ( 1.0 - smoothstep( 0.84, 1.0, u ) );',
  '\tfloat across = 1.0 - smoothstep( 0.35, 1.0, abs( vLine.x ) );',
  '\tvec3 c = mix( uCalm, uLoaded, smoothstep( 0.0, 0.5, load ) );',
  '\tc = mix( c, uWake, smoothstep( 0.5, 1.0, load ) );',
  '\tgl_FragColor = vec4( c * uLevel, uAlpha * ends * across * ( 0.22 + 0.78 * dash ) );',
  '}'].join('\n');
const HEAT_VERT = 'attribute float aHeat;\nvarying float vHeat;\nvoid main() {\n\tvHeat = aHeat;\n\tgl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );\n}';
const HEAT_FRAG = [
  'uniform vec3 uCold;', 'uniform vec3 uWarm;', 'uniform vec3 uHot;', 'uniform float uTemp;', 'uniform float uShow;', 'uniform vec3 uShape;', 'varying float vHeat;',
  'void main() {',
  '\tfloat k = clamp( ( uTemp - 300.0 ) / 800.0, 0.0, 1.0 ) * vHeat;',
  '\tfloat cold = 1.0 - smoothstep( 0.0, uShape.z, k );',
  '\tfloat hot = smoothstep( uShape.z, uShape.z + 0.32, k );',
  '\tvec3 c = k < uShape.z ? uCold : mix( uWarm, uHot, smoothstep( 0.36, 0.78, k ) );',
  '\tfloat a = max( uShape.x * cold, uShape.y * hot ) * smoothstep( 0.08, 0.6, vHeat );',
  '\tgl_FragColor = vec4( c, uShow * a );',
  '}'].join('\n');
/**
 * The thermal picture of one tyre: a skin just outside the tread and the outer sidewall, with `aHeat` 1 along the middle of the
 * tread, 0.72 at its shoulders and falling to 0.1 down the sidewall. R, W: tyre radius and width; side: +1 right wheel, -1 left.
 */
export function heatSkin(R, W, side, seg = 40) {
  const ring = [[-W / 2, R + 0.016, 0.72], [-W / 4, R + 0.017, 0.93], [0, R + 0.017, 1], [W / 4, R + 0.017, 0.93], [W / 2, R + 0.016, 0.72], [W / 2 + 0.006, R - 0.03, 0.42], [W / 2 + 0.006, R - 0.085, 0.1]];
  const n = ring.length, pos = new Float32Array((seg + 1) * n * 3), heat = new Float32Array((seg + 1) * n), idx = [];
  for (let j = 0; j <= seg; j++) { const a = (j / seg) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a); ring.forEach(([x, r, h], i) => { const k = j * n + i; pos[k * 3] = side * x; pos[k * 3 + 1] = r * c; pos[k * 3 + 2] = r * sn; heat[k] = h; }); }
  for (let j = 0; j < seg; j++) for (let i = 0; i < n - 1; i++) { const a = j * n + i, b = a + n; idx.push(a, b, a + 1, a + 1, b, b + 1); }
  const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(pos, 3)); g.setAttribute('aHeat', new BufferAttribute(heat, 1)); g.setIndex(idx); return g;
}

/**
 * Build the lab's overlay. `stage` is the studio's turntable group (the car's parent).
 * Returns { group, state, setBuild(model, spec, balance), setMode(mode, dir), update(dt, time, yaw), readout(), labels(camera, width, height), dispose() }.
 * Modes: 'off' (showroom), 'tunnel' (streamlines and force arrows), 'drift' (tyre temperatures; the caller yaws and banks the car).
 */
export function createAeroLab({ stage }) {
  const group = new Group(); stage.add(group);
  const N = seeds().length, P = FLOW.points, V = N * P * 2;
  // streamlines: one mesh, two vertices per point
  const geo = new BufferGeometry(), pos = new Float32Array(V * 3), other = new Float32Array(V * 3), line = new Float32Array(V * 4), index = new Uint32Array(N * (P - 1) * 6);
  for (let l = 0, q = 0; l < N; l++) for (let i = 0; i < P - 1; i++) { const a = (l * P + i) * 2; index[q++] = a; index[q++] = a + 1; index[q++] = a + 2; index[q++] = a + 1; index[q++] = a + 3; index[q++] = a + 2; }
  geo.setAttribute('position', new BufferAttribute(pos, 3)); geo.setAttribute('aOther', new BufferAttribute(other, 3)); geo.setAttribute('aLine', new BufferAttribute(line, 4)); geo.setIndex(new BufferAttribute(index, 1));
  // ordinary alpha blending, not additive: a line can then never lift a bright body panel over the bloom threshold
  const flowMat = new ShaderMaterial({ vertexShader: FLOW_VERT, fragmentShader: FLOW_FRAG, transparent: true, depthWrite: false, side: DoubleSide,
    uniforms: { uCalm: { value: glowColor(LAB.calm, 1) }, uLoaded: { value: glowColor(LAB.loaded, 1) }, uWake: { value: glowColor(LAB.wake, 1) }, uLevel: { value: LAB.lineLevel }, uAlpha: { value: 0 }, uTime: { value: 0 }, uDashes: { value: LAB.dashes }, uSpeed: { value: LAB.dashSpeed }, uWidth: { value: LAB.lineWidth } } });
  flowMat.userData.glow = true;
  const flow = new Mesh(geo, flowMat); flow.frustumCulled = false; flow.renderOrder = RENDER_ORDER.effect; flow.position.y = 0.35; flow.visible = false; flow.layers.set(LAB.layer); group.add(flow);
  // force arrows: unit shaft along +Y and a head, scaled per force
  const shaftGeo = new CylinderGeometry(0.011, 0.011, 1, 10).translate(0, 0.5, 0), headGeo = new ConeGeometry(0.045, 0.14, 14).translate(0, -0.07, 0);
  const arrowMat = (hex) => { const m = new MeshBasicMaterial({ color: glowColor(hex, LAB.arrowLevel), transparent: true, opacity: 0 }); m.userData.glow = true; return m; };
  const downMat = arrowMat(LAB.down), dragMat = arrowMat(LAB.drag);
  const arrow = (mat) => { const g = new Group(), shaft = new Mesh(shaftGeo, mat), head = new Mesh(headGeo, mat); shaft.layers.set(LAB.layer); head.layers.set(LAB.layer); g.add(shaft, head); g.visible = false; group.add(g); return { g, shaft, head, tip: new Vector3(), text: '' }; };
  const arrows = { front: arrow(downMat), rear: arrow(downMat), drag: arrow(dragMat) }, ARROW_IDS = ['front', 'rear', 'drag'];
  const _q = new Quaternion(), _up = new Vector3(0, 1, 0), _d = new Vector3(), _down = new Vector3(0, -1, 0), _back = new Vector3(0, 0, 1);
  /** Place an arrow whose TIP is at `tip`, pointing along the unit vector `dir`, `len` metres long. */
  function place(a, tip, dir, len) {
    a.tip.copy(tip); _q.setFromUnitVectors(_up, _d.copy(dir)); a.g.quaternion.copy(_q); a.g.position.copy(tip).addScaledVector(dir, -len);
    a.shaft.scale.set(1, Math.max(0.01, len - 0.13), 1); a.head.position.set(0, len, 0);
  }
  // the drift test's two floor marks: where the car is going (fixed) and where it is pointing (turns with the car)
  const markGeo = new CylinderGeometry(LAB.markRadius, LAB.markRadius, 1, 6).rotateX(Math.PI / 2).translate(0, 0, -0.5), markMat = (hex, level) => { const m = new MeshBasicMaterial({ color: glowColor(hex, level), transparent: true, opacity: 0 }); m.userData.glow = true; return m; };
  const headingMat = markMat(LAB.loaded, LAB.arrowLevel), travelMat = markMat(LAB.calm, LAB.arrowLevel), travelPivot = new Group();
  const heading = new Mesh(markGeo, headingMat), travel = new Mesh(markGeo, travelMat); heading.scale.z = travel.scale.z = LAB.markLength; heading.position.set(0, 0.012, -LAB.markStart); travel.position.set(0, 0.012, -LAB.markStart);
  heading.layers.set(LAB.layer); travel.layers.set(LAB.layer); heading.visible = travel.visible = false;
  travelPivot.add(travel); group.add(heading, travelPivot);
  // tyre heat skins, one per wheel. The meshes and their geometries are made for a build; the four materials live as long as the
  // lab, so that their shader program is compiled once and not again for every build that is shown in the drift test.
  const heat = [], heatGeos = [];
  const heatUniforms = () => ({ uCold: { value: glowColor(LAB.cold, LAB.coldLevel) }, uWarm: { value: glowColor(LAB.warm, LAB.warmLevel) }, uHot: { value: glowColor(LAB.hot, LAB.hotLevel) }, uShape: { value: new Vector3(LAB.coldAlpha, LAB.hotAlpha, LAB.window) }, uTemp: { value: THERMAL.ambient }, uShow: { value: 0 } });
  const state = { mode: 'off', dir: 1, flow: 0, arrows: 0, heat: 0, marks: 0, model: null, spec: null, forces: null, test: null, temp: [THERMAL.ambient, THERMAL.ambient], sil: null, stale: false };
  const _m = new Matrix4(), _inv = new Matrix4(), _v = new Vector3();

  const heatMats = [0, 1, 2, 3].map(() => { const m = new ShaderMaterial({ vertexShader: HEAT_VERT, fragmentShader: HEAT_FRAG, uniforms: heatUniforms(), transparent: true, depthWrite: false, side: DoubleSide }); m.userData.glow = true; return m; });
  const dropHeat = () => { for (const h of heat) h.removeFromParent(); for (const g of heatGeos) g.dispose(); heat.length = 0; heatGeos.length = 0; };
  /**
   * A new build is on the turntable. The numbers (forces, drift test) are ready at once; the picture (silhouette, streamlines,
   * arrows, tyre skins) is rebuilt by update() the first time a lab mode needs it, so swapping parts in the showroom costs nothing.
   * balance: the share of the downforce on the front axle (AERO_BALANCE of the aero kit).
   */
  function setBuild(model, spec, balance = 0.45) {
    state.model = model; state.spec = spec; state.forces = forces(spec, balance); state.test = driftTest(spec); state.stale = true;
    dropHeat();                                                               // the old skins hang on the old car's wheels
  }
  function refresh() {
    const model = state.model, spec = state.spec; state.stale = false;
    // the car's silhouette, from every lit mesh of the model in car space
    model.root.updateWorldMatrix(true, true); _inv.copy(model.root.matrixWorld).invert();
    const meshes = [];
    model.root.traverse((o) => {
      if (!o.isMesh || o.material.userData.glow) return;
      const src = o.geometry.attributes.position, out = new Float32Array(src.count * 3); _m.multiplyMatrices(_inv, o.matrixWorld);
      for (let i = 0; i < src.count; i++) { _v.fromBufferAttribute(src, i).applyMatrix4(_m); out[i * 3] = _v.x; out[i * 3 + 1] = _v.y; out[i * 3 + 2] = _v.z; }
      meshes.push({ position: out, index: o.geometry.index ? o.geometry.index.array : null });
    });
    const sil = state.sil = silhouette(meshes), s = streamlines(sil, spec);
    for (let l = 0; l < N; l++) for (let i = 0; i < P; i++) {
      const k = (l * P + i) * 3, j = i < P - 1 ? k + 3 : k - 3, sgn = i < P - 1 ? 1 : -1;
      for (let e = 0; e < 2; e++) {
        const v = (l * P + i) * 2 + e;
        pos[v * 3] = s.position[k]; pos[v * 3 + 1] = s.position[k + 1]; pos[v * 3 + 2] = s.position[k + 2];
        // the neighbour the ribbon turns toward: the next point, or for the last point the previous one mirrored
        other[v * 3] = s.position[k] + sgn * (s.position[j] - s.position[k]); other[v * 3 + 1] = s.position[k + 1] + sgn * (s.position[j + 1] - s.position[k + 1]); other[v * 3 + 2] = s.position[k + 2] + sgn * (s.position[j + 2] - s.position[k + 2]);
        line[v * 4] = e ? 1 : -1; line[v * 4 + 1] = i / (P - 1); line[v * 4 + 2] = s.load[l * P + i]; line[v * 4 + 3] = s.phase[l];
      }
    }
    geo.attributes.position.needsUpdate = true; geo.attributes.aOther.needsUpdate = true; geo.attributes.aLine.needsUpdate = true;
    // arrows: downforce onto the body above each axle, drag behind the tail
    const F = state.forces, dz = (FLOW.z1 - FLOW.z0) / FLOW.slices, topAt = (z) => sil.top[Math.min(FLOW.slices - 1, Math.max(0, Math.floor((z - FLOW.z0) / dz)))];
    const kN = (n) => (n / 1000).toFixed(1) + ' kN';
    place(arrows.front, _v.set(0, topAt(ENV.axleFront) + LAB.arrowGap, ENV.axleFront), _down, F.front / LAB.newtonsPerMetre); arrows.front.text = 'Front ' + kN(F.front);
    place(arrows.rear, _v.set(0, topAt(ENV.axleRear) + LAB.arrowGap, ENV.axleRear), _down, F.rear / LAB.newtonsPerMetre); arrows.rear.text = 'Rear ' + kN(F.rear);
    const len = F.drag / LAB.newtonsPerMetre; place(arrows.drag, _v.set(0, 0.55, sil.zTail + 0.2 + len), _back, len); arrows.drag.text = 'Drag ' + kN(F.drag);
    // tyre skins
    dropHeat();
    model.wheels.forEach((w, i) => {
      const c = model.corners[i], g = heatSkin(c.R, c.W, c.side); heatGeos.push(g);
      const m = new Mesh(g, heatMats[i]); m.renderOrder = RENDER_ORDER.curtain; m.visible = false; w.add(m); heat.push(m);
    });
  }
  /** mode: 'off' | 'tunnel' | 'drift'. `dir` is the drift's side (+1 = the tail steps out to the left, the car turns right). */
  function setMode(mode, dir = 1) { state.mode = mode; state.dir = dir; }
  const damp = (cur, target, dt) => cur + (target - cur) * (1 - Math.exp(-LAB.fade * dt));
  /**
   * dt, time: seconds. `yaw` is how far the caller has turned the car out of its direction of travel (radians, the turntable's
   * extra angle in the drift test); by default the full slip angle of the test.
   */
  function update(dt, time, yaw) {
    if (state.stale && state.model && state.mode !== 'off') refresh();
    state.flow = damp(state.flow, state.mode === 'tunnel' ? 1 : 0, dt); state.arrows = damp(state.arrows, state.mode === 'tunnel' ? 1 : 0, dt);
    flowMat.uniforms.uAlpha.value = LAB.lineAlpha * state.flow; flowMat.uniforms.uTime.value = time; flow.visible = state.flow > 0.01;
    downMat.opacity = dragMat.opacity = state.arrows; for (const id of ARROW_IDS) arrows[id].g.visible = state.arrows > 0.01;
    if (!state.test) return;
    const on = state.mode === 'drift';
    state.temp[0] = stepTemperature(state.temp[0], on ? state.test.front : THERMAL.ambient, dt); state.temp[1] = stepTemperature(state.temp[1], on ? state.test.rear : THERMAL.ambient, dt);
    state.heat = damp(state.heat, on ? 1 : 0, dt);
    for (let i = 0; i < heat.length; i++) { const h = heat[i]; h.material.uniforms.uTemp.value = state.temp[i < 2 ? 0 : 1]; h.material.uniforms.uShow.value = state.heat; h.visible = state.heat > 0.01; }
    state.marks = damp(state.marks, on ? 1 : 0, dt); headingMat.opacity = travelMat.opacity = state.marks; heading.visible = travel.visible = state.marks > 0.01;
    travelPivot.rotation.y = -(yaw ?? state.dir * state.test.slip);          // the car is yawed out of its path: this mark stays on the path
  }
  /** Numbers for the garage screen (newtons, m/s, radians, kelvin), or null before the first build. */
  const out = { speed: 0, testSpeed: THERMAL.speed, front: 0, rear: 0, drag: 0, efficiency: 0, slip: 0, power: 0, frontTemp: 0, rearTemp: 0, frontTarget: 0, rearTarget: 0 };
  /** The lab's numbers in one reused record, or null before the first build. */
  function readout() {
    const F = state.forces, T = state.test;
    if (!F) return null;
    out.speed = F.speed; out.front = F.front; out.rear = F.rear; out.drag = F.drag; out.efficiency = F.efficiency;
    out.slip = T.slip; out.power = T.power; out.frontTemp = state.temp[0]; out.rearTemp = state.temp[1]; out.frontTarget = T.front; out.rearTarget = T.rear;
    return out;
  }
  // labels: the three arrows, and the two floor marks of the drift test. The records are reused: nothing is allocated per frame.
  const labelList = [...ARROW_IDS, 'heading', 'travel'].map((id) => ({ id, text: id === 'heading' ? 'Heading' : id === 'travel' ? 'Travel' : '', x: 0, y: 0, visible: false }));
  /** Screen positions of the labels in CSS pixels of a width x height viewport: [{ id, text, x, y, visible }] (the same array every call). */
  function labels(camera, width, height) {
    for (const l of labelList) {
      const a = arrows[l.id];
      if (a) { _v.copy(a.g.position); group.localToWorld(_v); l.text = a.text; l.visible = state.arrows > 0.5 && !state.stale; }
      else { _v.set(0, 0.012, -(LAB.markStart + 0.72 * LAB.markLength)); (l.id === 'travel' ? travelPivot : group).localToWorld(_v); l.visible = state.marks > 0.5; }
      _v.project(camera); l.x = (_v.x * 0.5 + 0.5) * width; l.y = (-_v.y * 0.5 + 0.5) * height; if (_v.z >= 1) l.visible = false;
    }
    return labelList;
  }
  return { group, state, setBuild, setMode, update, readout, labels,
    dispose() { dropHeat(); for (const m of heatMats) m.dispose(); geo.dispose(); flowMat.dispose(); shaftGeo.dispose(); headGeo.dispose(); downMat.dispose(); dragMat.dispose(); markGeo.dispose(); headingMat.dispose(); travelMat.dispose(); stage.remove(group); } };
}
