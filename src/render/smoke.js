// src/render/smoke.js — soft puffs of smoke and dust that face the camera (contact pass).
//
// createSmoke({ parent, def, count }) -> { puff(p, v, up, look), setLook(def), update(dt), clear(), active, dispose() }
//   puff   one puff at p with velocity v; it slows down in the air, drifts along `up`, grows and thins out.
//          look = { size: [from, to] metres, life: seconds, alpha, shade, drag? }   shade: 1 light dust, 0.3 dark smoke;
//          drag 1/s: how fast the air stops it
//
// One instanced quad with a round noise in its shader: no texture, no light, one draw call. The theme's sky and sun give the
// brightness, held below the bloom threshold, so smoke is dim at night and bright in the desert. A full pool takes the oldest puff.
import { Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, PlaneGeometry, ShaderMaterial, Vector3 } from 'three';
import { RENDER_ORDER, luminance } from './glow.js';

export const SMOKE = Object.freeze({ count: 96, drag: 1.6, rise: 1.1, light: [0.3, 0.5], sky: 0.25, sun: 0.1, near: [0.8, 3] });

/** The light on a puff of a theme: its sky and its sun, between a floor (night) and a cap under the bloom threshold. */
export function smokeLight(def, out = new Color()) {
  const sun = new Color(def.sunColor).multiplyScalar(def.sunI * SMOKE.sun);
  out.set(def.hemiSky).multiplyScalar(def.hemiI * SMOKE.sky).add(sun);
  const l = luminance(out), k = Math.min(SMOKE.light[1], Math.max(SMOKE.light[0], l)) / Math.max(l, 1e-4);
  return out.multiplyScalar(k);
}

export function createSmoke({ parent, def, count = SMOKE.count }) {
  const geo = new PlaneGeometry(1, 1), look = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
  look.setUsage(DynamicDrawUsage); geo.setAttribute('aLook', look);
  const mat = new ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uLight: { value: smokeLight(def) } },
    vertexShader: /* glsl */`
      attribute vec4 aLook; varying vec2 vUv; varying vec3 vLook;
      void main() {
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float c = cos(aLook.w), s = sin(aLook.w);
        mv.xy += mat2(c, s, -s, c) * position.xy * aLook.x;
        mv.y += 0.35 * aLook.x;                      // it stands on the road and swells upward: the road would cut its lower half off straight
        vUv = position.xy * 2.0; vLook = vec3(aLook.y * smoothstep(${SMOKE.near[0].toFixed(1)}, ${SMOKE.near[1].toFixed(1)}, -mv.z), aLook.z, aLook.w);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uLight; varying vec2 vUv; varying vec3 vLook;
      void main() {
        float r = length(vUv), a = vUv.x * 2.3 + vLook.z * 3.0, b = vUv.y * 2.6 - vLook.z * 2.0;
        float lumps = 0.5 + 0.25 * sin(a + 1.7 * sin(b)) + 0.25 * sin(b * 1.6 + 1.3 * sin(a * 1.4));
        float body = 1.0 - smoothstep(0.1 + 0.4 * lumps, 1.0, r); body *= body;
        gl_FragColor = vec4(uLight * vLook.y * (0.8 + 0.35 * lumps), vLook.x * body);
      }`,
  });
  const mesh = new InstancedMesh(geo, mat, count);
  mesh.name = 'smoke'; mesh.frustumCulled = false; mesh.renderOrder = RENDER_ORDER.effect; mesh.count = 0;
  parent.add(mesh);
  const pos = new Float32Array(count * 3), vel = new Float32Array(count * 3), lift = new Float32Array(count * 3);
  const from = new Float32Array(count), to = new Float32Array(count), age = new Float32Array(count), life = new Float32Array(count);
  const alpha = new Float32Array(count), shade = new Float32Array(count), drag = new Float32Array(count), turn = new Float32Array(count);
  const m = new Matrix4(), P = new Vector3();
  let next = 0, born = 0;
  return {
    get active() { return mesh.count; },
    puff(p, v, up, o) {
      const i = next, k = i * 3; next = (next + 1) % count;
      pos[k] = p.x; pos[k + 1] = p.y; pos[k + 2] = p.z; vel[k] = v.x; vel[k + 1] = v.y; vel[k + 2] = v.z;
      lift[k] = up.x * SMOKE.rise; lift[k + 1] = up.y * SMOKE.rise; lift[k + 2] = up.z * SMOKE.rise;
      from[i] = o.size[0]; to[i] = o.size[1]; life[i] = o.life; age[i] = 0; alpha[i] = o.alpha; shade[i] = o.shade; drag[i] = o.drag ?? SMOKE.drag; turn[i] = (born++ * 2.4) % 6.283;
    },
    setLook(d) { smokeLight(d, mat.uniforms.uLight.value); },
    update(dt) {
      const a = look.array;
      let n = 0;
      for (let i = 0; i < count; i++) {
        if (!(age[i] < life[i])) continue;
        age[i] += dt;
        const u = age[i] / life[i], k = i * 3, slow = Math.exp(-drag[i] * dt);
        if (u >= 1) continue;
        for (let c = 0; c < 3; c++) { vel[k + c] *= slow; pos[k + c] += (vel[k + c] + lift[k + c]) * dt; }
        mesh.setMatrixAt(n, m.makeTranslation(P.fromArray(pos, k)));
        a[n * 4] = from[i] + (to[i] - from[i]) * Math.sqrt(u); a[n * 4 + 1] = alpha[i] * (1 - u) * Math.min(1, 12 * u); a[n * 4 + 2] = shade[i]; a[n * 4 + 3] = turn[i];
        n++;
      }
      mesh.count = n; mesh.instanceMatrix.needsUpdate = true; look.needsUpdate = true;
    },
    clear() { life.fill(0); mesh.count = 0; },
    dispose() { mesh.removeFromParent(); mesh.dispose(); geo.dispose(); mat.dispose(); },
  };
}
