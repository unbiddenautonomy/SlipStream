// src/render/obstacleSkins.js — the obstacles as instanced parts (Stage 2, 6.6).
//
// createObstacleSkins({ track, def }) -> { group, parts, setObstacles(defs, skip?), update(tau, brokenUntil?, panelsDown?), setLook(def), dispose() }
//
// Five InstancedMeshes: BOX body and PRISM body (lit metal, bloom-guarded), BOX glow and PRISM glow (unlit emitters whose
// level is the instance colour) and the WALL curtain. Every part comes from obstaclePose.obstacleParts, which poses it
// from the engine's blocked intervals, so a skin cannot disagree with a hit test. Obstacle time is the race time.
// A kind whose modelled pieces are loaded (obstacleModels.js) is drawn with them instead of the box bodies; its lights and
// curtains still come from here.
import {
  BoxGeometry, Color, CylinderGeometry, DoubleSide, Group, InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial,
  PlaneGeometry, ShaderMaterial,
} from 'three';
import { createTrackFrame } from '../contracts.js';
import { GEO, ROLE, STRIDE, MAX_PARTS, obstacleParts } from './obstaclePose.js';
import { GLOW, RENDER_ORDER, glowColor, bloomGuard } from './glow.js';
import { createObstacleModels, keepsPart } from './obstacleModels.js';

const CACHE = 13;                                     // per obstacle: P xyz, X xyz, Y xyz, Z xyz, W

/** The energy curtain (port of the harness fieldMaterial, text for text). Instance colour: hue and level; instance scale: metres. */
function fieldMaterial() {
  const m = new ShaderMaterial({
    transparent: true, depthWrite: false, side: DoubleSide, fog: false, uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */`
      varying vec2 vUv; varying vec2 vSize; varying vec3 vCol; varying float vDepth;
      void main() {
        vUv = uv; vCol = instanceColor;
        vSize = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0); vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime; varying vec2 vUv; varying vec2 vSize; varying vec3 vCol; varying float vDepth;
      void main() {
        vec2 mtr = vUv * vSize;
        float edge = min(min(mtr.x, vSize.x - mtr.x), min(mtr.y, vSize.y - mtr.y));
        float rim = 1.0 - smoothstep(0.0, 0.16, edge);
        float scan = 0.5 + 0.5 * sin(mtr.y * 7.0 - uTime * 12.0);
        float a = (0.20 + 0.55 * rim + 0.20 * scan) * smoothstep(1.5, 6.0, vDepth);    // fades out at the eye: a camera that passes through a curtain is not flooded
        gl_FragColor = vec4(vCol * (0.55 + 0.75 * rim + 0.35 * scan), a);
      }`,
  });
  m.userData.glow = true; return m;
}
function glowInstanceMaterial() { const m = new MeshBasicMaterial({ color: 0xffffff }); m.userData.glow = true; return m; }

/**
 * @param {{track: Object, def: Object}} opts  the TrackDef (its obstacles size the pools) and the active ThemeDef.
 */
