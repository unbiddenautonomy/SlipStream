// src/render/cockpitVisor.js — the first-person frame: struts, cowl, a HUD band that lags the car, and the lock marker
//
// CAR_VISOR, JET_VISOR, createCockpitVisor({ camera, scene, layout }) ->
//   { group, lock, setLayout(layout), setVisible(on), setLook(def), setReducedMotion(on), update(race, view, dt, target, targetMatrix), dispose() }
//
// `group` hangs on the camera (camera space: x right, y up, -z ahead, metres; nothing closer than 0.35 m to the eye),
// the lock marker stands in the scene. Every size and position comes from `layout`, so Stage 4 can pass a jet canopy;
// nothing here assumes a car. The band's canvas is redrawn at most 15 times a second and only when what it shows changed.
// Nothing in update allocates (the canvas text on a redraw aside).
import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, DoubleSide, Group, LinearFilter,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Quaternion, SRGBColorSpace, ShaderMaterial, Vector3,
} from 'three';
import { createTrackFrame } from '../contracts.js';
import { GLOW, RENDER_ORDER, glowColor, bloomGuard } from './glow.js';

export const CAR_VISOR = Object.freeze({
  struts: Object.freeze([
    Object.freeze({ a: Object.freeze([-0.95, -0.50, -0.85]), b: Object.freeze([-0.70, 0.62, -0.70]), t: 0.07 }),   // left A-pillar
    Object.freeze({ a: Object.freeze([0.95, -0.50, -0.85]), b: Object.freeze([0.70, 0.62, -0.70]), t: 0.07 }),     // right A-pillar
    Object.freeze({ a: Object.freeze([-0.70, 0.62, -0.70]), b: Object.freeze([0.70, 0.62, -0.70]), t: 0.06 }),     // header bar
  ]),
  cowl: Object.freeze({ center: Object.freeze([0, -0.64, -0.80]), size: Object.freeze([2.6, 0.28, 0.30]) }),     // dash top at y = -0.50
  band: Object.freeze({ radius: 0.82, halfAngleDeg: 36, height: 0.20, y: -0.36, segments: 32 }),                  // concave toward the eye
  canvas: Object.freeze([1024, 200]),
  lag: Object.freeze({ omega: 12.5, gain: 0.0016, max: 0.06, accelMax: 40 }),
  lock: Object.freeze({ size: 0.07 }),                                                                            // fraction of its distance
});

/** The fighter canopy (Stage 4 prompt 8.3): two canopy rails and a bow frame, the nose's anti-glare panel, a lower band. */
export const JET_VISOR = Object.freeze({
  struts: Object.freeze([
    Object.freeze({ a: Object.freeze([-0.62, -0.42, -0.95]), b: Object.freeze([-0.30, 0.50, -1.45]), t: 0.05 }),   // left canopy rail
    Object.freeze({ a: Object.freeze([0.62, -0.42, -0.95]), b: Object.freeze([0.30, 0.50, -1.45]), t: 0.05 }),     // right canopy rail
    Object.freeze({ a: Object.freeze([-0.30, 0.50, -1.45]), b: Object.freeze([0.30, 0.50, -1.45]), t: 0.045 }),    // bow frame
  ]),
  cowl: Object.freeze({ center: Object.freeze([0, -0.58, -0.95]), size: Object.freeze([1.5, 0.22, 0.40]) }),
  band: Object.freeze({ radius: 0.80, halfAngleDeg: 30, height: 0.16, y: -0.34, segments: 32 }),
  canvas: Object.freeze([1024, 160]),
  lag: Object.freeze({ omega: 12.5, gain: 0.0016, max: 0.05, accelMax: 40 }),
  lock: Object.freeze({ size: 0.07 }),
});

const REDRAW_HZ = 15, LOCK_PAD = 1.32;                 // the marker quad is 1.32 x its nominal size so turning brackets never clip
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
const WEAPON_LABEL = Object.freeze({ PLASMA_BOLT: 'BOLT', SEEKER_MISSILE: 'SEEKER', SHOCK_MINE: 'MINE', AEGIS_SHIELD: 'AEGIS' });
const WEAPON_CODE = Object.freeze({ PLASMA_BOLT: 1, SEEKER_MISSILE: 2, SHOCK_MINE: 3, AEGIS_SHIELD: 4 });
const clampAbs = (v, m) => (v > m ? m : v < -m ? -m : v);

