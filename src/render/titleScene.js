// src/render/titleScene.js — the picture behind the landing menu: the player's own car on a wet start line at night, on a
// plain under the logo's sky (deep red clouds, a warm light high up, small stars, a cratered moon).
//
// createTitleScene({ pipeline, kit, detail = 'full', reflect = true }) ->
//   { scene, camera, show(loadout), refresh(), setFrame(rect, width, height), setReducedMotion(on), restart(),
//     update(dt), dispose() }
//
// It draws nothing itself: the caller renders `scene` with `camera`. `kit` is the car kit of the garage hooks and `detail`
// buildCarModel's. `reflect: false` (LOW quality) leaves out the mirror pass of the wet ground.
//
// The clouds and the moon are painted once, into two textures, when the scene is made: a frame costs the car, the ground
// and one lookup for the sky. Nothing here blooms but the brightest stars: this is a menu, and its text must stay calm to
// read. The colours are the logo's (TITLE.sky), so the menu's panels in ui.css and this sky belong together.
import {
  Scene, PerspectiveCamera, Mesh, Group, Color, Vector3, Vector4, Matrix4, ShaderMaterial, MeshBasicMaterial, SphereGeometry, BoxGeometry,
  CircleGeometry, PlaneGeometry, BackSide, HemisphereLight, DirectionalLight, WebGLRenderTarget, HalfFloatType, LinearFilter,
  LinearMipmapLinearFilter, RepeatWrapping, ClampToEdgeWrapping, NoToneMapping, LinearSRGBColorSpace,
} from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { buildCarModel } from '../garage/carAssembler.js';
import { paintOf, trailOf, glowOf } from '../garage/loadouts.js';

export const TITLE = Object.freeze({
  // the logo's sky, dark to light, then its warm light (sRGB)
  sky: Object.freeze({ deep: 0x0c0206, shade: 0x310c13, cloud: 0x7c0e1f, lit: 0x9c1226, warm: 0x7a3a24, gold: 0xbd8057 }),
  fov: 30, near: 0.1, far: 900,
  ride: 0.35,                    // metres: the car's origin over the ground (the physics' hover height)
  turn: 0.72,                    // radians: the car is seen from its front left corner
  elev: 0.085, lookY: 0.56,      // the camera stands low: the horizon passes behind the windscreen
  halfWidth: 2.42, halfHeight: 1.02,   // metres round the look point that must stay inside the free rectangle
  drift: 0.055, driftTime: 46,   // the camera swings this far to each side (radians), once in this many seconds
  arrive: 2.6, arriveFrom: 0.16, // the first seconds: the camera comes this share closer, and settles
  moon: Object.freeze({ yaw: -0.185, pitch: 0.098, size: 0.052 }),   // radians, from the car: right of it, above the ridge
});
const REST = Object.freeze({ speed: 0, steer: 0, throttle: 0, suspension: 0, isAirborne: false, boost: 0, driftDir: 0, driftTier: 0, isLimpMode: false, bank: 0 });

const NOISE = /* glsl */`
  float hash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float vnoise(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { s += a * vnoise(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }`;

const QUAD_VERT = 'varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
/** The sky as a map: u is the angle round +z (the way the camera looks), v the height. uWindow is the part of it that is
 *  painted: its middle and its size, in radians. */
