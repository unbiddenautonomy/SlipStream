// src/garage/showroom.js — the garage studio (Stage 3 prompt section 6.9).
// The studio. A neutral photo studio with an infinity cove: grey walls that run into the floor without a
// visible edge, one large overhead softbox and two strip lights in the reflection capture, a polished floor that mirrors the
// car more strongly at shallow angles (as a real floor does), a faint metre grid and a soft shadow under the car.
// No coloured light anywhere: the only colour in the picture is the car's.
import { Scene, Mesh, Group, Color, Matrix4, MeshBasicMaterial, SphereGeometry, BoxGeometry, CircleGeometry, BackSide, HemisphereLight, DirectionalLight, ShaderMaterial, Vector2 } from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';

export const STUDIO = Object.freeze({
  // linear colours of the room
  wallLow: [0.115, 0.118, 0.125], wallHigh: [0.030, 0.031, 0.034], floorFar: [0.050, 0.051, 0.055], floorPool: [0.105, 0.107, 0.112],
  key: 1.9, fill: 0.75, envIntensity: 1.0, turntable: 3.0,
  reflect: 0.05,            // mirror strength looking straight down; it rises to 1 at a grazing view (Schlick, exponent 5)
  grid: 0.035, shadow: 0.86, shadowSize: [1.18, 2.45],
  // light panels of the reflection capture: position, size, colour, power (linear radiance)
  panels: [
    { pos: [0, 6.5, 0.3], size: [10, 0.2, 6.5], color: 0xffffff, power: 5.5 },    // the overhead softbox: the long highlight along the shoulders
    { pos: [-8.5, 2.3, 0], size: [0.2, 1.5, 11], color: 0xf6f8ff, power: 3.4 },    // left strip light
    { pos: [8.5, 2.3, 0], size: [0.2, 1.5, 11], color: 0xfff8ee, power: 2.6 },     // right strip light
    { pos: [0, 3.2, -12], size: [8, 2.2, 0.2], color: 0xffffff, power: 1.6 },      // front fill
    { pos: [0, 3.6, 12], size: [7, 1.6, 0.2], color: 0xffffff, power: 2.0 },       // rear rim
  ],
});
const DOME_VERT = 'varying vec3 vDir;\nvoid main() {\n\tvDir = normalize( position );\n\tgl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );\n}';
const DOME_FRAG = 'uniform vec3 uLow;\nuniform vec3 uHigh;\nuniform vec3 uFloor;\nvarying vec3 vDir;\nvoid main() {\n\tfloat y = normalize( vDir ).y;\n\tvec3 c = mix( uLow, uHigh, smoothstep( 0.0, 0.55, y ) );\n\tc = mix( c, uFloor, smoothstep( 0.0, -0.12, y ) );\n\tgl_FragColor = vec4( c, 1.0 );\n}';
export const FLOOR_VERT = 'uniform mat4 textureMatrix;\nvarying vec4 vMirror;\nvarying vec3 vWorld;\nvoid main() {\n\tvMirror = textureMatrix * vec4( position, 1.0 );\n\tvec4 wp = modelMatrix * vec4( position, 1.0 );\n\tvWorld = wp.xyz;\n\tgl_Position = projectionMatrix * viewMatrix * wp;\n}';
export const FLOOR_FRAG = [
  'uniform vec3 color;', 'uniform sampler2D tDiffuse;', 'uniform vec3 uFar;', 'uniform vec3 uPool;', 'uniform vec3 uWall;', 'uniform float uReflect;', 'uniform float uGrid;', 'uniform float uShadow;', 'uniform vec2 uShadowSize;', 'uniform float uTurn;',
  'varying vec4 vMirror;', 'varying vec3 vWorld;',
  'void main() {',
  '\tfloat r = length( vWorld.xz );',
  '\tfloat pool = 1.0 - smoothstep( 1.0, 15.0, r );',
  '\tvec3 base = mix( uFar, uPool, pool * pool );',
  '\tfloat cs = cos( uTurn ), sn = sin( uTurn );',
  '\tvec2 p = vec2( cs * vWorld.x - sn * vWorld.z, sn * vWorld.x + cs * vWorld.z ) / uShadowSize;      // the floor point in the car\'s frame',
  '\tfloat q = pow( pow( abs( p.x ), 3.0 ) + pow( abs( p.y ), 3.0 ), 1.0 / 3.0 );',
  '\tfloat shade = 1.0 - uShadow * ( 1.0 - smoothstep( 0.38, 1.0, q ) );',
  '\tbase *= shade;',
  '\tvec2 g = abs( fract( vWorld.xz + 0.5 ) - 0.5 ), w = fwidth( vWorld.xz ) * 1.1;',
  '\tfloat line = max( 1.0 - smoothstep( 0.0, w.x, g.x ), 1.0 - smoothstep( 0.0, w.y, g.y ) );',
  '\tbase += uGrid * line * ( 1.0 - smoothstep( 3.0, 16.0, r ) );',
  '\tvec3 V = normalize( cameraPosition - vWorld );',
  '\tfloat fres = uReflect + ( 1.0 - uReflect ) * pow( 1.0 - clamp( V.y, 0.0, 1.0 ), 5.0 );',
  '#ifdef USE_MIRROR', '\tvec3 mirror = texture2DProj( tDiffuse, vMirror ).rgb;', '#else', '\tvec3 mirror = uWall;', '#endif',
  '\tvec3 c = base * ( 1.0 - fres ) + mirror * fres * mix( 1.0, shade, 0.5 );',
  '\tc = mix( c, uWall, smoothstep( 20.0, 44.0, r ) );',
  '\tgl_FragColor = vec4( c, 1.0 );',
  '\t#include <tonemapping_fragment>', '\t#include <colorspace_fragment>',
  '}'].join('\n');

