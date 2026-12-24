// src/themes/skyShader.js — the shared sky shader of the four themes (Stage 2, 6.10). Port of SKY_VERT, SKY_FRAG and
// skyMaterial of reference/web/themes.js, text for text. Below the horizon is darker than above in every mode, and every
// mode but the cyber grid adds a cloud floor in perspective: the first answer to "which way is down" (section 7, R1).
import { ShaderMaterial, BackSide, Color } from 'three';

// The dome is centred on the eye whatever the camera's position: only the rotation of the view matrix is applied.
// So the mesh never has to be moved, and it works unchanged for the six cameras of the environment capture.
export const SKY_VERT = /* glsl */`
  varying vec3 vDir;
  void main() { vDir = position; gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); }`;

export const SKY_FRAG = /* glsl */`
  uniform vec3 uZenith; uniform vec3 uNadir; uniform vec3 uHorizon; uniform vec3 uFloor; uniform vec3 uAccent; uniform vec3 uAccent2; uniform vec3 uFeature; uniform vec3 uSun; uniform float uTime;
  varying vec3 vDir;
  float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float vnoise(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
  float stars(vec3 d, float density) {
    vec3 p = d * 190.0, i = floor(p), f = fract(p) - 0.5; float h = hash13(i);
    float s = step(1.0 - density, h) * (1.0 - smoothstep(0.0, 0.26, length(f))); return s * (0.5 + 3.0 * fract(h * 57.3));
  }
  void main() {
    vec3 d = normalize(vDir);
    float up = d.y, hz = max(1.0 - abs(up), 0.0);
    vec3 col = mix(uHorizon, up > 0.0 ? uZenith : uNadir, smoothstep(0.0, 0.55, abs(up)));   // below is darker than above: up and down never look alike
    float fd = dot(d, uFeature);
  #if MODE != 2
    col += uHorizon * 0.9 * pow(hz, 8.0);                                   // haze band at the horizon, same hue as the fog
  #endif
  #if MODE != 0 && MODE != 2
    // a cloud floor far below, seen in perspective: the second cue for which way is down (the cyber grid has its own)
    if (up < -0.015) {
      vec2 g = d.xz / -up;
      float cl = fbm(vec3(g * 0.55, 3.1)), fade = smoothstep(0.015, 0.20, -up) * exp(-length(g) * 0.06);
      col += uFloor * (0.10 + 0.90 * smoothstep(0.38, 0.72, cl)) * fade * 0.30;
    }
  #endif
  #if MODE == 0
    // cyber grid (a city at dusk): a few stars, the last light on the horizon, haze below
    col += vec3(0.8, 0.9, 1.0) * stars(d, 0.006) * smoothstep(0.08, 0.35, up) * 0.6;
    float glow = pow(hz, 10.0) * (0.75 + 0.25 * vnoise(vec3(atan(d.z, d.x) * 6.0, 0.0, 3.0)));
    col += mix(uAccent2, uAccent, smoothstep(0.0, 0.12, up)) * glow * 0.35 * smoothstep(-0.03, 0.0, up);
    if (up < 0.0) col = mix(col, uNadir, smoothstep(0.0, 0.09, -up));        // under the horizon: the haze the towers stand in (haze.js), one colour
  #elif MODE == 1
    // astral vortex: a spiral nebula around the feature direction, with a bright core
    vec3 ax = uFeature, e1 = normalize(cross(ax, vec3(0.0, 1.0, 0.0))), e2 = cross(ax, e1);
    float r = acos(clamp(fd, -1.0, 1.0)), ang = atan(dot(d, e2), dot(d, e1));
    float sw = ang + 2.6 * log(r + 0.08) - uTime * 0.02;
    float arms = 0.5 + 0.5 * cos(sw * 2.0), cloud = fbm(d * 3.0 + vec3(0.0, 0.0, sw * 0.15));
    float neb = (1.0 - smoothstep(0.1, 1.7, r)) * (0.25 + 0.75 * arms) * (0.35 + 0.9 * cloud);
    col += mix(uAccent, uAccent2, cloud) * neb * 0.42;
    col += vec3(1.0, 0.9, 1.0) * 1.15 * (1.0 - smoothstep(0.0, 0.055, r));
    col += vec3(0.9, 0.85, 1.0) * stars(d, 0.02) * (1.0 - 0.7 * neb) * smoothstep(-0.02, 0.10, up);   // stars only above: none in the floor
    // a ringed giant low in the sky: a sphere and its ring plane, lit by the theme's sun, each in the other's shadow.
    // Its lit side stays under the bloom threshold: it is a world, not a lamp.
    vec3 pc = normalize(vec3(0.60, 0.27, 0.75)), pole = normalize(vec3(0.34, 0.88, -0.32));
    const float PR = 0.17;                                                    // its radius, at distance 1
    float pb = dot(d, pc), pdisc = pb * pb - (1.0 - PR * PR), tS = pdisc > 0.0 ? pb - sqrt(pdisc) : -1.0;
    float pdn = dot(d, pole), tR = abs(pdn) > 1e-4 ? dot(pc, pole) / pdn : -1.0;
    vec3 q = d * tR - pc; float rr = length(q) / PR;
    if (tS > 0.0) {
      vec3 n = (d * tS - pc) / PR; float lat = dot(n, pole);
      float bands = 0.6 * vnoise(vec3(lat * 9.0, 0.0, 1.0)) + 0.4 * vnoise(vec3(lat * 31.0 + 0.5 * vnoise(n * 5.0), 0.0, 2.0));
      vec3 pcol = mix(vec3(0.36, 0.28, 0.52), vec3(0.76, 0.63, 0.66), smoothstep(0.25, 0.75, bands));
      // the ring's shadow on the globe: where the way to the sun crosses the ring plane between its edges
      float sdn = dot(uSun, pole), ts = abs(sdn) > 1e-4 ? -dot(n, pole) / sdn : -1.0; float sr = length(n + uSun * ts);
      float shade = ts > 0.0 && sr > 1.25 && sr < 2.3 ? 0.45 : 1.0;
      float lit = smoothstep(-0.15, 0.6, dot(n, uSun)) * shade, edge = 1.0 - clamp(dot(n, -d), 0.0, 1.0), limb = 1.0 - edge * edge * edge;
      col = pcol * (vec3(0.03, 0.025, 0.05) + 0.62 * lit) * (0.55 + 0.45 * limb);
    }
    if (tR > 0.0 && rr > 1.25 && rr < 2.3 && (tS < 0.0 || tR < tS)) {
      float dens = (0.35 + 0.65 * vnoise(vec3(rr * 26.0, 0.0, 5.0))) * smoothstep(1.25, 1.33, rr) * (1.0 - smoothstep(2.2, 2.3, rr)) * (0.25 + 0.75 * smoothstep(0.0, 0.03, abs(rr - 1.9)));
      float qb = dot(q, uSun), inShadow = qb < 0.0 && qb * qb - (dot(q, q) - PR * PR) > 0.0 ? 0.12 : 1.0;   // the globe's shadow across the ring
      col = mix(col, mix(vec3(0.62, 0.52, 0.70), vec3(0.78, 0.72, 0.70), vnoise(vec3(rr * 7.0, 1.0, 3.0))) * 0.55 * inShadow, 0.8 * dens);
    }
  #elif MODE == 2
    // solar ruins: a clear desert afternoon (the land is real: src/render/terrain.js). Blue overhead, dust low down that
    // takes the sun's colour on the sun's side, thin cirrus, and a low sun in its own glare. Only the sun may bloom.
    float r = acos(clamp(fd, -1.0, 1.0)), toward = 0.5 + 0.5 * fd;
    col = mix(uHorizon, uZenith, pow(clamp(up, 0.0, 1.0), 0.42));
    col = mix(col, uAccent * 0.6, (1.0 - smoothstep(0.0, 0.34, up)) * toward * toward * toward * 0.5);
    float ci = fbm(vec3(d.xz / (max(up, 0.0) + 0.25) * vec2(1.3, 4.0), 2.0));
    col = mix(col, vec3(0.78, 0.72, 0.68), smoothstep(0.52, 0.80, ci) * smoothstep(0.06, 0.35, up) * 0.4);
    col += vec3(1.0, 0.86, 0.66) * (2.2 * (1.0 - smoothstep(0.036, 0.042, r)) + 0.45 * exp(-r * 9.0));
    if (up < 0.0) col = mix(uHorizon, uNadir, smoothstep(0.0, 0.3, -up));        // under the horizon: dust, the fog's colour
  #else
    // arctic overdrive: aurora curtains overhead, stars and a pale moon
    float az = atan(d.z, d.x);
    float curtain = fbm(vec3(az * 3.0 + uTime * 0.01, up * 1.5, 1.7)) ;
    float fold = sin(az * 7.0 + curtain * 6.0 + up * 4.0) * 0.5 + 0.5;
    float au = smoothstep(0.08, 0.35, up) * (1.0 - smoothstep(0.45, 0.95, up)) * pow(fold, 3.0) * (0.4 + 0.9 * curtain);
    col += mix(uAccent, uAccent2, smoothstep(0.2, 0.8, up)) * au * 0.55;
    col += vec3(0.85, 0.95, 1.0) * stars(d, 0.016) * smoothstep(0.02, 0.2, up) * (1.0 - au);
    float r = acos(clamp(fd, -1.0, 1.0));
    col += vec3(0.9, 0.97, 1.0) * (1.1 * (1.0 - smoothstep(0.046, 0.050, r)) + 0.05 * (1.0 - smoothstep(0.05, 0.30, r)));
  #endif
    gl_FragColor = vec4(col, 1.0);
  }`;

/**
 * The sky of a theme: one shader, the theme's mode selects the branch. The dome that carries it is the theme
 * manager's (SphereGeometry(100, 32, 16), renderOrder RENDER_ORDER.sky, frustumCulled false).
 * @param {Object} theme  A ThemeDef.
 * @returns {ShaderMaterial}
 */
export function createSkyMaterial(theme) {
  const m = new ShaderMaterial({
    side: BackSide, depthWrite: false, depthTest: false, fog: false, defines: { MODE: theme.mode },
    uniforms: { uZenith: { value: new Color(theme.zenith) }, uNadir: { value: new Color(theme.nadir) }, uHorizon: { value: new Color(theme.horizon) }, uFloor: { value: new Color(theme.floor) }, uAccent: { value: new Color(theme.accent) }, uAccent2: { value: new Color(theme.accent2) }, uFeature: { value: theme.featureDir.clone() }, uSun: { value: theme.sunDir.clone().normalize() }, uTime: { value: 0 } },
    vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
  });
  m.userData.glow = true;      // unlit: the art check hides it with the other emitters
  return m;
}