export function createObstacleSkins({ track, def }) {
  const group = new Group();
  group.name = 'obstacles';
  const cap = Math.max(1, track.obstacles.length) * MAX_PARTS;
  const white = new Color(0xffffff);
  const owned = [];
  const mk = (g, m, order = 0) => {
    const im = new InstancedMesh(g, m, cap);
    im.frustumCulled = false; im.renderOrder = order; im.count = 0;
    group.add(im); owned.push(g);
    return im;
  };
  const body = bloomGuard(new MeshStandardMaterial({ color: def.palette.obstacle, metalness: 0.55, roughness: 0.5 }));
  const glowBox = glowInstanceMaterial(), glowPrism = glowInstanceMaterial(), field = fieldMaterial();
  owned.push(body, glowBox, glowPrism, field);
  // the prism is 8-sided with a corner at 0, 45, 90 ... degrees: one on each side of the x axis, so it is exactly 1 across
  const bodies = [mk(new BoxGeometry(1, 1, 1), body), mk(new CylinderGeometry(0.5, 0.5, 1, 8), body)];
  const glows = [mk(new BoxGeometry(1, 1, 1), glowBox), mk(new CylinderGeometry(0.5, 0.5, 1, 8), glowPrism)];
  const wall = mk(new PlaneGeometry(1, 1), field, RENDER_ORDER.curtain);
  const meshes = [...bodies, ...glows, wall];
  for (const im of [...glows, wall]) im.setColorAt(0, white);   // instanceColor exists before the first compile
  const models = createObstacleModels({ track, def });
  group.add(models.group);
  let skin = def.roadSkin;

  const levels = [];                                  // indexed by ROLE; BODY has none
  function setLevels(d) {
    const p = d.palette;
    levels[ROLE.DANGER] = glowColor(p.hazardGlow, GLOW.danger, levels[ROLE.DANGER]);
    levels[ROLE.MARK] = glowColor(p.obstacle, GLOW.marker, levels[ROLE.MARK]);
    levels[ROLE.WARN] = glowColor(p.hazardGlow, GLOW.telegraph, levels[ROLE.WARN]);
    levels[ROLE.FIELD] = glowColor(p.hazardGlow, GLOW.field, levels[ROLE.FIELD]);
  }
  setLevels(def);

  let shown = [], frames = new Float32Array(0), parts = 0;
  const out = new Float32Array(MAX_PARTS * STRIDE), m = new Matrix4(), f = createTrackFrame();
  const count = [0, 0, 0, 0, 0];                      // body box, body prism, glow box, glow prism, wall

  /** Shows exactly `defs`, except the ids in `skip` (obstacles a theme has skinned itself). Caches the frame of each. */
  function setObstacles(defs, skip) {
    shown = skip && skip.size ? defs.filter((d) => !skip.has(d.id)) : defs.slice();
    frames = new Float32Array(shown.length * CACHE);
    shown.forEach((d, i) => {
      track.getFrameAt(d.t, f);
      const o = i * CACHE;
      frames[o] = f.position.x; frames[o + 1] = f.position.y; frames[o + 2] = f.position.z;
      frames[o + 3] = f.binormal.x; frames[o + 4] = f.binormal.y; frames[o + 5] = f.binormal.z;
      frames[o + 6] = f.normal.x; frames[o + 7] = f.normal.y; frames[o + 8] = f.normal.z;
      frames[o + 9] = -f.tangent.x; frames[o + 10] = -f.tangent.y; frames[o + 11] = -f.tangent.z;
      frames[o + 12] = f.width;
    });
    models.setObstacles(shown, frames);
  }

  /**
   * Poses every shown obstacle at obstacle time `tau` (the race time, or the Studio's). `brokenUntil` is
   * race.brokenUntil and `panelsDown` race.panelsDown: an obstacle with a barricade down at `tau` loses its light curtain,
   * and without its model (the plain boxes) all of it; the modelled barricades go one by one.
   */
  function update(tau, brokenUntil = null, panelsDown = null) {
    count.fill(0);
    parts = 0;
    for (let i = 0; i < shown.length; i++) {
      if (brokenUntil && brokenUntil[shown[i].id] > tau) continue;
      const c = i * CACHE, W = frames[c + 12];
      const px = frames[c], py = frames[c + 1], pz = frames[c + 2];
      const Xx = frames[c + 3], Xy = frames[c + 4], Xz = frames[c + 5];
      const Yx = frames[c + 6], Yy = frames[c + 7], Yz = frames[c + 8];
      const Zx = frames[c + 9], Zy = frames[c + 10], Zz = frames[c + 11];
      const n = obstacleParts(shown[i], W, tau, out), modelled = models.ready(shown[i].kind);
      for (let k = 0; k < n; k++) {
        const o = k * STRIDE, geo = out[o], role = out[o + 1], x = out[o + 2], y = out[o + 3];
        if (modelled && !keepsPart(shown[i].kind, role, skin)) continue;
        const sx = out[o + 4], sy = out[o + 5], sz = out[o + 6];
        const slot = geo === GEO.WALL ? 4 : role === ROLE.BODY ? geo : 2 + geo;
        const mesh = meshes[slot], j = count[slot]++;
        m.set(
          Xx * sx, Yx * sy, Zx * sz, px + Xx * x + Yx * y,
          Xy * sx, Yy * sy, Zy * sz, py + Xy * x + Yy * y,
          Xz * sx, Yz * sy, Zz * sz, pz + Xz * x + Yz * y,
          0, 0, 0, 1);
        mesh.setMatrixAt(j, m);
        if (role !== ROLE.BODY) mesh.setColorAt(j, levels[role]);
      }
      parts += n;
    }
    for (let s = 0; s < 5; s++) {
      const im = meshes[s];
      im.count = count[s];
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    field.uniforms.uTime.value = tau;
    models.update(tau, brokenUntil, panelsDown);
  }

  return {
    group,
    /** The number of parts the last update wrote. */
    get parts() { return parts; },
    setObstacles,
    update,
    /** Restyle for another theme: body colour and the four role levels. No geometry changes. */
    setLook(nextDef) {
      body.color.set(nextDef.palette.obstacle);
      setLevels(nextDef);
      skin = nextDef.roadSkin; models.setLook(nextDef);
    },
    dispose() {
      group.removeFromParent();
      for (const im of meshes) im.dispose();
      for (const o of owned) o.dispose();
      models.dispose();
      owned.length = 0; shown = [];
    },
  };
}