/** The HUD strip built by hand: columns along the arc, two rows; uv runs left to right as seen from the eye. */
function bandGeometry(R, band) {
  const cols = band.segments + 1, half = (band.halfAngleDeg * Math.PI) / 180;
  const pos = new Float32Array(cols * 2 * 3), uv = new Float32Array(cols * 2 * 2), index = [];
  for (let c = 0; c < cols; c++) {
    const u = c / band.segments, a = -half + 2 * half * u;
    for (let r = 0; r < 2; r++) {
      const v = c * 2 + r;
      pos[v * 3] = R * Math.sin(a); pos[v * 3 + 1] = (r ? 0.5 : -0.5) * band.height; pos[v * 3 + 2] = -R * Math.cos(a);
      uv[v * 2] = u; uv[v * 2 + 1] = r;
    }
    if (c < band.segments) { const a0 = c * 2; index.push(a0, a0 + 2, a0 + 1, a0 + 1, a0 + 2, a0 + 3); }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3)); g.setAttribute('uv', new BufferAttribute(uv, 2)); g.setIndex(index);
  return g;
}

const backMaterial = () => new ShaderMaterial({
  transparent: true, depthTest: false, depthWrite: false, side: DoubleSide,
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `varying vec2 vUv;
void main() {
  float a = 0.35 * smoothstep(0.0, 0.08, min(vUv.x, 1.0 - vUv.x)) * smoothstep(0.0, 0.25, min(vUv.y, 1.0 - vUv.y));
  gl_FragColor = vec4(0.0, 0.0, 0.0, a);
}`,
});

const lockMaterial = (size) => {
  const m = new ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    uniforms: { uSize: { value: size * LOCK_PAD }, uKind: { value: 1 }, uAngle: { value: 0 }, uColor: { value: new Color(1, 1, 1) } },
    vertexShader: `uniform float uSize; varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  mv.xy += position.xy * uSize * -mv.z;
  gl_Position = projectionMatrix * mv;
}`,
    fragmentShader: `uniform float uKind; uniform float uAngle; uniform vec3 uColor; varying vec2 vUv;
void main() {
  vec2 p = (vUv * 2.0 - 1.0) * ${LOCK_PAD.toFixed(2)};
  float a = 0.0;
  if (uKind < 1.5) {
    float c = cos(uAngle), s = sin(uAngle);
    vec2 q = abs(vec2(c * p.x - s * p.y, s * p.x + c * p.y));
    a = (abs(max(q.x, q.y) - 0.85) < 0.07 && min(q.x, q.y) > 0.45) ? 1.0 : 0.0;
  } else {
    float d = abs(p.x) + abs(p.y);
    a = abs(d - 0.8) < 0.07 ? 1.0 : (d < 0.8 ? 0.5 : 0.0);
  }
  if (a <= 0.0) discard;
  gl_FragColor = vec4(uColor * a, a);
}`,
  });
  m.userData.glow = true;
  return m;
};