const CLOUDS_FRAG = /* glsl */`
  uniform vec3 uDeep; uniform vec3 uShade; uniform vec3 uCloud; uniform vec3 uLit; uniform vec3 uWarm; uniform vec3 uGold; uniform vec4 uWindow;
  varying vec2 vUv;
  ${NOISE}
  void main() {
    float az = uWindow.x + (vUv.x - 0.5) * uWindow.z, el = uWindow.y + (vUv.y - 0.5) * uWindow.w;
    vec3 d = vec3(-sin(az) * cos(el), sin(el), cos(az) * cos(el));
    // clouds folded by clouds: soft banks with torn edges, and dark lanes of dust between them
    vec3 p = d * vec3(3.4, 6.2, 3.4) + vec3(3.7, 1.2, 0.0);
    vec3 w = vec3(fbm(p * 1.3 + 4.1), fbm(p * 1.3 + 9.7), fbm(p * 1.3 + 17.3)) - 0.5;
    float bank = fbm(p * 1.4 + w * 2.4), wisp = fbm(p * 4.2 + w * 5.0 + 5.0), lane = fbm(p * 2.2 - w * 3.2 + 21.0);
    float body = smoothstep(0.30, 0.74, bank), torn = smoothstep(0.28, 0.78, wisp);
    // the light stands high on the right; the left, where the menu is, stays dark
    float light = clamp(dot(d, normalize(vec3(-0.20, 0.21, 0.96))), 0.0, 1.0);
    float glow = smoothstep(0.86, 1.0, light), near = smoothstep(0.955, 1.0, light);
    float low = exp(-abs(el) * 17.0), side = smoothstep(0.42, -0.30, d.x);
    // mixed as the eye sees them, as the logo's painter did, and turned into light at the end
    vec3 c = mix(uDeep, uShade, 0.25 + 0.75 * body);
    c = mix(c, uCloud, body * torn * (0.16 + 0.44 * side));
    c = mix(c, uWarm, glow * (0.35 + 0.65 * body) * (0.55 + 0.45 * torn));
    c = mix(c, uGold, near * body * (0.3 + 0.7 * torn) * 0.50);
    c = mix(c, uDeep, 0.80 * smoothstep(0.44, 0.66, lane) * (1.0 - 0.35 * near));
    c = mix(c, mix(uLit, uWarm, 0.62), low * (0.16 + 0.50 * side) * (0.55 + 0.45 * body));      // low down: red haze over the plain
    c = mix(vec3(dot(c, vec3(0.3, 0.5, 0.2))), c, 0.82);
    gl_FragColor = vec4(pow(c, vec3(2.0)) * 1.5, 1.0);
  }`;

/** The moon: a sphere of craters seen from far away, lit from the upper right, painted on a square. Alpha is its edge. */
const MOON_FRAG = /* glsl */`
  varying vec2 vUv;
  ${NOISE}
  float craters(vec3 p, float k) {                       // height of one size of crater: a bowl with a raised rim
    p *= k; vec3 i = floor(p), f = fract(p); float h = 0.0;
    for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
      vec3 g = vec3(x, y, z), id = i + g; float r0 = hash13(id + 3.1);
      if (r0 < 0.62) continue;
      vec3 o = vec3(hash13(id), hash13(id + 11.7), hash13(id + 23.9)); float r = 0.18 + 0.30 * fract(r0 * 17.0), q = length(g + o - f) / r;
      h += (smoothstep(0.0, 0.85, q) - 1.0) * step(q, 0.85) * 0.5 + 0.42 * exp(-pow((q - 0.98) * 6.5, 2.0));
    }
    return h / k;
  }
  float height(vec3 n) { return 0.8 * craters(n, 1.9) + 0.7 * craters(n + 5.0, 4.3) + 0.8 * craters(n + 9.0, 10.0) + 0.8 * craters(n + 2.0, 24.0) + 0.050 * fbm(n * 5.0); }
  void main() {
    vec2 q = (vUv - 0.5) * 2.06; float r2 = dot(q, q), r = sqrt(r2);
    vec3 n = vec3(q, sqrt(max(1.0 - r2, 0.0)));
    vec3 m = vec3(n.x * 0.82 - n.z * 0.57, n.y, n.x * 0.57 + n.z * 0.82) + 1.7;       // turn it to a good side
    float e = 0.006, h0 = height(m);
    vec3 t = normalize(cross(vec3(0.0, 1.0, 0.0), n)), b = cross(n, t);
    vec3 bump = normalize(n - 1.15 * (t * (height(m + t * e) - h0) + b * (height(m + b * e) - h0)) / e * 0.55);
    float mare = smoothstep(0.42, 0.62, fbm(m * 1.35 + 3.0));
    vec3 col = mix(vec3(0.40, 0.29, 0.25), vec3(0.17, 0.105, 0.10), mare) * (0.86 + 0.28 * fbm(m * 9.0));
    vec3 sun = normalize(vec3(0.62, 0.55, 0.34));
    float lit = max(dot(bump, sun), 0.0) * smoothstep(-0.08, 0.22, dot(n, sun));
    vec3 c = col * (vec3(1.05, 0.90, 0.78) * lit * 1.10 + vec3(0.050, 0.012, 0.018));
    gl_FragColor = vec4(c, 1.0 - smoothstep(0.985, 1.0, r));
  }`;

