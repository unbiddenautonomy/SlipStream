// The one lit material of a garage car, and the surface table its geometry is tagged with.
// A car body is ONE mesh: every vertex carries its surface (paint slot, metalness, roughness, lamp slot) in two attributes,
// and the material reads the two paint colours and the three lamp colours from uniforms. So a livery change is two colour
// writes, a car is about 18 draw calls instead of 40, and all cars share one shader program.
import { BufferAttribute, Color, MeshStandardMaterial, MeshBasicMaterial, AdditiveBlending } from 'three';
import { bloomGuard, glowColor } from '../render/glow.js';

/**
 * Emitter levels of a car (linear luminance). The bloom threshold is 0.85, so a car at rest has NO halo at all except a small one
 * on its head lamps: tail lamps, accent strips and the cruising exhaust stay below it. Only braking, Limp Mode and a boost cross it.
 */
export const CAR_GLOW = Object.freeze({ head: 1.0, tail: 0.32, brake: 1.0, accent: 0.38, flameCruise: 0.5, flameBoost: 2.2, hazard: 1.0, ghost: 0.4 });
export const LAMP_HEAD = 0xfff0dc, LAMP_TAIL = 0xff1a0a, LAMP_HAZARD = 0xff9a1e;

/** Surfaces. `paint` 1 and 2 are the livery's two colours; `lamp` 1 = head, 2 = tail, 3 = accent (the glow palette). */
export const SURF = Object.freeze({
  paint: { paint: 1 }, paint2: { paint: 2 },
  carbon: { color: 0x17191d, metal: 0.25, rough: 0.48 },
  alloy: { color: 0xb4b7bd, metal: 1.0, rough: 0.30 },
  steel: { color: 0x34373c, metal: 1.0, rough: 0.42 },
  rubber: { color: 0x0f0f10, metal: 0.0, rough: 0.86 },
  glass: { color: 0x05070a, metal: 0.0, rough: 0.04 },
  black: { color: 0x020203, metal: 0.0, rough: 0.95 },
  red: { color: 0xc02a20, metal: 0.0, rough: 0.55 }, yellow: { color: 0xd9a514, metal: 0.0, rough: 0.55 }, white: { color: 0xd8d8d8, metal: 0.0, rough: 0.55 },
  head: { color: 0x101010, metal: 0.0, rough: 0.3, lamp: 1 }, tail: { color: 0x100404, metal: 0.0, rough: 0.3, lamp: 2 }, accent: { color: 0x0a0a0a, metal: 0.0, rough: 0.3, lamp: 3 },
});
const _c = new Color();
/** Write the surface attributes `aTint` (linear rgb) and `aSurf` (paint slot, metalness, roughness, lamp slot) on a geometry. */
export function tag(g, surf) {
  const s = typeof surf === 'string' ? SURF[surf] : surf; if (!s) throw new Error('unknown surface ' + surf);
  const n = g.attributes.position.count, tint = new Float32Array(n * 3), su = new Float32Array(n * 4);
  _c.set(s.color ?? 0xffffff);
  for (let i = 0; i < n; i++) { tint[i * 3] = _c.r; tint[i * 3 + 1] = _c.g; tint[i * 3 + 2] = _c.b; su[i * 4] = s.paint ?? 0; su[i * 4 + 1] = s.metal ?? 0; su[i * 4 + 2] = s.rough ?? 0.5; su[i * 4 + 3] = s.lamp ?? 0; }
  g.setAttribute('aTint', new BufferAttribute(tint, 3)); g.setAttribute('aSurf', new BufferAttribute(su, 4));
  return g;
}

export const CAR_VERT_PARS = 'attribute vec3 aTint;\nattribute vec4 aSurf;\nvarying vec3 vTint;\nvarying vec4 vSurf;\n';
export const CAR_FRAG_PARS = 'uniform vec3 uPaintA;\nuniform vec3 uPaintB;\nuniform vec4 uPaintMR;\nuniform vec3 uLampA;\nuniform vec3 uLampB;\nuniform vec3 uLampC;\nvarying vec3 vTint;\nvarying vec4 vSurf;\n';
/** [needle, replacement] pairs. Each needle must occur in three's standard shader; the material throws if one is missing. */
export const CAR_PATCH = Object.freeze({
  vertex: [
    ['#include <common>', '#include <common>\n' + CAR_VERT_PARS],
    ['#include <begin_vertex>', '#include <begin_vertex>\n\tvTint = aTint;\n\tvSurf = aSurf;'],
  ],
  fragment: [
    ['#include <common>', '#include <common>\n' + CAR_FRAG_PARS],
    ['#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb = vSurf.x < 0.5 ? vTint : ( vSurf.x < 1.5 ? uPaintA : uPaintB );'],
    ['#include <roughnessmap_fragment>', 'float roughnessFactor = vSurf.x < 0.5 ? vSurf.z : ( vSurf.x < 1.5 ? uPaintMR.y : uPaintMR.w );'],
    ['#include <metalnessmap_fragment>', 'float metalnessFactor = vSurf.x < 0.5 ? vSurf.y : ( vSurf.x < 1.5 ? uPaintMR.x : uPaintMR.z );'],
    ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance = emissive * ( vSurf.w < 0.5 ? vec3( 0.0 ) : ( vSurf.w < 1.5 ? uLampA : ( vSurf.w < 2.5 ? uLampB : uLampC ) ) );'],
  ],
});

/**
 * The car material: a bloom-guarded MeshStandardMaterial whose base colour, metalness, roughness and emission come from the
 * surface attributes. `emissive` stays white and `emissiveIntensity` stays the lamp master (the art check sets it to 0).
 * Returns the material; its paint and lamp colours are set with setLivery and setLamps.
 */
export function createCarMaterial({ envMap = null, envMapIntensity = 1 } = {}) {
  const m = new MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1, envMap, envMapIntensity });
  const u = { uPaintA: { value: new Color(0xffffff) }, uPaintB: { value: new Color(0x202020) }, uPaintMR: { value: [0.85, 0.22, 0.85, 0.22] }, uLampA: { value: new Color() }, uLampB: { value: new Color() }, uLampC: { value: new Color() } };
  bloomGuard(m); const guard = m.onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    guard(shader, renderer);
    for (const [from, to] of CAR_PATCH.vertex) { if (!shader.vertexShader.includes(from)) throw new Error('carMaterial: vertex shader line not found: ' + from); shader.vertexShader = shader.vertexShader.replace(from, to); }
    for (const [from, to] of CAR_PATCH.fragment) { if (!shader.fragmentShader.includes(from)) throw new Error('carMaterial: fragment shader line not found: ' + from); shader.fragmentShader = shader.fragmentShader.replace(from, to); }
    Object.assign(shader.uniforms, u);
  };
  m.customProgramCacheKey = () => 'carMaterial';
  m.userData.car = u;
  return m;
}
/** livery: { primary, secondary, metalness, roughness, metalness2?, roughness2? } (hex colours). */
export function setLivery(material, livery) {
  const u = material.userData.car; u.uPaintA.value.set(livery.primary); u.uPaintB.value.set(livery.secondary);
  u.uPaintMR.value = [livery.metalness, livery.roughness, livery.metalness2 ?? livery.metalness, livery.roughness2 ?? livery.roughness];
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
