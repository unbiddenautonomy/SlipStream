// The one lit material of a garage car, and the surface table its geometry is tagged with.
// A car body is ONE mesh: every vertex carries its surface (paint slot, metalness, roughness, lamp slot) in two attributes,
// and the material reads the two paint colours and the three lamp colours from uniforms. So a livery change is two colour
// writes, a car is about 18 draw calls instead of 40, and all cars share one shader program.
import { BufferAttribute, Color, Matrix3, MeshStandardMaterial, MeshBasicMaterial, AdditiveBlending } from 'three';
import { bloomGuard, glowColor } from '../render/glow.js';

/**
 * Emitter levels of a car (linear luminance). The bloom threshold is 0.85, so a car at rest has NO halo at all except a small one
 * on its head lamps: tail lamps, accent strips and the cruising exhaust stay below it. Only braking, Limp Mode and a boost cross it.
 */
export const CAR_GLOW = Object.freeze({ head: 1.0, tail: 0.32, brake: 1.0, accent: 0.38, flameCruise: 0.5, flameBoost: 2.2, hazard: 1.0, ghost: 0.4 });
export const LAMP_HEAD = 0xfff0dc, LAMP_TAIL = 0xff1a0a, LAMP_HAZARD = 0xff9a1e;

/**
 * Surfaces. `paint` is the slot a build colours: 1 and 2 the livery's two colours, 3 the rims, 4 the windows, 5 the accent colour (their
 * colour, metalness and roughness come from uniforms). `decal: 1` marks body paint that takes the build's decal: its
 * geometry must be in car space, so a part that is built in a space of its own (a fender, in wheel space) uses 'panel'.
 * `lamp` 1 = head, 2 = tail, 3 = accent (the glow palette). CAR_MATERIALS of the contract name the same roles for a
 * saved model file (MATERIAL_SURFACE below).
 */
export const SURF = Object.freeze({
  paint: { paint: 1, decal: 1 }, panel: { paint: 1 }, paint2: { paint: 2 }, rim: { paint: 3 }, glass: { paint: 4 }, detail: { paint: 5 },
  carbon: { color: 0x17191d, metal: 0.25, rough: 0.48 },
  alloy: { color: 0xb4b7bd, metal: 1.0, rough: 0.30 },
  steel: { color: 0x34373c, metal: 1.0, rough: 0.42 },
  rubber: { color: 0x0f0f10, metal: 0.0, rough: 0.86 },
  black: { color: 0x020203, metal: 0.0, rough: 0.95 },
  red: { color: 0xc02a20, metal: 0.0, rough: 0.55 }, yellow: { color: 0xd9a514, metal: 0.0, rough: 0.55 }, white: { color: 0xd8d8d8, metal: 0.0, rough: 0.55 },
  head: { color: 0x101010, metal: 0.0, rough: 0.3, lamp: 1 }, tail: { color: 0x100404, metal: 0.0, rough: 0.3, lamp: 2 }, accent: { color: 0x0a0a0a, metal: 0.0, rough: 0.3, lamp: 3 },
});
const _c = new Color();
/** The surface a material of a saved part file maps to, by its CAR_MATERIALS role (contracts.carMaterialRole). */
export const MATERIAL_SURFACE = Object.freeze({ paint: 'paint', trim: 'paint2', accent: 'detail', glass: 'glass', glow: 'accent', rim: 'rim', tyre: 'rubber', lamp_head: 'head', lamp_tail: 'tail' });
/**
 * Write the surface attributes `aTint` (linear rgb) and `aSurf` (paint slot, metalness, roughness, lamp slot) on a geometry.
 * On a paint surface aTint is white, or the baked shading of a saved part: it multiplies the build's colour.
 * On a paint surface the second component is the decal flag instead: its metalness comes from the build.
 */