/**
 * Build the studio into `scene`. Returns { env, stage, key, fill, floor, dome, setTurn(angle), dispose() }.
 * `stage` is the turntable group: the car goes in there. `reflect: false` (LOW quality) drops the mirror pass.
 */
export function createStudio({ pipeline, scene, reflect = true }) {
  const col = (a) => new Color().setRGB(a[0], a[1], a[2]);
  const domeUniforms = () => ({ uLow: { value: col(STUDIO.wallLow) }, uHigh: { value: col(STUDIO.wallHigh) }, uFloor: { value: col(STUDIO.floorFar) } });
  // the reflection capture: the same room with its light panels, seen from the car's place
  const envScene = new Scene(), domeGeo = new SphereGeometry(60, 32, 16);
  const envDome = new Mesh(domeGeo, new ShaderMaterial({ vertexShader: DOME_VERT, fragmentShader: DOME_FRAG, side: BackSide, uniforms: domeUniforms() })); envScene.add(envDome);
  const panelGeo = new BoxGeometry(1, 1, 1), panelMats = [];
  for (const p of STUDIO.panels) { const mat = new MeshBasicMaterial({ color: new Color(p.color).multiplyScalar(p.power) }); panelMats.push(mat); const m = new Mesh(panelGeo, mat); m.scale.set(...p.size); m.position.set(...p.pos); envScene.add(m); }
  const env = pipeline.makeEnvironment(envScene, 0.02);
  envDome.material.dispose(); for (const m of panelMats) m.dispose(); panelGeo.dispose();
  scene.background = null; scene.fog = null;
  scene.environment = env.texture; scene.environmentIntensity = STUDIO.envIntensity;
  const dome = new Mesh(domeGeo, new ShaderMaterial({ vertexShader: DOME_VERT, fragmentShader: DOME_FRAG, side: BackSide, depthWrite: false, uniforms: domeUniforms() })); dome.renderOrder = -10; scene.add(dome);
  const key = new DirectionalLight(0xffffff, STUDIO.key); key.position.set(-4, 9, -3);
  const fill = new HemisphereLight(0xe9edf5, 0x1a1c20, STUDIO.fill); scene.add(key, fill);
  const stage = new Group(); scene.add(stage);
  // floor: three's Reflector with the studio's own shader, or the same shader without a mirror pass
  const uniforms = { color: { value: new Color(0x7f7f7f) }, tDiffuse: { value: null }, textureMatrix: { value: null }, uFar: { value: col(STUDIO.floorFar) }, uPool: { value: col(STUDIO.floorPool) }, uWall: { value: col(STUDIO.wallLow) },
    uReflect: { value: STUDIO.reflect }, uGrid: { value: STUDIO.grid }, uShadow: { value: STUDIO.shadow }, uShadowSize: { value: new Vector2(...STUDIO.shadowSize) }, uTurn: { value: 0 } };
  const floorGeo = new CircleGeometry(48, 64);
  let floor;
  if (reflect) {
    floor = new Reflector(floorGeo, { textureWidth: 1024, textureHeight: 1024, clipBias: 0.003, multisample: 4, shader: { name: 'StudioFloor', uniforms, vertexShader: FLOOR_VERT, fragmentShader: '#define USE_MIRROR\n' + FLOOR_FRAG } });
  } else {
    uniforms.textureMatrix.value = new Matrix4();
    floor = new Mesh(floorGeo, new ShaderMaterial({ uniforms, vertexShader: FLOOR_VERT, fragmentShader: FLOOR_FRAG }));
  }
  floor.rotation.x = -Math.PI / 2; scene.add(floor);
  const u = floor.material.uniforms;
  return {
    env, stage, key, fill, floor, dome,
    /** Turn the turntable (radians); the shadow under the car turns with it. */
    setTurn(a) { stage.rotation.y = a; u.uTurn.value = a; },
    /** The strength of the soft shadow under the model and, with `size`, its half width and half length on the floor (metres). */
    setShadow(k, size = null) { u.uShadow.value = k; if (size) u.uShadowSize.value.set(size[0], size[1]); },
    dispose() { env.dispose(); domeGeo.dispose(); dome.material.dispose(); floorGeo.dispose(); if (floor.isReflector) floor.dispose(); else floor.material.dispose(); scene.remove(dome, key, fill, stage, floor); },
  };
}
