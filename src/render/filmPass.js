// src/render/filmPass.js — the look of a film camera for the race behind the landing menu: what moves past the lens is
// smeared, what is out of focus is soft, and the car the camera follows stays sharp. Races do not use it.
//
// createFilmPass(taps) -> a pass for the composer (pipeline.setFilm), between the scene and the bloom
//   aim({ camera, dt, cut, focus, cars })   once per frame, before it is drawn
//     cut: this picture has nothing to do with the last one    focus: metres to what is sharp
//     cars: [{ id, matrix, half, mid, wheels, spin }] boxes in a car's own space that move by themselves (carBox), id 0 to 7;
//           the first one's wheels turn at `spin` radians a second
//
// Three steps, each a full-screen triangle: a map with every pixel's own movement and softness, then two rounds of `taps`
// samples along them (the second one short, between the first one's places, so a few samples look like many).
// The movement comes from the depth buffer: a point's place now and in the last frame. A pixel inside a car's box moves with
// that car, not with the road; one on a wheel turns with the wheel. No object is drawn twice for it.
import { ShaderMaterial, WebGLRenderTarget, HalfFloatType, NearestFilter, Matrix4, Vector2, Vector3, Vector4, NoBlending } from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const CARS = 8;
export const FILM = Object.freeze({
  shutter: 1 / 95,                     // seconds a picture is exposed
  smear: 0.05,                         // of the picture's height: the longest smear
  sensor: 24, stop: 1.4, soft: 2,      // a 24 mm high sensor behind an f/1.4 lens, and how much softer than that it is drawn
  maxSoft: 0.013,                      // of the picture's height: the widest circle of a point out of focus
  turn: 0.8,                           // radians: how far a wheel's spokes smear at most
  vignette: 0.32, contrast: 0.07,
  taps: Object.freeze({ LOW: 6, MEDIUM: 8, HIGH: 11 }),
  budget: 3.7e6,                       // drawn pixels while it is on: a soft picture does not need more
});
/** Radius in pixels of a point at infinity, for a lens of `fov` degrees focused at `focus` metres. Pure. */
export function softness(fov, focus, height) {
  const mm = FILM.sensor / 2 / Math.tan(fov * Math.PI / 360), circle = (mm / FILM.stop) * mm / Math.max(1, focus * 1000 - mm);
  return Math.min(FILM.maxSoft, 0.5 * FILM.soft * circle / FILM.sensor) * height;
}
/** The box of a car model (shipRig's) that film blur keeps with the car, and its wheels: [y, z, radius, inner side] front and rear. */
export function carBox(jet, model = null) {
  if (jet) return { half: new Vector3(3.6, 1.6, 4.6), mid: new Vector3(0, 0.3, 0), wheels: null };
  const wheels = model && model.corners ? [0, 2].map((i) => { const c = model.corners[i]; return new Vector4(c.y, model.wheels[i].position.z, c.R, c.hubX - 0.05); }) : null;
  return { half: new Vector3(1.12, 0.72, 2.65), mid: new Vector3(0, 0.40, 0), wheels };
}