export function tag(g, surf) {
  const s = typeof surf === 'string' ? SURF[surf] : surf; if (!s) throw new Error('unknown surface ' + surf);
  const n = g.attributes.position.count, tint = new Float32Array(n * 3), su = new Float32Array(n * 4);
  _c.set(s.color ?? 0xffffff);
  for (let i = 0; i < n; i++) { tint[i * 3] = _c.r; tint[i * 3 + 1] = _c.g; tint[i * 3 + 2] = _c.b; su[i * 4] = s.paint ?? 0; su[i * 4 + 1] = s.paint ? (s.decal ? 1 : 0) : (s.metal ?? 0); su[i * 4 + 2] = s.rough ?? 0.5; su[i * 4 + 3] = s.lamp ?? 0; }
  g.setAttribute('aTint', new BufferAttribute(tint, 3)); g.setAttribute('aSurf', new BufferAttribute(su, 4));
  return g;
}

export const CAR_VERT_PARS = 'attribute vec3 aTint;\nattribute vec4 aSurf;\nvarying vec3 vTint;\nvarying vec4 vSurf;\nvarying vec3 vCar;\n';
export const CAR_FRAG_PARS = [
  'uniform vec3 uPaintA;', 'uniform vec3 uPaintB;', 'uniform vec4 uPaintMR;', 'uniform vec3 uRim;', 'uniform vec3 uGlass;', 'uniform vec3 uAccent;', 'uniform vec4 uTrimMR;',
  'uniform vec4 uPearl;', 'uniform vec4 uDecal;', 'uniform vec2 uSill;', 'uniform samplerCube uLive;', 'uniform vec4 uLacquer;', 'uniform vec3 uLamps;', 'uniform mat3 uUpright;', 'uniform vec3 uLampA;', 'uniform vec3 uLampB;', 'uniform vec3 uLampC;',
  'varying vec3 vTint;', 'varying vec4 vSurf;', 'varying vec3 vCar;',
  // 1 inside a stripe of half width b.y around x = b.x, 0 outside, 4 mm of blend; a half width below zero is no stripe
  'float carBand( float x, vec2 b ) { return 1.0 - smoothstep( b.y - 0.004, b.y + 0.004, abs( x - b.x ) ); }',
  ''].join('\n');
// Paint slot (vSurf.x): 0 the vertex tint, 1 livery main, 2 livery second, 3 rims, 4 windows, 5 accent. uPaintMR is the
// metalness and roughness of slots 1 and 2 (the accent shares the second colour's), uTrimMR those of slots 3 and 4.
const SLOT = (fixed, a, b, c, d, e) => `vSurf.x < 0.5 ? ${fixed} : ( vSurf.x < 1.5 ? ${a} : ( vSurf.x < 2.5 ? ${b} : ( vSurf.x < 3.5 ? ${c} : ( vSurf.x < 4.5 ? ${d} : ${e} ) ) ) )`;
// The lacquer: a clear coat over paint, windows and rims that mirrors a picture of the world round the car (uLive), more at a
// glancing angle, and the lamps the car drives under: bright bars across the road, LAMP_GAP metres apart. Under it the paint
// is as dark as a photographer would expose it, and darker toward the road, which keeps the sky's light from it.
// uLacquer: how much is mirrored head-on (0: no lacquer, as in a race), blur of the mirrored picture, share and blur of what
// metal flakes mirror. uLamps: metres driven, the lamps' brightness, how light the paint is under the coat. uUpright: world to car axes.
const LAMP_GAP = 34, LAMP_HEIGHT = 5, LAMP_WIDTH = 4;      // metres; the width is to either side, fading out
const LACQUER = `
	if ( uLacquer.x > 0.0 && vSurf.x > 0.5 ) {
		vec3 toEye = normalize( vViewPosition ), mirrored = transformDirectionByInverseViewMatrix( reflect( - toEye, normal ), viewMatrix ), way = uUpright * mirrored;
		float coat = uLacquer.x + ( 1.0 - uLacquer.x ) * pow( clamp( 1.0 - dot( normal, toEye ), 0.0, 1.0 ), 5.0 );
		vec3 seen = textureLod( uLive, mirrored, uLacquer.y ).rgb, flakes = textureLod( uLive, mirrored, uLacquer.w ).rgb;
		float far = ( ${LAMP_HEIGHT}.0 - vCar.y ) / max( way.y, 0.05 ), bar = abs( mod( vCar.z + way.z * far - uLamps.x, ${LAMP_GAP}.0 ) - ${LAMP_GAP / 2}.0 );
		float lit = uLamps.y * smoothstep( 0.05, 0.2, way.y ) * ( 1.0 - smoothstep( 0.0, ${LAMP_WIDTH}.0, bar ) ) * ( 1.0 - smoothstep( 5.0, 9.0, abs( vCar.x + way.x * far ) ) );
		seen += lit * vec3( 1.0, 0.93, 0.84 ); flakes += 0.4 * lit;
		float sky = ( uUpright * transformDirectionByInverseViewMatrix( normal, viewMatrix ) ).y;
		if ( vSurf.x < 2.5 || vSurf.x > 4.5 ) diffuseColor.rgb *= uLamps.z * ( 0.44 + 0.56 * smoothstep( - 0.35, 0.95, sky ) );
		if ( vSurf.x > 3.5 && vSurf.x < 4.5 ) diffuseColor.a = mix( diffuseColor.a, 1.0, 0.7 );      // tinted windows: close up, the plain cabin behind them shows
		vec3 gloss = coat * seen + ( 1.0 - coat ) * uLacquer.z * metalnessFactor * diffuseColor.rgb * flakes;
		totalEmissiveRadiance += gloss * min( 1.0, 0.42 / max( luminance( gloss ), 1e-4 ) ); diffuseColor.rgb *= 1.0 - coat;
	}`;
