// src/render/quality.js — render quality levels (Stage 2 prompt section 6.1). Pure: Node tests every function.
//
// A level caps the pixel ratio and the pixel count (the pixel budget is why a 4K monitor does not draw 8 million pixels
// four times over), picks the MSAA samples of the composer's target, the scenery density, the speed-line count, the
// texture anisotropy and the size of the sun's shadow map (0: no cast shadows; sunShadow.js). The level names are QUALITY_LEVELS of src/contracts.js.
import { QUALITY_LEVELS } from '../contracts.js';

export const QUALITY_PROFILES = Object.freeze({
  LOW: Object.freeze({ id: 'LOW', pixelRatioCap: 1.0, pixelBudget: 2.1e6, msaaSamples: 0, density: 0.35, speedStreaks: 150, anisotropy: 2, shadowMap: 0 }),
  MEDIUM: Object.freeze({ id: 'MEDIUM', pixelRatioCap: 1.5, pixelBudget: 4.7e6, msaaSamples: 2, density: 0.70, speedStreaks: 400, anisotropy: 8, shadowMap: 2048 }),
  HIGH: Object.freeze({ id: 'HIGH', pixelRatioCap: 2.0, pixelBudget: 8.3e6, msaaSamples: 4, density: 1.00, speedStreaks: 800, anisotropy: 16, shadowMap: 4096 }),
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

/**
 * LOW on a phone (mobile plan 8.3). A phone's screen is small and three times as dense, so LOW's ratio of 1.0 draws a
 * blurred quarter megapixel there. It may draw at a ratio of 2, inside a budget a phone's GPU can fill.
 */
export const PHONE_LOW = Object.freeze({ ...QUALITY_PROFILES.LOW, pixelRatioCap: 2.0, pixelBudget: 1.2e6 });
/** The profile of a level: a computer's, or with `phone` a touch device's. */
export const profileFor = (level, phone = false) => (phone && resolveQuality(level) === 'LOW' ? PHONE_LOW : QUALITY_PROFILES[resolveQuality(level)]);

/** The pixel ratio a level draws at, for a CSS size and the device's pixel ratio, times `scale`. Never below 0.5. */
export function effectivePixelRatio(profile, devicePixelRatio, cssW, cssH, scale = 1) {
  return Math.max(0.5, Math.min(devicePixelRatio, profile.pixelRatioCap, Math.sqrt(profile.pixelBudget / (cssW * cssH))) * scale);
}

/**
 * Automatic resolution for phones (mobile plan 8.3): a race that runs slowly is drawn with fewer pixels, and gets them
 * back when it runs well. Under LOW_FPS for LOW_TIME seconds: one step down, to the floor at most. Over HIGH_FPS for
 * HIGH_TIME seconds: one step up, UPS times in a race at most, so it cannot swing. At the floor and still no faster
 * than at full size, the picture's size is not what holds the race back (a display in a 30 Hz power-saving mode, a busy
 * processor): the full size comes back and stays.
 */
export const AUTO_RES = Object.freeze({ LOW_FPS: 50, HIGH_FPS: 58, LOW_TIME: 3, HIGH_TIME: 10, STEP: 0.85, FLOOR: 0.6, UPS: 2, GAIN: 1.1 });
export const createResolutionState = () => ({ scale: 1, low: 0, high: 0, ups: 0, from: 0, off: false });
/** One drawn frame: `fps` smoothed, `dt` in seconds. Returns the scale to draw at. */
export function resolutionStep(s, fps, dt) {
  const A = AUTO_RES;
  if (s.off) return s.scale;
  if (fps < A.LOW_FPS) {
    s.high = 0; s.low += dt;
    if (s.low >= A.LOW_TIME) {
      s.low = 0;
      if (s.scale === 1) s.from = fps;
      if (s.scale > A.FLOOR) s.scale = Math.max(A.FLOOR, s.scale * A.STEP);
      else if (fps < s.from * A.GAIN) { s.scale = 1; s.off = true; }
    }
  } else if (fps > A.HIGH_FPS) {
    s.low = 0; s.high += dt;
    if (s.high >= A.HIGH_TIME) { s.high = 0; if (s.scale < 1 && s.ups < A.UPS) { s.scale = Math.min(1, s.scale / A.STEP); s.ups += 1; } }
  } else { s.low = 0; s.high = 0; }
  return s.scale;
}

/** MSAA samples for a drawing buffer of `drawnPixels` pixels. */
export function effectiveSamples(profile, drawnPixels) {
  return drawnPixels > MSAA_PIXEL_LIMIT ? Math.min(profile.msaaSamples, 2) : profile.msaaSamples;
}
