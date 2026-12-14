// src/render/quality.js — render quality levels (Stage 2 prompt section 6.1). Pure: Node tests every function.
//
// A level caps the pixel ratio and the pixel count (the pixel budget is why a 4K monitor does not draw 8 million pixels
// four times over), picks the MSAA samples of the composer's target, the scenery density, the speed-line count and the
// texture anisotropy. The level names are QUALITY_LEVELS of src/contracts.js.
import { QUALITY_LEVELS } from '../contracts.js';

export const QUALITY_PROFILES = Object.freeze({
  LOW: Object.freeze({ id: 'LOW', pixelRatioCap: 1.0, pixelBudget: 2.1e6, msaaSamples: 0, density: 0.35, speedStreaks: 150, anisotropy: 2 }),
  MEDIUM: Object.freeze({ id: 'MEDIUM', pixelRatioCap: 1.5, pixelBudget: 4.7e6, msaaSamples: 2, density: 0.70, speedStreaks: 400, anisotropy: 8 }),
  HIGH: Object.freeze({ id: 'HIGH', pixelRatioCap: 2.0, pixelBudget: 8.3e6, msaaSamples: 4, density: 1.00, speedStreaks: 800, anisotropy: 16 }),
});

/** Above this many drawn pixels a level uses at most 2 MSAA samples. */
export const MSAA_PIXEL_LIMIT = 5.0e6;

/** 'low' | 'LOW' | 'Medium' … -> a QualityLevel; anything else -> 'MEDIUM'. */
export function resolveQuality(value) {
  const v = typeof value === 'string' ? value.toUpperCase() : '';
  return QUALITY_LEVELS.includes(v) ? v : 'MEDIUM';
}

/** LOW -> MEDIUM -> HIGH -> LOW. */
export function nextQuality(level) {
  const k = QUALITY_LEVELS.indexOf(resolveQuality(level));
  return QUALITY_LEVELS[(k + 1) % QUALITY_LEVELS.length];
}

/** The pixel ratio a level draws at, for a CSS size and the device's pixel ratio. Never below 0.5. */
export function effectivePixelRatio(profile, devicePixelRatio, cssW, cssH) {
  return Math.max(0.5, Math.min(devicePixelRatio, profile.pixelRatioCap, Math.sqrt(profile.pixelBudget / (cssW * cssH))));
}

/** MSAA samples for a drawing buffer of `drawnPixels` pixels. */
export function effectiveSamples(profile, drawnPixels) {
  return drawnPixels > MSAA_PIXEL_LIMIT ? Math.min(profile.msaaSamples, 2) : profile.msaaSamples;
}
