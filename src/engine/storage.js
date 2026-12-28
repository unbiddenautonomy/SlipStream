// src/engine/storage.js — the only module that touches localStorage (plan 04 section 4.3; 01 item D5).
//
// Versioned JSON (every stored value carries v: 1), try/catch around every access, and an in-memory fallback:
//   get(key, fallback)   the parsed value, or fallback when missing, unparsable or not v 1. Never throws.
//   set(key, value)      true when written to localStorage; false when the write threw (quota, private mode) or there is
//                        no localStorage, and then the value is kept in memory so a later get still returns it.
//   remove(key)          never throws.
//   isPersistent()       false while running on the in-memory fallback or holding a value whose write failed.
// The backend is chosen when the storage is created: localStorage if a write-and-remove probe succeeds, otherwise a
// Map. Every engine module therefore runs under Node. createStorage(backend) lets tests hand in their own backend.
import { STORAGE_KEYS } from '../contracts.js';
import { OPTION_KEYS, optionValue } from './roadOptions.js';

const PROBE = 'slipstream.v1.probe';

function probe(ls) {
  if (!ls) return false;
  try { ls.setItem(PROBE, '1'); ls.removeItem(PROBE); return true; } catch { return false; }
}

export function createStorage(ls = globalThis.localStorage) {
  const backend = probe(ls) ? ls : null;
  const memory = new Map();                     // key -> JSON text that is not in localStorage
  return {
    get(key, fallback) {
      let text = memory.has(key) ? memory.get(key) : null;
      if (text === null && backend) { try { text = backend.getItem(key); } catch { text = null; } }
      if (text === null || text === undefined) return fallback;
      try {
        const v = JSON.parse(text);
        return v !== null && typeof v === 'object' && v.v === 1 ? v : fallback;
      } catch { return fallback; }
    },
    set(key, value) {
      let text;
      try { text = JSON.stringify(value); } catch { return false; }
      if (text === undefined) return false;
      if (backend) {
        try { backend.setItem(key, text); memory.delete(key); return true; } catch { /* quota exceeded or private mode */ }
      }
      memory.set(key, text);
      return false;
    },
    remove(key) {
      memory.delete(key);
      if (backend) { try { backend.removeItem(key); } catch { /* nothing to do */ } }
    },
    isPersistent() { return backend !== null && memory.size === 0; },
  };
}

/** The game's storage. */
export const storage = createStorage();

// ------------------------------------------------------------------------------------------------ stored shapes (04 §4.3)
export const DEFAULT_SETTINGS = Object.freeze({
  v: 1, cameraMode: 'CHASE', muted: false, volume: 0.8, music: true, musicVolume: 0.6, reducedMotion: false, ghost: true,
  mode: 'speed', laps: 3, aiCount: 7, aiSkill: 0.6, lastRecipeId: 'cyber_grid-novice-01', raceCounter: 0,
  // Stage 4: the vehicle class and the jet settings (prompt 8.9); levelCamera: the jet's views stay nearly level in a turn
  vehicle: 'car', flightAssist: true, invertPitch: false, doubleTapRoll: true, rollCamera: 'steady', levelCamera: true,
  // the phone: what steers, and whether leaning it is a car's gas and brake; gas held or by itself from GO, arrows for the
  // stick, mirrored sides, the buttons' size, and whether the card that names the controls was shown for each vehicle
  controlMode: 'touch', tiltGas: false, touchThrottle: 'hold', touchSteer: 'stick', touchSwap: false, touchScale: 1, seenCarCard: false, seenJetCard: false, haptics: true,
  // the paint the player chose to keep when a rival looked like their car: not asked again for this paint
  keptPaint: '',
  // the player's own race rules, shares of the standard (roadOptions.js has the limits)
  roadWidth: 1, topSpeed: 1, obstacles: 1,
});
/** Settings whose value is one of a few words: anything else is the default. */
const SETTING_WORDS = Object.freeze({ vehicle: Object.freeze(['car', 'jet']), rollCamera: Object.freeze(['steady', 'spin']), controlMode: Object.freeze(['touch', 'tilt']), touchSteer: Object.freeze(['stick', 'arrows']), touchThrottle: Object.freeze(['hold', 'auto']) });
/** The sizes of the on-screen buttons. */
export const TOUCH_SCALES = Object.freeze([0.85, 1, 1.15, 1.3]);

/** Settings with every missing or mistyped field at its default. */
export function loadSettings(st = storage) {
  const s = st.get(STORAGE_KEYS.settings, null), out = { ...DEFAULT_SETTINGS };
  if (s) for (const k of Object.keys(DEFAULT_SETTINGS)) if (typeof s[k] === typeof DEFAULT_SETTINGS[k]) out[k] = s[k];
  for (const [k, words] of Object.entries(SETTING_WORDS)) if (!words.includes(out[k])) out[k] = DEFAULT_SETTINGS[k];
  if (!TOUCH_SCALES.includes(out.touchScale)) out.touchScale = DEFAULT_SETTINGS.touchScale;
  for (const k of OPTION_KEYS) out[k] = optionValue(k, out[k]);
  return out;
}
export function saveSettings(settings, st = storage) { return st.set(STORAGE_KEYS.settings, { ...settings, v: 1 }); }

export const CUSTOM_TRACKS_MAX = 50;
/** Saved custom recipes, newest first. */
export function loadCustomTracks(st = storage) {
  const c = st.get(STORAGE_KEYS.customTracks, null);
  return c && Array.isArray(c.tracks) ? c.tracks : [];
}
/**
 * Put a recipe at the front of the custom-track list: no two entries share a key, at most 50 kept. `keyOf` is
 * catalog.trackKey (passed in so the engine does not import the catalog).
 */
export function addCustomTrack(recipe, keyOf, st = storage) {
  const key = keyOf(recipe);
  const tracks = [recipe, ...loadCustomTracks(st).filter((r) => keyOf(r) !== key)].slice(0, CUSTOM_TRACKS_MAX);
  st.set(STORAGE_KEYS.customTracks, { v: 1, tracks });
  return tracks;
}

/** { lapTime, totalTime } of a track, or null. */
export function loadBest(key, st = storage) {
  const b = st.get(STORAGE_KEYS.bestLaps, null);
  return b && b.laps && b.laps[key] ? b.laps[key] : null;
}
/** Keep the better of the stored and the given times (null leaves a time as it is). Returns { lapTime, totalTime, improvedLap }. */
export function recordBest(key, { lapTime = null, totalTime = null }, st = storage) {
  const b = st.get(STORAGE_KEYS.bestLaps, null), laps = b && b.laps && typeof b.laps === 'object' ? { ...b.laps } : {};
  const old = laps[key] || { lapTime: null, totalTime: null };
  const better = (x, y) => (x !== null && Number.isFinite(x) && (y === null || x < y));
  const improvedLap = better(lapTime, old.lapTime);
  const entry = { lapTime: improvedLap ? lapTime : old.lapTime, totalTime: better(totalTime, old.totalTime) ? totalTime : old.totalTime };
  laps[key] = entry;
  st.set(STORAGE_KEYS.bestLaps, { v: 1, laps });
  return { ...entry, improvedLap };
}
