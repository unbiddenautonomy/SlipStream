// src/render/glow.js — the glow rule (Stage 2 prompt section 6.2). Port of the reference web/glow.js as it stands.
// Pure except bloomGuard, which only patches a material object.
//
// UnrealBloomPass thresholds on LUMINANCE (0.85), so a saturated red, blue or purple at unit intensity never blooms while
// a cyan or a white does. Every emitter is therefore given the luminance it must have, never "a colour times an intensity".
import { Color } from 'three';

/** The weights three's luminance() uses (linear sRGB). */
export const LUMA = Object.freeze([0.2126729, 0.7151522, 0.0721750]);

/** Lit light is scaled down to this luminance, which is below the bloom threshold. */
export const BLOOM_GUARD_CAP = 0.8;

/** The one table of emitter levels (linear luminance). Above 0.85 a surface blooms, below it never does. */
export const GLOW = Object.freeze({
  rail: 1.1, deckLine: 0.30,                                   // curb light strips and keel ribs; lane and edge lines of the deck
  padFar: 1.25, padNear: 0.63, gapCap: 1.3, gapCapPaint: 0.3, startLine: 0.8, gridBox: 0.5,
  obstaclePaint: 0.22, obstaclePaintWarn: 0.5, laserLine: 0.3,
  gateNext: 1.5, gate: 0.4,                                    // the line of a jet race's next gate, and of the others
  signLit: 1.25, signDim: 0.25,
  danger: 1.5, marker: 1.1, telegraph: 0.5, field: 0.35,       // obstacle roles DANGER, MARK, WARN, FIELD
  landmarkFar: 0.7, landmarkNear: 0.3, sceneryLight: 0.45,
  shipLight: 1.6, flameIdle: 1.3, flameBoost: 2.2, ghost: 0.45,
  bolt: 2.0, seeker: 1.8, mine: 1.6, aegisRim: 1.2, aegisBody: 0.35, spark: 1.6, shockRing: 1.2,
  speedLine: 0.5, visorHud: 0.8, lockMark: 1.0,
});

/**
 * Draw order of the layers that do not write depth. Opaque meshes keep the default 0. Every transparent material of
 * Stage 2 has depthWrite false and one of these numbers, so the order never depends on the distance sort.
 */
export const RENDER_ORDER = Object.freeze({ sky: -10, paint: 2, signBoard: 3, shadow: 4, glass: 5, curtain: 6, effect: 7, speedLine: 8, visorBack: 20, visorHud: 21, lockMark: 22 });

/** Linear luminance of a THREE.Color (three converts hex colours to linear on input). */
export function luminance(color) { return LUMA[0] * color.r + LUMA[1] * color.g + LUMA[2] * color.b; }

/** The hue of `hex`, scaled so that its linear luminance is `target`. */
export function glowColor(hex, target, out = new Color()) {
  out.set(hex);
  return out.multiplyScalar(target / Math.max(luminance(out), 0.02));
}

const _c = new Color();
/** The factor that brings `hex` to luminance `target`: for emissiveIntensity over an emissive map painted in `hex`. */
export function glowGain(hex, target) { return target / Math.max(luminance(_c.set(hex)), 0.02); }

// Bloom guard: the lit (non-emissive) light of a MeshStandardMaterial is scaled down to a luminance cap below the bloom
// threshold, and the emissive light is left alone. So a sun glint on metal cannot bloom, and an emitter still does.
export const GUARD_FROM = 'vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;';
export const GUARD_TO = 'vec3 litOnly = totalDiffuse + totalSpecular;\n\tif ( isnan( litOnly.r + litOnly.g + litOnly.b ) ) litOnly = vec3( 0.0 );\n\tlitOnly *= min( 1.0, uBloomGuard / max( luminance( litOnly ), 1e-5 ) );\n\tvec3 outgoingLight = litOnly + totalEmissiveRadiance;';

/** Patches a MeshStandardMaterial (and no other kind) and returns it. */
export function bloomGuard(material, cap = BLOOM_GUARD_CAP) {
  material.onBeforeCompile = (shader) => {
    if (!shader.fragmentShader.includes(GUARD_FROM)) throw new Error('bloomGuard: shader line not found');
    shader.uniforms.uBloomGuard = { value: cap };
    shader.fragmentShader = 'uniform float uBloomGuard;\n' + shader.fragmentShader.replace(GUARD_FROM, GUARD_TO);
  };
  material.customProgramCacheKey = () => 'bloomGuard';
  return material;
}