/** [needle, replacement] pairs. Each needle must occur in three's standard shader; the material throws if one is missing. */
export const CAR_PATCH = Object.freeze({
  vertex: [
    ['#include <common>', '#include <common>\n' + CAR_VERT_PARS],
    ['#include <begin_vertex>', '#include <begin_vertex>\n\tvTint = aTint;\n\tvSurf = aSurf;\n\tvCar = position;'],
  ],
  fragment: [
    ['#include <common>', '#include <common>\n' + CAR_FRAG_PARS],
    // the decal: stripes and a sill band of the second colour on body paint (slot 1 with the decal flag in vSurf.y)
    ['#include <color_fragment>', '#include <color_fragment>\n\tfloat carDecal = 0.0;\n\tif ( vSurf.x > 0.5 && vSurf.x < 1.5 && vSurf.y > 0.5 ) carDecal = max( max( carBand( vCar.x, uDecal.xy ), carBand( vCar.x, uDecal.zw ) ), uSill.y * ( 1.0 - smoothstep( uSill.x - 0.004, uSill.x + 0.004, vCar.y ) ) );\n\tdiffuseColor.rgb = vTint * ( ' + SLOT('vec3( 1.0 )', 'mix( uPaintA, uPaintB, carDecal )', 'uPaintB', 'uRim', 'uGlass', 'uAccent') + ' );'],
    ['#include <roughnessmap_fragment>', 'float roughnessFactor = ' + SLOT('vSurf.z', 'uPaintMR.y', 'uPaintMR.w', 'uTrimMR.y', 'uTrimMR.w', 'uPaintMR.w') + ';'],
    ['#include <metalnessmap_fragment>', 'float metalnessFactor = ' + SLOT('vSurf.y', 'uPaintMR.x', 'uPaintMR.z', 'uTrimMR.x', 'uTrimMR.z', 'uPaintMR.z') + ';'],
    // pearl: the main colour turns to its second tone where the body faces away from the eye. The base of the pow is
    // clamped to 0..1 (the Metal NaN rule, see FLAME_FRAG in carAssembler.js).
    ['#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n\tif ( uPearl.a > 0.0 && vSurf.x > 0.5 && vSurf.x < 1.5 ) diffuseColor.rgb = mix( diffuseColor.rgb, uPearl.rgb * vTint, ( 1.0 - carDecal ) * uPearl.a * pow( clamp( 1.0 - abs( dot( normal, normalize( vViewPosition ) ) ), 0.0, 1.0 ), 1.5 ) );'],
    ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance = emissive * ( vSurf.w < 0.5 ? vec3( 0.0 ) : ( vSurf.w < 1.5 ? uLampA : ( vSurf.w < 2.5 ? uLampB : uLampC ) ) );\n' + LACQUER],
  ],
});

