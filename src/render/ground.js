// src/render/ground.js — the ground far below the road: a night city, a red-rock desert or a frozen sea (realism pass).
//
// groundHeight(track, ground) -> y        pure: the lowest road point less the theme's drop
// createGround({ track, def }) -> { group, y, dispose() } | null (null when the theme has no ground: open space)
//
// One disc, 7 km in radius around the track, drawn by one shader from world x and z: no texture, no tiling to see. It
// fades into the theme's horizon colour with distance, so its edge meets the sky dome's haze band and never shows. Every
// light on it stays under the bloom threshold: from 300 m up a street light is a point, not a flare.
import { CircleGeometry, Color, Group, Mesh, ShaderMaterial, Vector3 } from 'three';

export const GROUND = Object.freeze({ radius: 7000, segments: 96, kinds: Object.freeze({ city: 0, desert: 1, sea: 2 }) });

/** The ground's height for a track: the lowest frame of the road, less the theme's drop. */
export function groundHeight(track, ground) {
  let minY = Infinity;
  for (const f of track.frames) minY = Math.min(minY, f.position.y);
  return minY - ground.drop;
}

const VERT = /* glsl */`
  varying vec3 vWorld;
  void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

const FRAG = /* glsl */`
  uniform int uKind; uniform vec3 uBase; uniform vec3 uLight; uniform vec3 uLight2; uniform vec3 uHaze; uniform vec3 uSky;
  uniform vec3 uSunDir; uniform vec3 uSunColor; uniform float uHazeDensity; uniform float uTime;
  varying vec3 vWorld;
  float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y); }
  float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }

  // the city: 120 m blocks cut by 16 m streets, avenues every fourth street; sodium lights along them, lit windows on the
  // roofs' edges. Lights fade out with distance before they shimmer (their size drops under a pixel).
  vec3 city(vec2 p, float dist, out vec3 emit) {
    vec2 cell = floor(p / 120.0), q = mod(p, 120.0);
    float street = min(min(q.x, 120.0 - q.x), min(q.y, 120.0 - q.y));
    float road = 1.0 - smoothstep(7.0, 8.5, street);
    float aveX = step(mod(cell.x, 4.0), 0.5), aveY = step(mod(cell.y, 4.0), 0.5);
    float h = hash12(cell), roofTone = 0.55 + 0.6 * h + 0.25 * vnoise(p / 9.0);
    vec3 col = mix(uBase * roofTone * 1.6, uBase * 0.7, road);
    float park = step(0.93, h);                                                             // a few dark parks
    col = mix(col, vec3(0.010, 0.016, 0.010), park * (1.0 - road));
    // street lights: a dot every 32 m along each street edge
    vec2 lq = mod(p + 16.0, 32.0) - 16.0;
    float lamp = (1.0 - smoothstep(0.0, 1.6 + dist * 0.0012, length(vec2(min(abs(lq.x), abs(lq.y)), street - 6.0))))
               * road * step(street, 8.5);
    float fade = 1.0 - smoothstep(1800.0, 5000.0, dist);
    emit = uLight * lamp * (0.45 + 0.35 * max(aveX, aveY)) * fade;
    // lit windows: speckles inside the blocks, warm or cool
    vec2 w = floor(p / 4.0); float r = hash12(w + cell * 7.0);
    float win = step(0.965, r) * (1.0 - road) * (1.0 - park);
    emit += mix(uLight, uLight2, step(0.5, fract(r * 37.0))) * win * 0.18 * fade;
    // car headlights crawling down the avenues
    float car = step(0.985, hash12(floor(vec2(p.x + uTime * 14.0 * aveY, p.y + uTime * 14.0 * aveX) / 9.0))) * road * max(aveX, aveY);
    emit += uLight2 * car * 0.25 * fade;
    return col;
  }

  // the desert: dunes and dry washes lit by the low sun, darker rock outcrops
  vec3 desert(vec2 p, out vec3 n) {
    float e = 6.0, s = 1.0 / 900.0;
    float hC = fbm(p * s), hX = fbm((p + vec2(e, 0.0)) * s), hZ = fbm((p + vec2(0.0, e)) * s);
    float ripple = 0.03 * sin(dot(p, vec2(0.12, 0.05)) + 4.0 * fbm(p / 60.0));
    n = normalize(vec3((hC - hX) * 70.0 + ripple, 1.0, (hC - hZ) * 70.0));
    float rock = smoothstep(0.58, 0.66, fbm(p / 380.0 + 3.0));
    float wash = 1.0 - smoothstep(0.0, 0.035, abs(fbm(p / 1400.0 + 9.0) - 0.5));
    vec3 col = mix(uBase, uLight, 0.3 + 0.25 * vnoise(p / 40.0) + 0.15 * fbm(p / 300.0)) * 0.8;
    col = mix(col, uLight2, rock * 0.6);
    col = mix(col, uLight * 1.05, wash * 0.5);
    return col;
  }

  // the sea: dark water with pack ice; the water mirrors the horizon haze at grazing angles
  vec3 sea(vec2 p, vec3 view, out float water) {
    float floes = fbm(p / 150.0), crack = fbm(p / 30.0);
    float ice = smoothstep(0.66, 0.68, floes + 0.10 * (crack - 0.5)) * smoothstep(0.45, 0.7, fbm(p / 1500.0 + 4.0));   // sparse floes: the icebergs carry the scene
    water = 1.0 - ice;
    vec3 iceCol = mix(uLight2, uLight, 0.35 + 0.35 * vnoise(p / 18.0)) * 0.75;
    float fres = pow(max(1.0 - max(dot(-view, vec3(0.0, 1.0, 0.0)), 0.0), 0.0), 5.0);
    vec3 waterCol = mix(uBase, uHaze * 1.4, 0.15 + 0.85 * fres) + uSky * 0.04 * vnoise(p / 6.0 + uTime * 0.2);
    return mix(waterCol, iceCol, ice);
  }

  void main() {
    vec3 toEye = vWorld - cameraPosition; float dist = length(toEye); vec3 view = toEye / dist;
    vec2 p = vWorld.xz;
    vec3 col, emit = vec3(0.0), n = vec3(0.0, 1.0, 0.0); float sunK = 1.0, skyK = 1.0;
    if (uKind == 0) { col = city(p, dist, emit); sunK = 0.15; }
    else if (uKind == 1) { col = desert(p, n); }
    else { float water; col = sea(p, view, water); sunK = mix(1.0, 0.25, water); }
    float diff = max(dot(n, uSunDir), 0.0);
    vec3 lit = col * (uSunColor * diff * sunK * 0.55 + uSky * 0.35 * skyK) + emit;
    float haze = 1.0 - exp(-pow(max(dist * uHazeDensity, 0.0), 1.8));
    gl_FragColor = vec4(mix(lit, uHaze, clamp(haze, 0.0, 1.0)), 1.0);
  }`;

/**
 * @param {{track: Object, def: Object}} opts  the TrackDef and a ThemeDef (def.ground: { kind, drop, base, light, light2 }).
 */
export function createGround({ track, def }) {
  const gd = def.ground;
  if (!gd) return null;
  const y = groundHeight(track, gd);
  let cx = 0, cz = 0;
  for (const f of track.frames) { cx += f.position.x; cz += f.position.z; }
  cx /= track.frames.length; cz /= track.frames.length;
  const geo = new CircleGeometry(GROUND.radius, GROUND.segments).rotateX(-Math.PI / 2);
  const mat = new ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, fog: false,
    uniforms: {
      uKind: { value: GROUND.kinds[gd.kind] ?? 0 }, uBase: { value: new Color(gd.base) }, uLight: { value: new Color(gd.light) }, uLight2: { value: new Color(gd.light2) },
      uHaze: { value: new Color(def.horizon).multiplyScalar(1.9) }, uSky: { value: new Color(def.hemiSky).multiplyScalar(def.hemiI) },
      uSunDir: { value: new Vector3().copy(def.sunDir) }, uSunColor: { value: new Color(def.sunColor).multiplyScalar(def.sunI) },
      uHazeDensity: { value: 1 / 3800 }, uTime: { value: 0 },
    },
  });
  mat.userData.glow = true;                            // unlit and emissive by its own rule: the art check treats it as an emitter
  const mesh = new Mesh(geo, mat);
  mesh.position.set(cx, y, cz); mesh.frustumCulled = false; mesh.name = 'ground';
  const group = new Group(); group.name = 'ground'; group.add(mesh);
  return {
    group, y,
    update(dt) { mat.uniforms.uTime.value += dt; },
    dispose() { group.removeFromParent(); geo.dispose(); mat.dispose(); },
  };
}