const SKY_VERT = 'varying vec3 vDir;\nvoid main() { vDir = position; gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); }';
const SKY_FRAG = /* glsl */`
  uniform sampler2D tClouds; uniform sampler2D tSharp; uniform vec4 uWindow; uniform vec3 uRidge; uniform vec3 uHaze; uniform float uStars; uniform float uTime;
  varying vec3 vDir;
  ${NOISE}
  /** A point in some of the cells of a grid over the sky: x its light, y the light of the soft ring round it. */
  vec2 stars(vec3 d, float cells, float share, float size) {
    vec3 p = d * cells, i = floor(p), f = fract(p) - 0.5; float h = hash13(i);
    if (h < 1.0 - share) return vec2(0.0);
    vec3 o = (vec3(hash13(i + 7.0), hash13(i + 13.0), hash13(i + 29.0)) - 0.5) * 0.4;
    float r = length(f - o), k = (0.25 + 0.75 * fract(h * 57.3)) * (0.86 + 0.14 * sin(uTime * (0.6 + 1.7 * fract(h * 91.0)) + h * 400.0));
    return k * vec2(1.0 - smoothstep(0.35 * size, size, r), exp(-r * 17.0) * (1.0 - smoothstep(0.18, 0.30, r)));
  }
  void main() {
    vec3 d = normalize(vDir);
    float az = atan(-d.x, d.z), el = asin(clamp(d.y, -1.0, 1.0));
    vec3 c = texture2D(tClouds, vec2(az / 6.2831853 + 0.5, el / 3.1415927 + 0.5)).rgb;
    vec2 w = (vec2(az, el) - uWindow.xy) / uWindow.zw, e = 0.5 - abs(w);                      // the sharp part, faded in at its edge
    c = mix(c, texture2D(tSharp, w + 0.5).rgb, smoothstep(0.0, 0.08, min(e.x, e.y)));
    float dim = 1.0 - smoothstep(0.05, 0.40, dot(c, vec3(0.4, 0.4, 0.2)));               // bright cloud hides the faint ones
    if (uStars > 0.0) {
      c += uStars * vec3(1.0, 0.93, 0.88) * (stars(d, 210.0, 0.040, 0.17).x * 0.60 * (0.30 + 0.70 * dim) + stars(d, 96.0, 0.014, 0.12).x * 1.0);
      vec2 big = stars(d, 15.0, 0.045, 0.024);                                             // the few that glow
      c += uStars * (vec3(1.0, 0.90, 0.80) * big.x * 1.3 + vec3(0.80, 0.34, 0.18) * big.y * 0.80);
    }
    // the far ridge, one flat dark shape with haze at its foot
    float ridge = 0.010 + 0.030 * vnoise(vec3(az * 5.0 + 2.0, 1.0, 0.0)) + 0.012 * vnoise(vec3(az * 21.0, 2.0, 0.0)) + 0.004 * vnoise(vec3(az * 90.0, 3.0, 0.0));
    float edge = fwidth(el) + 0.0004;
    c = mix(c, mix(uHaze, uRidge, smoothstep(-0.004, 0.034, el)), 1.0 - smoothstep(ridge - edge, ridge + edge, el));
    c += (hash12(gl_FragCoord.xy) - 0.5) * 0.0016;                                        // no bands in the dark reds
    gl_FragColor = vec4(max(c, 0.0), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const MOON_VERT = 'varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * mat3(modelMatrix) * position + mat3(viewMatrix) * modelMatrix[3].xyz, 1.0); }';
const MOON_DRAW = 'uniform sampler2D tMoon;\nvarying vec2 vUv;\nvoid main() {\n\tgl_FragColor = texture2D(tMoon, vUv);\n\t#include <tonemapping_fragment>\n\t#include <colorspace_fragment>\n}';

const GROUND_VERT = 'uniform mat4 textureMatrix;\nvarying vec4 vMirror;\nvarying vec3 vWorld;\nvoid main() {\n\tvMirror = textureMatrix * vec4(position, 1.0);\n\tvec4 wp = modelMatrix * vec4(position, 1.0);\n\tvWorld = wp.xyz;\n\tgl_Position = projectionMatrix * viewMatrix * wp;\n}';
const GROUND_FRAG = /* glsl */`
  uniform vec3 color; uniform sampler2D tDiffuse; uniform vec3 uTar; uniform vec3 uHaze; uniform vec3 uSkyLow; uniform float uTurn;
  varying vec4 vMirror; varying vec3 vWorld;
  ${NOISE}
  float line(float x, float half_, float aa) { return 1.0 - smoothstep(half_ - aa, half_ + aa, abs(x)); }
  void main() {
    vec2 g = vWorld.xz; float r = length(g);
    vec3 V = normalize(cameraPosition - vWorld);
    float far = smoothstep(5.0, 30.0, r);
    // the tarmac: coarse stone chips near the camera, broad wet patches everywhere
    float chips = mix(hash12(floor(g * 95.0)), 0.5, smoothstep(2.0, 9.0, r)), grain = mix(vnoise(vec3(g * 38.0, 0.0)), 0.5, smoothstep(4.0, 16.0, r));
    float wet = smoothstep(0.34, 0.66, 0.65 * vnoise(vec3(g * 0.42 + 3.0, 1.0)) + 0.35 * vnoise(vec3(g * 1.7, 4.0)));
    vec3 base = uTar * (0.62 + 0.5 * chips + 0.35 * grain) * mix(1.15, 0.62, wet);
    // in the car's frame: x across, z along (the nose at -z). A start box is painted round it, worn by tyres.
    float cs = cos(uTurn), sn = sin(uTurn); vec2 p = vec2(cs * g.x - sn * g.y, sn * g.x + cs * g.y);
    float aa = 0.6 * fwidth(p.x) + 0.6 * fwidth(p.y) + 0.004;
    float box = max(line(p.y + 2.75, 0.07, aa) * step(abs(p.x), 1.62), line(abs(p.x) - 1.55, 0.07, aa) * step(-2.82, p.y) * step(p.y, -1.15));
    // worn thin where tyres cross it, and chipped off the tops of the stones (fine octaves, turned so no grid shows)
    vec2 k = mat2(0.8, 0.6, -0.6, 0.8) * p; float rubbed = vnoise(vec3(p * 1.7, 9.0));
    float chip = 0.40 * vnoise(vec3(k * 31.0, 2.0)) + 0.35 * vnoise(vec3(p * 67.0, 3.0)) + 0.25 * vnoise(vec3(k * 143.0, 4.0));
    float wear = smoothstep(0.22, 0.42, chip + 0.42 * (rubbed - 0.38)) * mix(0.55, 1.0, smoothstep(0.15, 0.60, rubbed));
    base = mix(base, vec3(0.30, 0.28, 0.27) * (0.75 + 0.35 * chips), box * wear * 0.80);
    // the shade under the car
    vec2 s = p / vec2(1.16, 2.42); float q = pow(pow(abs(s.x), 3.0) + pow(abs(s.y), 3.0), 1.0 / 3.0), shade = 1.0 - 0.90 * (1.0 - smoothstep(0.40, 1.04, q));
    base *= shade;
    float fres = 0.035 + 0.965 * pow(clamp(1.0 - V.y, 0.0, 1.0), 5.0);
  #ifdef USE_MIRROR
    vec4 m = vMirror; vec2 bump = vec2(vnoise(vec3(g * 9.0, 5.0)), vnoise(vec3(g * 9.0, 8.0))) - 0.5;
    m.xy += m.w * (bump * mix(0.010, 0.0025, wet) + (vec2(chips, grain) - 0.5) * mix(0.010, 0.0015, wet));
    float blur = mix(3.6, 1.1, wet);
    vec3 mirror = 0.5 * texture2DProj(tDiffuse, m, blur).rgb + 0.25 * texture2DProj(tDiffuse, m + vec4(0.0, 0.012 * m.w, 0.0, 0.0), blur + 1.0).rgb + 0.25 * texture2DProj(tDiffuse, m - vec4(0.0, 0.010 * m.w, 0.0, 0.0), blur + 1.0).rgb;
  #else
    vec3 mirror = uSkyLow;
  #endif
    float gloss = mix(0.30, 0.95, wet) * mix(1.0, 0.45, far);
    vec3 c = base * (1.0 - fres) + mirror * min(fres * 1.25 + 0.05 * wet, 1.0) * gloss * mix(1.0, shade, 0.65);
    c = mix(c, uHaze, smoothstep(18.0, 150.0, r));
    c += (hash12(gl_FragCoord.xy) - 0.5) * 0.0016;
    gl_FragColor = vec4(max(c, 0.0), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

/** What lights the car and shows in its paint, besides the sky: position, size, colour, power (linear). */
const PANELS = Object.freeze([
  { pos: [0, 6.5, -1.5], size: [9, 0.2, 5], color: 0xfff4ea, power: 2.1 },         // a wide soft light overhead: the long line along the shoulders
  { pos: [8.5, 2.2, -2], size: [0.2, 1.3, 9], color: 0xffece0, power: 1.5 },       // left of the picture
  { pos: [-8.5, 2.4, 3], size: [0.2, 1.7, 8], color: 0xffa060, power: 2.6 },       // right and behind: the sky's warm light
  { pos: [1.5, 2.6, -11], size: [7, 1.4, 0.2], color: 0xfff6f0, power: 0.7 },      // from the camera
]);

export function createTitleScene({ pipeline, kit, detail = 'full', reflect = true }) {
  const scene = new Scene(), camera = new PerspectiveCamera(TITLE.fov, 16 / 9, TITLE.near, TITLE.far), { renderer } = pipeline;
  const S = TITLE.sky, col = (hex, k = 1) => ({ value: new Color(hex).multiplyScalar(k) });
  const owned = [], own = (x) => { owned.push(x); return x; };

  /** Paint a texture once: every pixel is worked out here and never again. */
  function paint(fragmentShader, w, h, uniforms, wrap) {
    const rt = own(new WebGLRenderTarget(w, h, { type: HalfFloatType, depthBuffer: false, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, generateMipmaps: true, wrapS: wrap, wrapT: ClampToEdgeWrapping }));
    rt.texture.anisotropy = 4;
    const mat = new ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false }), quad = new FullScreenQuad(mat);
    const before = renderer.getRenderTarget(), tone = renderer.toneMapping;
    renderer.toneMapping = NoToneMapping; renderer.setRenderTarget(rt); quad.render(renderer);
    renderer.setRenderTarget(before); renderer.toneMapping = tone;
    quad.dispose(); mat.dispose();
    return rt.texture;
  }
  const eye = (hex) => ({ value: new Color().setHex(hex, LinearSRGBColorSpace) });      // the numbers as written: the clouds are mixed in them
  // all round for the reflections, and once more, sharp, the part that the camera sees
  const WHOLE = new Vector4(0, 0, 2 * Math.PI, Math.PI), SEEN = new Vector4(0, 0.30, 1.9, 0.75);
  const cloudsOf = (w, h, part, wrap) => paint(CLOUDS_FRAG, w, h, { uDeep: eye(S.deep), uShade: eye(S.shade), uCloud: eye(S.cloud), uLit: eye(S.lit), uWarm: eye(S.warm), uGold: eye(S.gold), uWindow: { value: part } }, wrap);
  const clouds = cloudsOf(1024, 512, WHOLE, RepeatWrapping), sharp = cloudsOf(2048, 1024, SEEN, ClampToEdgeWrapping);
  const moonMap = paint(MOON_FRAG, 1024, 1024, {}, ClampToEdgeWrapping);

  const haze = col(0x561a1c, 1.0), skyU = (stars) => ({ tClouds: { value: clouds }, tSharp: { value: sharp }, uWindow: { value: SEEN }, uRidge: col(0x1c070d), uHaze: haze, uStars: { value: stars }, uTime: { value: 0 } });
  const domeGeo = own(new SphereGeometry(60, 48, 24));
  const domeOf = (stars) => own(new ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: BackSide, depthWrite: false, depthTest: false, uniforms: skyU(stars) }));

  // what the car's paint mirrors: the same sky (no stars: they would sparkle in the paint) and four soft lights
  const envScene = new Scene(); envScene.add(new Mesh(domeGeo, domeOf(0)));
  const panelGeo = new BoxGeometry(1, 1, 1), panelMats = [];
  for (const p of PANELS) { const mat = new MeshBasicMaterial({ color: new Color(p.color).multiplyScalar(p.power) }), m = new Mesh(panelGeo, mat); panelMats.push(mat); m.scale.set(...p.size); m.position.set(...p.pos); m.lookAt(0, m.position.y, 0); if (p.pos[1] > 5) m.rotation.set(0, 0, 0); envScene.add(m); }
  const env = own(pipeline.makeEnvironment(envScene, 0.02));
  panelGeo.dispose(); for (const m of panelMats) m.dispose();
  scene.environment = env.texture; scene.environmentIntensity = 0.85;

  const skyMat = domeOf(1), dome = new Mesh(domeGeo, skyMat); dome.renderOrder = -10; dome.frustumCulled = false; scene.add(dome);
  const moonMat = own(new ShaderMaterial({ vertexShader: MOON_VERT, fragmentShader: MOON_DRAW, uniforms: { tMoon: { value: moonMap } }, transparent: true, depthWrite: false, depthTest: false }));
  const moon = new Mesh(own(new PlaneGeometry(2.06, 2.06)), moonMat); moon.renderOrder = -9; moon.frustumCulled = false; scene.add(moon);
  { const m = TITLE.moon, R = 50; moon.position.set(Math.sin(m.yaw) * Math.cos(m.pitch), Math.sin(m.pitch), Math.cos(m.yaw) * Math.cos(m.pitch)).multiplyScalar(R); moon.scale.setScalar(R * m.size); moon.lookAt(0, 0, 0); }

  const key = new DirectionalLight(0xfff2e8, 0.6); key.position.set(4, 7, -6);
  const rim = new DirectionalLight(0xffa868, 2.0); rim.position.set(-6, 4.2, 7);
  scene.add(key, rim, new HemisphereLight(0xc9a59a, 0x1a0a0c, 0.35));

  const stage = new Group(); stage.rotation.y = TITLE.turn; scene.add(stage);
  const uniforms = { color: { value: new Color(0x7f7f7f) }, tDiffuse: { value: null }, textureMatrix: { value: null }, uTar: { value: new Color(0.030, 0.027, 0.028) }, uHaze: haze, uSkyLow: col(S.shade, 0.9), uTurn: { value: TITLE.turn } };
  const groundGeo = own(new CircleGeometry(420, 72));
  let ground;
  if (reflect) {
    ground = new Reflector(groundGeo, { textureWidth: 1024, textureHeight: 1024, clipBias: 0.003, multisample: 4, shader: { name: 'TitleGround', uniforms, vertexShader: GROUND_VERT, fragmentShader: '#define USE_MIRROR\n' + GROUND_FRAG } });
    const t = ground.getRenderTarget().texture; t.generateMipmaps = true; t.minFilter = LinearMipmapLinearFilter;      // the blur of the wet ground reads the small sizes
  } else { uniforms.textureMatrix.value = new Matrix4(); ground = new Mesh(groundGeo, own(new ShaderMaterial({ uniforms, vertexShader: GROUND_VERT, fragmentShader: GROUND_FRAG }))); }
  ground.rotation.x = -Math.PI / 2; scene.add(ground);

  const state = { model: null, shown: null, time: 0, age: 0, reduced: false, frame: { x: 0, y: 0, w: 1280, h: 720, W: 1280, H: 720 }, cue: { ...REST, time: 0 } };

  /** Put the fitted build on the start line. */
  function show(loadout) {
    if (state.shown === loadout) return;
    if (state.model) { state.model.root.removeFromParent(); state.model.dispose(); }
    state.shown = loadout;
    state.model = buildCarModel(kit, { parts: loadout.parts, pieces: loadout.kit, detail, livery: paintOf(loadout), glow: glowOf(loadout.glowId), trail: trailOf(loadout), role: 'player' });
    state.model.root.position.y = TITLE.ride; stage.add(state.model.root);
    state.model.update(state.cue, 5);
  }
  /** rect: the part of a width x height canvas that the menu leaves free, in CSS pixels. The car is fitted to it. */
  function setFrame(rect, width, height) {
    const f = state.frame; f.x = rect.x; f.y = rect.y; f.w = Math.max(80, rect.w); f.h = Math.max(80, rect.h); f.W = width; f.H = height;
    camera.aspect = width / height;
    camera.setViewOffset(width, height, width / 2 - (f.x + f.w / 2), height / 2 - (f.y + f.h / 2), width, height);
  }
  const look = new Vector3(0, TITLE.lookY, 0);
  function update(dt) {
    state.time = (state.time + dt) % 3600; state.age += dt;
    const f = state.frame, k = (f.H / 2) / Math.tan(TITLE.fov * Math.PI / 360);          // pixels per unit of slope
    const fit = Math.max(2 * k * TITLE.halfWidth / f.w, 2 * k * TITLE.halfHeight / f.h);
    const a = Math.min(1, state.age / TITLE.arrive), left = state.reduced ? 0 : Math.pow(1 - a, 3);
    const dist = fit * (1 + TITLE.arriveFrom * left), yaw = state.reduced ? 0 : TITLE.drift * Math.sin((state.time / TITLE.driftTime) * Math.PI * 2);
    camera.position.set(Math.sin(yaw) * Math.cos(TITLE.elev) * dist, TITLE.lookY + Math.sin(TITLE.elev) * dist, -Math.cos(yaw) * Math.cos(TITLE.elev) * dist);
    camera.lookAt(look); camera.updateMatrixWorld();
    if (!state.reduced) skyMat.uniforms.uTime.value = state.time;
    if (state.model) { state.cue.time = state.time; state.model.update(state.cue, dt); }
  }
  return {
    scene, camera, state, show, setFrame, update,
    /** Build the shown car again: a chassis' model file has arrived. */
    refresh() { const l = state.shown; if (l) { state.shown = null; show(l); } },
    /** The arrival of the camera again (the menu was opened). */
    restart() { state.age = 0; },
    setReducedMotion(on) { state.reduced = on; },
    /** Frees everything made here. The kit is the caller's. */
    dispose() {
      if (state.model) { state.model.root.removeFromParent(); state.model.dispose(); state.model = null; }
      if (ground.isReflector) ground.dispose();
      for (const x of owned) x.dispose();
    },
  };
}