/** The rims, the windows and the decal of a build that names none: the look every car had before the look slots. */
export const STOCK_TRIM = Object.freeze({ rim: Object.freeze({ color: 0xb4b7bd, metalness: 1.0, roughness: 0.30 }), glass: Object.freeze({ color: 0x05070a, metalness: 0.0, roughness: 0.04 }) });
const LACQUER_LOOK = Object.freeze([0.1, 0.4, 0.9, 3.2]), NO_LACQUER = Object.freeze([0, 0, 0, 0]);
const NO_BAND = -1, _hsl = { h: 0, s: 0, l: 0 };

/**
 * The car material: a bloom-guarded MeshStandardMaterial whose base colour, metalness, roughness and emission come from the
 * surface attributes. `emissive` stays white and `emissiveIntensity` stays the lamp master (the art check sets it to 0).
 * `share` and `opacity` are for paneMaterial.
 * Returns the material; its paint and lamp colours are set with setLivery and setLamps.
 */
export function createCarMaterial({ envMap = null, envMapIntensity = 1, share = null, opacity = 1 } = {}) {
  const m = new MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1, envMap, envMapIntensity });
  const u = share ? share.userData.car : {
    uPaintA: { value: new Color(0xffffff) }, uPaintB: { value: new Color(0x202020) }, uPaintMR: { value: [0.85, 0.22, 0.85, 0.22] },
    uRim: { value: new Color(STOCK_TRIM.rim.color) }, uGlass: { value: new Color(STOCK_TRIM.glass.color) }, uAccent: { value: new Color(0x202020) }, uTrimMR: { value: [STOCK_TRIM.rim.metalness, STOCK_TRIM.rim.roughness, STOCK_TRIM.glass.metalness, STOCK_TRIM.glass.roughness] },
    uPearl: { value: [0, 0, 0, 0] }, uDecal: { value: [0, NO_BAND, 0, NO_BAND] }, uSill: { value: [0, 0] },
    uLive: { value: null }, uLacquer: { value: [0, 0, 0, 0] }, uLamps: { value: [0, 0, 1] }, uUpright: { value: new Matrix3() },
    uLampA: { value: new Color() }, uLampB: { value: new Color() }, uLampC: { value: new Color() },
  };
  bloomGuard(m); const guard = m.onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    guard(shader, renderer);
    for (const [from, to] of CAR_PATCH.vertex) { if (!shader.vertexShader.includes(from)) throw new Error('carMaterial: vertex shader line not found: ' + from); shader.vertexShader = shader.vertexShader.replace(from, to); }
    for (const [from, to] of CAR_PATCH.fragment) { if (!shader.fragmentShader.includes(from)) throw new Error('carMaterial: fragment shader line not found: ' + from); shader.fragmentShader = shader.fragmentShader.replace(from, to); }
    Object.assign(shader.uniforms, u);
  };
  m.customProgramCacheKey = () => 'carMaterial';
  m.userData.car = u;
  if (opacity < 1) { m.transparent = true; m.opacity = opacity; m.depthWrite = false; }
  return m;
}
/**
 * The see-through glass of a car whose solid material is `main`, one material per opacity. It shares main's uniforms, so
 * setLivery and setLamps on `main` reach it; it is kept with `main`, recycled with it and freed with it.
 */
export function paneMaterial(main, opacity) {
  const panes = main.userData.panes || (main.userData.panes = new Map()); let p = panes.get(opacity);
  if (!p) { p = createCarMaterial({ share: main, opacity }); panes.set(opacity, p); main.addEventListener('dispose', () => p.dispose()); }
  p.envMap = main.envMap; p.envMapIntensity = main.envMapIntensity;
  return p;
}
/**
 * livery: { primary, secondary, metalness, roughness, metalness2?, roughness2?, pearl?, accent?, rim?, glass?, decal? } (hex colours).
 * The first four are a livery in its finish (loadouts.liveryOf); the rest is what loadouts.paintOf adds for a build:
 *   pearl 0..1; accent a hex colour (default: secondary); rim and glass { color, metalness, roughness }; decal { bands: [[x, halfWidth], ...up to 2], sill: y | null }.
 * Every value is written on every call, so a recycled material never keeps the last car's look.
 */