export function createCockpitVisor({ camera, scene, layout: layout0 = CAR_VISOR }) {
  let layout = layout0;
  const group = new Group();
  group.name = 'cockpitVisor';
  group.visible = false;
  camera.add(group);

  // ---- struts and cowl: unit boxes scaled and turned to their segment, fixed to the camera
  const box = new BoxGeometry(1, 1, 1);
  const frameMat = bloomGuard(new MeshStandardMaterial({ color: 0x222222, metalness: 0.7, roughness: 0.5 }));
  const Z = new Vector3(0, 0, 1), A = new Vector3(), B = new Vector3(), q = new Quaternion();
  const struts = [], cowl = new Mesh(box, frameMat);
  group.add(cowl);
  /** Struts and cowl of the current layout (the struts are made again; three small boxes). */
  function buildFrame() {
    for (const m of struts) m.removeFromParent();
    struts.length = 0;
    for (const s of layout.struts) {
      A.fromArray(s.a); B.fromArray(s.b);
      const m = new Mesh(box, frameMat);
      m.position.copy(A).add(B).multiplyScalar(0.5);
      const len = B.sub(A).length();
      m.quaternion.copy(q.setFromUnitVectors(Z, B.normalize()));
      m.scale.set(s.t, s.t, len);
      group.add(m); struts.push(m);
    }
    cowl.position.fromArray(layout.cowl.center); cowl.scale.fromArray(layout.cowl.size);
  }
  buildFrame();

  // ---- the HUD band on a spring
  const bandGroup = new Group();
  bandGroup.position.set(0, 0, 0);
  group.add(bandGroup);
  let backGeo = bandGeometry(layout.band.radius + 0.01, layout.band), hudGeo = bandGeometry(layout.band.radius, layout.band);
  const backMat = backMaterial();
  const back = new Mesh(backGeo, backMat);
  back.position.y = layout.band.y; back.renderOrder = RENDER_ORDER.visorBack; back.frustumCulled = false;
  let [CW, CH] = layout.canvas;
  const canvas = document.createElement('canvas');
  canvas.width = CW; canvas.height = CH;
  const ctx = canvas.getContext('2d');
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace; tex.generateMipmaps = false; tex.minFilter = LinearFilter;
  const hudMat = new MeshBasicMaterial({ map: tex, color: 0xffffff, transparent: true, blending: AdditiveBlending, depthTest: false, depthWrite: false, side: DoubleSide });
  hudMat.userData.glow = true;
  const hud = new Mesh(hudGeo, hudMat);
  hud.position.y = layout.band.y; hud.renderOrder = RENDER_ORDER.visorHud; hud.frustumCulled = false;
  bandGroup.add(back, hud);

  // ---- lock marker (in the scene)
  const lockGeo = new PlaneGeometry(1, 1), lockMat = lockMaterial(layout.lock.size);
  const lock = new Mesh(lockGeo, lockMat);
  lock.frustumCulled = false; lock.renderOrder = RENDER_ORDER.lockMark; lock.visible = false;
  scene.add(lock);

  // ---- state
  let visible = false, reduced = false, def = null, clock = 0, sinceDraw = Infinity, limpShown = false;
  const hudColor = new Color(), limpColor = new Color();
  const sig = new Float64Array(12).fill(NaN), next = new Float64Array(12);
  const fr = createTrackFrame();
  const pos = new Vector3(), vel = new Vector3(), tgt = new Vector3();
  let lastRace = null, timePrev = 0, speedPrev = 0, vxPrev = 0, aLong = 0, aLat = 0, aVert = 0;

  function resetLag() { aLong = aLat = aVert = 0; pos.set(0, 0, 0); vel.set(0, 0, 0); bandGroup.position.set(0, 0, 0); }

  // ---------------------------------------------------------------------------------------------------- canvas
  function draw(me, race, target, pulse, flash) {
    ctx.clearRect(0, 0, CW, CH);
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const capMax = (race.config && race.config.playerSpec && race.config.playerSpec.capacitorMax) || 100;
    // left third: the Capacitor
    const cx = CW / 6, cy = CH * 0.78, r = CH * 0.56;
    if (me.isLimpMode) {
      ctx.fillStyle = '#ffffff'; ctx.font = `700 34px ${FONT}`; ctx.fillText('SYSTEM LIMP', cx, CH * 0.45);
      ctx.font = `700 52px ${FONT}`; ctx.fillText(me.limpTimer.toFixed(1), cx, CH * 0.8);
    } else {
      const f = Math.max(0, Math.min(1, me.capacitor / capMax));
      ctx.lineCap = 'round'; ctx.lineWidth = 16;
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.beginPath(); ctx.arc(cx, cy, r, Math.PI, 2 * Math.PI); ctx.stroke();
      if (f > 0 && flash) {
        ctx.strokeStyle = `rgba(255,255,255,${(0.65 + 0.35 * pulse).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(cx, cy, r, Math.PI, Math.PI + Math.PI * f); ctx.stroke();
      }
      ctx.fillStyle = flash ? '#ffffff' : 'rgba(255,255,255,0.35)'; ctx.font = `700 54px ${FONT}`;
      ctx.fillText(String(Math.round(me.capacitor)), cx, cy - 6);
    }
    // centre: speed
    ctx.fillStyle = '#ffffff'; ctx.font = `800 112px ${FONT}`;
    ctx.fillText(String(Math.round(me.speed * 3.6)), CW / 2, CH * 0.66);
    ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.font = `600 28px ${FONT}`;
    ctx.fillText('KM/H', CW / 2, CH * 0.88);
    // right third: Flow, pips, bar; the held weapon under it
    const x0 = CW * (2 / 3) + 24, x1 = CW - 40;
    ctx.textAlign = 'left'; ctx.fillStyle = '#ffffff'; ctx.font = `800 46px ${FONT}`;
    ctx.fillText(`×${me.flowMultiplier}`, x0, CH * 0.3);
    for (let k = 0; k < 5; k++) {
      ctx.beginPath(); ctx.arc(x0 + 110 + k * 28, CH * 0.24, 9, 0, 2 * Math.PI);
      if (k < me.flowMultiplier) { ctx.fillStyle = '#ffffff'; ctx.fill(); } else { ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 3; ctx.stroke(); }
    }
    ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.fillRect(x0, CH * 0.4, x1 - x0, 10);
    ctx.fillStyle = '#ffffff'; ctx.fillRect(x0, CH * 0.4, (x1 - x0) * Math.max(0, Math.min(1, me.flowProgress)), 10);
    const label = me.aegisTimer > 0 ? `AEGIS ${me.aegisTimer.toFixed(1)}` : me.heldWeapon ? WEAPON_LABEL[me.heldWeapon] || '' : '';
    if (label) {
      let tx = x0;
      if (target && target.id >= 0) {
        const dy = CH * 0.74, s = 13;
        ctx.beginPath(); ctx.moveTo(x0 + s, dy - s); ctx.lineTo(x0 + 2 * s, dy); ctx.lineTo(x0 + s, dy + s); ctx.lineTo(x0, dy); ctx.closePath();
        ctx.fillStyle = '#ffffff'; ctx.fill();
        tx = x0 + 2 * s + 14;
      }
      ctx.fillStyle = '#ffffff'; ctx.font = `700 40px ${FONT}`; ctx.fillText(label, tx, CH * 0.82);
    }
    tex.needsUpdate = true;
  }

  function applyColors(limp) {
    hudMat.color.copy(limp ? limpColor : hudColor);
    limpShown = limp;
  }

  return {
    group,
    lock,
    /** Switch to another layout (CAR_VISOR, JET_VISOR): the struts, cowl, band and canvas follow; nothing else is made again. */
    setLayout(next) {
      if (!next || next === layout) return;
      layout = next;
      buildFrame();
      backGeo.dispose(); hudGeo.dispose();
      backGeo = bandGeometry(layout.band.radius + 0.01, layout.band); hudGeo = bandGeometry(layout.band.radius, layout.band);
      back.geometry = backGeo; hud.geometry = hudGeo;
      back.position.y = layout.band.y; hud.position.y = layout.band.y;
      [CW, CH] = layout.canvas;
      if (canvas.width !== CW || canvas.height !== CH) { tex.dispose(); canvas.width = CW; canvas.height = CH; }
      lockMat.uniforms.uSize.value = layout.lock.size * LOCK_PAD;
      resetLag(); sinceDraw = Infinity; sig.fill(NaN);
    },
    get layout() { return layout; },
    setVisible(on) {
      visible = !!on;
      group.visible = visible;
      if (!visible) lock.visible = false;
      sinceDraw = Infinity; sig.fill(NaN);
    },
    setLook(d) {
      def = d;
      frameMat.color.set(def.trim.dark);
      glowColor(def.palette.rail, GLOW.visorHud, hudColor);
      glowColor(def.palette.hazardGlow, GLOW.visorHud, limpColor);
      glowColor(def.palette.weaponPad, GLOW.lockMark, lockMat.uniforms.uColor.value);
      applyColors(limpShown);
    },
    setReducedMotion(on) { reduced = !!on; },
    /** target: the record pickTarget filled; targetMatrix: ships.getMatrix(target.id) or null. */
    update(race, view, dt, target, targetMatrix) {
      clock += dt;
      const me = race && race.racers ? race.racers[0] : null;
      if (!visible || !me) { lock.visible = false; return; }

      // ---- G-force lag: the band hangs on a critically damped spring
      if (race !== lastRace) { lastRace = race; timePrev = race.time; speedPrev = me.speed; vxPrev = me.vx; resetLag(); }
      const dT = race.time - timePrev;
      if (me.respawnTimer > 0) { aLong = aLat = aVert = 0; }
      else if (dT > 0 && dT <= 0.25) {
        race.track.getFrameAt(me.t, fr);
        const L = layout.lag;
        aLong = clampAbs((me.speed - speedPrev) / dT, L.accelMax);
        aLat = clampAbs(me.speed * me.speed * fr.curveLat + (me.vx - vxPrev) / dT, L.accelMax);
        aVert = clampAbs(me.speed * me.speed * fr.curveVert, L.accelMax);
      }
      if (dT !== 0) { timePrev = race.time; speedPrev = me.speed; vxPrev = me.vx; }
      const L = layout.lag, gain = L.gain * (reduced ? 0.25 : 1);
      tgt.set(-gain * aLat, -gain * aVert, gain * aLong);
      const tl = tgt.length();
      if (tl > L.max) tgt.multiplyScalar(L.max / tl);
      const h = Math.min(dt, 1 / 30), w = L.omega;
      vel.x += (w * w * (tgt.x - pos.x) - 2 * w * vel.x) * h;
      vel.y += (w * w * (tgt.y - pos.y) - 2 * w * vel.y) * h;
      vel.z += (w * w * (tgt.z - pos.z) - 2 * w * vel.z) * h;
      pos.x += vel.x * h; pos.y += vel.y * h; pos.z += vel.z * h;
      bandGroup.position.copy(pos);

      // ---- band canvas: at most 15 redraws a second, only on change
      sinceDraw += dt;
      if (me.isLimpMode !== limpShown) applyColors(me.isLimpMode);
      const pulse = me.isOverdrive ? 0.5 + 0.5 * Math.cos(clock * 2 * Math.PI * 2) : 1;
      const flash = me.isLimpMode || me.capacitor >= 15 || Math.floor(clock * 6) % 2 === 0;
      next[0] = Math.round(me.capacitor); next[1] = Math.round(me.speed * 3.6); next[2] = me.flowMultiplier;
      next[3] = Math.round(me.flowProgress * 100); next[4] = me.heldWeapon ? WEAPON_CODE[me.heldWeapon] || 9 : 0;
      next[5] = me.aegisTimer > 0 ? Math.round(me.aegisTimer * 10) : -1; next[6] = target && target.id >= 0 ? 1 : 0;
      next[7] = me.isLimpMode ? Math.round(me.limpTimer * 10) : -1; next[8] = Math.round(pulse * 8); next[9] = flash ? 1 : 0;
      if (sinceDraw >= 1 / REDRAW_HZ) {
        let changed = false;
        for (let i = 0; i < 10; i++) if (next[i] !== sig[i]) { changed = true; sig[i] = next[i]; }
        if (changed) { draw(me, race, target, pulse, flash); sinceDraw = 0; }
      }

      // ---- lock marker
      if (!target || target.id < 0 || !targetMatrix) { lock.visible = false; return; }
      const e = targetMatrix.elements;
      const ul = Math.hypot(e[4], e[5], e[6]) || 1;
      lock.position.set(e[12] + (0.6 * e[4]) / ul, e[13] + (0.6 * e[5]) / ul, e[14] + (0.6 * e[6]) / ul);
      lockMat.uniforms.uKind.value = target.kind === 2 ? 2 : 1;
      lockMat.uniforms.uAngle.value = (clock * 1.5) % (2 * Math.PI);
      lock.visible = true;
    },
    dispose() {
      group.removeFromParent(); lock.removeFromParent();
      box.dispose(); frameMat.dispose();
      backGeo.dispose(); hudGeo.dispose(); backMat.dispose(); hudMat.dispose(); tex.dispose();
      lockGeo.dispose(); lockMat.dispose();
    },
  };
}