const VERT = 'varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }';
const MAP = /* glsl */`
  uniform sampler2D tDepth; uniform mat4 uBack; uniform mat4 uTo[ ${CARS} ]; uniform mat4 uFrom[ ${CARS} ]; uniform vec3 uHalf[ ${CARS} ]; uniform vec3 uMid[ ${CARS} ];
  uniform int uCars; uniform vec4 uWheel[ 2 ]; uniform float uTurn; uniform vec2 uSize; uniform float uGain; uniform float uMax; uniform vec2 uLens; uniform vec2 uRange;
  varying vec2 vUv;
  void main() {
    float d = texture2D( tDepth, vUv ).x;
    vec4 clip = vec4( vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0 ), was = uBack * clip;
    float gain = uGain; vec2 now = clip.xy;
    for ( int i = 0; i < ${CARS}; i ++ ) {
      if ( i >= uCars ) break;
      vec4 h = uTo[ i ] * clip; vec3 p = h.xyz / h.w, q = abs( p - uMid[ i ] ) - uHalf[ i ];
      if ( max( q.x, max( q.y, q.z ) ) > 0.0 ) continue;
      was = uFrom[ i ] * vec4( p, 1.0 );
      if ( i == 0 && uTurn > 0.0 ) for ( int k = 0; k < 2; k ++ ) {
        vec2 r = p.yz - uWheel[ k ].xy; float l = length( r );
        if ( l > uWheel[ k ].z || l < 0.05 || abs( p.x ) < uWheel[ k ].w - 0.16 ) continue;
        vec4 on = uFrom[ i ] * vec4( p.x, p.yz + vec2( r.y, - r.x ) * uTurn, 1.0 ), at = uFrom[ i ] * vec4( p, 1.0 );      // the rim's own way round, in one exposure
        now = at.xy / at.w; was = on; gain = 1.0;
      }
      break;
    }
    vec2 v = was.w > 0.0 ? ( now - was.xy / was.w ) * 0.5 * uSize * gain : vec2( 0.0 );
    float l = length( v ); if ( l > uMax ) v *= uMax / l;
    float z = uRange.x * uRange.y / ( uRange.y - d * ( uRange.y - uRange.x ) );
    gl_FragColor = vec4( v, uLens.x * min( 1.0, abs( 1.0 - uLens.y / z ) ), 1.0 );
  }`;
const GATHER = /* glsl */`
  uniform sampler2D tColor; uniform sampler2D tMap; uniform vec2 uTexel; uniform float uPart; uniform float uSeed; uniform vec2 uLook;
  varying vec2 vUv;
  void main() {
    vec4 m = texture2D( tMap, vUv ); vec3 sum = min( texture2D( tColor, vUv ).rgb, vec3( 6.0 ) ); float all = 1.0;
    if ( length( m.xy ) * 0.5 + m.z > 0.6 ) {
      float n = fract( 52.9829189 * fract( dot( gl_FragCoord.xy + uSeed, vec2( 0.06711056, 0.00583715 ) ) ) );
      for ( int i = 0; i < TAPS; i ++ ) {
        float k = ( float( i ) + n ) / float( TAPS ), a = 2.399963 * float( i ) + 6.2831853 * n, r = sqrt( fract( ( float( i ) + n ) * 0.618034 ) );
        vec2 o = uPart * ( m.xy * ( k - 0.5 ) + m.z * r * vec2( cos( a ), sin( a ) ) ), at = vUv + o * uTexel;
        vec4 s = texture2D( tMap, at );
        float w = clamp( length( s.xy ) * 0.5 + s.z - length( o ) + 1.0, 0.0, 1.0 );      // a sharp thing does not run into the soft ground round it
        sum += w * min( texture2D( tColor, at ).rgb, vec3( 6.0 ) ); all += w;
      }
    }
    vec3 c = sum / all;
    if ( uLook.x > 0.0 ) {
      vec2 e = ( vUv - 0.5 ) * vec2( 1.0, 0.86 ); c *= 1.0 - uLook.x * smoothstep( 0.10, 0.62, dot( e, e ) * 1.9 );
      float y = dot( c, vec3( 0.2126729, 0.7151522, 0.0721750 ) ); c *= mix( 1.0, clamp( sqrt( max( y, 0.0 ) / 0.22 ), 0.55, 1.12 ), uLook.y );      // darker darks, whites left alone
    }
    gl_FragColor = vec4( c, 1.0 );
  }`;