export function setLivery(material, livery) {
  const u = material.userData.car, rim = livery.rim || STOCK_TRIM.rim, glass = livery.glass || STOCK_TRIM.glass, decal = livery.decal || {}, bands = decal.bands || [];
  u.uPaintA.value.set(livery.primary); u.uPaintB.value.set(livery.secondary);
  u.uPaintMR.value = [livery.metalness, livery.roughness, livery.metalness2 ?? livery.metalness, livery.roughness2 ?? livery.roughness];
  u.uRim.value.set(rim.color); u.uGlass.value.set(glass.color); u.uAccent.value.set(livery.accent ?? livery.secondary);
  u.uTrimMR.value = [rim.metalness, rim.roughness, glass.metalness, glass.roughness];
  // the pearl's second tone: the main colour a twelfth of the colour wheel on and lighter
  const k = livery.pearl || 0; _c.set(livery.primary).getHSL(_hsl); _c.setHSL((_hsl.h + 0.08) % 1, Math.max(_hsl.s, 0.45), Math.min(0.80, _hsl.l + 0.20));
  u.uPearl.value = [_c.r, _c.g, _c.b, k];
  const b0 = bands[0], b1 = bands[1];
  u.uDecal.value = [b0 ? b0[0] : 0, b0 ? b0[1] : NO_BAND, b1 ? b1[0] : 0, b1 ? b1[1] : NO_BAND];
  u.uSill.value = typeof decal.sill === 'number' ? [decal.sill, 1] : [0, 0];
  setLacquer(material, null);
}
/**
 * A clear coat that mirrors `cube`, a cube texture of what stands round the car (render/liveReflections.js); null takes it off.
 * matrix: the car's place; driven: metres along the road; lamps: how bright the lamps over the road are; shade: how light the
 * paint is under the coat. Called every frame.
 */
export function setLacquer(material, cube, { matrix = null, driven = 0, lamps = 0, shade = 1 } = {}) {
  const u = material.userData.car;
  u.uLive.value = cube; u.uLacquer.value = cube ? LACQUER_LOOK : NO_LACQUER;
  u.uLamps.value[0] = driven % LAMP_GAP; u.uLamps.value[1] = lamps; u.uLamps.value[2] = shade;
  if (matrix) u.uUpright.value.setFromMatrix4(matrix).transpose();
}
/**
 * Lamp colours by luminance: head, tail and the accent palette colour.
 * `brake` 0..1 raises the tail lamps from running level to braking level; `hazard` 0..1 replaces tail and accent by the amber
 * hazard colour at that level and switches the head lamps off (Limp Mode); `k` scales everything (0 = lamps off).
 */
export function setLamps(material, glowHex, { k = 1, brake = 0, hazard = -1 } = {}) {
  const u = material.userData.car;
  if (hazard >= 0) { u.uLampA.value.setScalar(0); glowColor(LAMP_HAZARD, CAR_GLOW.hazard * hazard * k, u.uLampB.value); u.uLampC.value.copy(u.uLampB.value); return; }
  glowColor(LAMP_HEAD, CAR_GLOW.head * k, u.uLampA.value); glowColor(LAMP_TAIL, (CAR_GLOW.tail + (CAR_GLOW.brake - CAR_GLOW.tail) * brake) * k, u.uLampB.value); glowColor(glowHex, CAR_GLOW.accent * k, u.uLampC.value);
}
/** The ghost's hologram: one unlit additive material for every mesh of the car. */
export function createGhostMaterial(glowHex) {
  const m = new MeshBasicMaterial({ color: glowColor(glowHex, CAR_GLOW.ghost), transparent: true, opacity: 0.3, blending: AdditiveBlending, depthWrite: false });
  m.userData.glow = true; return m;
}