export function createFilmPass(taps = FILM.taps.MEDIUM) {
  const flat = { type: HalfFloatType, depthBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter }, map = new WebGLRenderTarget(1, 1, flat), half = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const list = (make) => Array.from({ length: CARS }, make), shader = (fragmentShader, uniforms, defines = {}) => new ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false, blending: NoBlending });
  const mapper = shader(MAP, {
    tDepth: { value: null }, uBack: { value: new Matrix4() }, uTo: { value: list(() => new Matrix4()) }, uFrom: { value: list(() => new Matrix4()) }, uHalf: { value: list(() => new Vector3()) }, uMid: { value: list(() => new Vector3()) },
    uCars: { value: 0 }, uWheel: { value: [new Vector4(), new Vector4()] }, uTurn: { value: 0 }, uSize: { value: new Vector2(1, 1) }, uGain: { value: 0 }, uMax: { value: 1 }, uLens: { value: new Vector2() }, uRange: { value: new Vector2(0.1, 100) },
  });
  const gather = shader(GATHER, { tColor: { value: null }, tMap: { value: map.texture }, uTexel: { value: new Vector2(1, 1) }, uPart: { value: 1 }, uSeed: { value: 0 }, uLook: { value: new Vector2() } }, { TAPS: taps });
  const quad = new FullScreenQuad(mapper), u = mapper.uniforms, g = gather.uniforms;
  const before = { view: new Matrix4(), cars: list(() => new Matrix4()), seen: list(() => -2), have: false }, viewProj = new Matrix4(), toWorld = new Matrix4(), inverse = new Matrix4();
  let height = 1, count = 0;

  class FilmPass extends Pass {
    setSize(w, h) {
      map.setSize(w, h); half.setSize(w, h); height = h;
      u.uSize.value.set(w, h); u.uMax.value = FILM.smear * h; g.uTexel.value.set(1 / w, 1 / h);
    }
    aim({ camera, dt, cut = false, focus, cars = [] }) {
      camera.updateMatrixWorld();
      viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); toWorld.copy(viewProj).invert();
      const known = before.have && !cut && dt > 0;
      u.uGain.value = known ? FILM.shutter / dt : 0;
      u.uBack.value.multiplyMatrices(known ? before.view : viewProj, toWorld);
      u.uCars.value = Math.min(CARS, cars.length);
      for (let i = 0; i < u.uCars.value; i++) {
        const c = cars[i], met = known && before.seen[c.id] === count - 1;
        u.uTo.value[i].multiplyMatrices(inverse.copy(c.matrix).invert(), toWorld);
        u.uFrom.value[i].multiplyMatrices(met ? before.view : viewProj, met ? before.cars[c.id] : c.matrix);
        u.uHalf.value[i].copy(c.half); u.uMid.value[i].copy(c.mid); before.cars[c.id].copy(c.matrix); before.seen[c.id] = count;
      }
      const own = cars[0];
      u.uTurn.value = own && own.wheels && known ? Math.min(FILM.turn, own.spin * FILM.shutter) : 0;
      if (own && own.wheels) own.wheels.forEach((w, k) => u.uWheel.value[k].copy(w));
      u.uLens.value.set(softness(camera.fov, focus, height), focus); u.uRange.value.set(camera.near, camera.far);
      before.view.copy(viewProj); before.have = true; count++;
    }
    render(renderer, writeBuffer, readBuffer) {
      u.tDepth.value = readBuffer.depthTexture;
      quad.material = mapper; renderer.setRenderTarget(map); quad.render(renderer);
      quad.material = gather;
      g.tColor.value = readBuffer.texture; g.uPart.value = 1; g.uSeed.value = (count % 64) * 5.588; g.uLook.value.set(0, 0);
      renderer.setRenderTarget(half); quad.render(renderer);
      g.tColor.value = half.texture; g.uPart.value = 2.4 / taps; g.uSeed.value = 41 + (count % 64) * 5.588; g.uLook.value.set(FILM.vignette, FILM.contrast);
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer); quad.render(renderer);
    }
    dispose() { map.dispose(); half.dispose(); mapper.dispose(); gather.dispose(); quad.dispose(); }
  }
  return new FilmPass();
}
