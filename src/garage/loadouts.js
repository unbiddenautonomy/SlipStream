// src/garage/loadouts.js — liveries, glow palettes, the stored loadout and the rivals' builds (Stage 3 prompt section 6.2).
// Pure data and pure functions: no three.js, no DOM, no storage.
import { mulberry32, hash32, randInt } from '../engine/prng.js';
import { SLOTS, PARTS, DEFAULT_PARTS, partsOf } from './carParts.js';

/** Two-tone metallic liveries: `primary` on the body, `secondary` on wings, reactor housing, mirrors and callipers. */
export const LIVERIES = Object.freeze({
  arctic_silver: { name: 'Arctic Silver', primary: 0xc9ced6, secondary: 0x1b1d21 },
  graphite: { name: 'Graphite', primary: 0x3a3e45, secondary: 0xc7481e },
  racing_red: { name: 'Racing Red', primary: 0xb5121b, secondary: 0x1a1a1c },
  cobalt_blue: { name: 'Cobalt Blue', primary: 0x1546a0, secondary: 0xdfe3e8 },
  british_green: { name: 'British Green', primary: 0x0f4a34, secondary: 0xd8c27a },
  sunset_orange: { name: 'Sunset Orange', primary: 0xd9661a, secondary: 0x1a1c20 },
  pearl_white: { name: 'Pearl White', primary: 0xe9e6df, secondary: 0x1f4fa3 },
  midnight_violet: { name: 'Midnight Violet', primary: 0x2b1e58, secondary: 0xbfc3ca },
});
/** Every livery is the same metallic paint (the Stage 3 brief): only the two colours differ. */
export const PAINT = Object.freeze({ metalness: 0.85, roughness: 0.22 });
/** Glow palettes: the colour of the accent strips, the rim rings, the exhaust and the trails. */
export const GLOWS = Object.freeze({
  ice: { name: 'Ice', color: 0x9fe8ff }, amber: { name: 'Amber', color: 0xffb347 }, ion_blue: { name: 'Ion Blue', color: 0x4aa8ff },
  ember: { name: 'Ember', color: 0xff5a3c }, lime: { name: 'Lime', color: 0x9dff6a }, violet: { name: 'Violet', color: 0xb08cff },
});
export const LIVERY_IDS = Object.freeze(Object.keys(LIVERIES));
export const GLOW_IDS = Object.freeze(Object.keys(GLOWS));
/** The starter build. Its six ids are never locked: Stage 5 must answer isUnlocked(...) = true for them. */
export const DEFAULT_LOADOUT = Object.freeze({ parts: DEFAULT_PARTS, liveryId: 'arctic_silver', glowId: 'ice' });
export const STARTER = Object.freeze({ part: Object.freeze(Object.values(DEFAULT_PARTS)), livery: Object.freeze([DEFAULT_LOADOUT.liveryId]), glow: Object.freeze([DEFAULT_LOADOUT.glowId]) });
export const STORED_VERSION = 1;

/** The livery record a car material takes: { primary, secondary, metalness, roughness }. Unknown ids (and 'stock') give the default. */
export const liveryOf = (id) => ({ ...(LIVERIES[id] || LIVERIES[DEFAULT_LOADOUT.liveryId]), ...PAINT });
export const glowOf = (id) => (GLOWS[id] || GLOWS[DEFAULT_LOADOUT.glowId]).color;

/**
 * A valid loadout from anything: a stored object, a shared code of Stage 5, the contract's stock loadout. Every id that is
 * unknown, belongs to another slot or is locked is replaced by the starter id of its slot. Never throws.
 * isUnlocked(kind, id) is ProgressionHooks.isUnlocked with the kinds 'part', 'livery' and 'glow'.
 */
export function sanitizeLoadout(raw, isUnlocked = () => true) {
  const src = raw && typeof raw === 'object' ? raw : {}, p = src.parts && typeof src.parts === 'object' ? src.parts : {}, parts = {};
  const ok = (kind, id) => STARTER[kind].includes(id) || isUnlocked(kind, id) === true;
  for (const slot of SLOTS) { const id = p[slot]; parts[slot] = typeof id === 'string' && Object.hasOwn(PARTS, id) && PARTS[id].slot === slot && ok('part', id) ? id : DEFAULT_PARTS[slot]; }
  const liv = src.liveryId, glow = src.glowId;
  return {
    parts,
    liveryId: typeof liv === 'string' && Object.hasOwn(LIVERIES, liv) && ok('livery', liv) ? liv : DEFAULT_LOADOUT.liveryId,
    glowId: typeof glow === 'string' && Object.hasOwn(GLOWS, glow) && ok('glow', glow) ? glow : DEFAULT_LOADOUT.glowId,
  };
}
export const sameLoadout = (a, b) => a.liveryId === b.liveryId && a.glowId === b.glowId && SLOTS.every((s) => a.parts[s] === b.parts[s]);
/** What goes into storage under STORAGE_KEYS.garage, and back out of it. */
export const toStored = (loadout) => ({ v: STORED_VERSION, loadout: { parts: { ...loadout.parts }, liveryId: loadout.liveryId, glowId: loadout.glowId } });
export const fromStored = (stored, isUnlocked) => sanitizeLoadout(stored && stored.v === STORED_VERSION ? stored.loadout : null, isUnlocked);

export const RIVAL_SALT = 0x4c4f4144;      // 'LOAD'
/**
 * The builds of the rivals of one race: `count` loadouts, index = racer id - 1. Deterministic in (seed, raceSeed).
 *   - Parts: each slot deals its parts from shuffled bags, so on a grid of seven every part appears two or three times.
 *     A build that equals the player's or another rival's is repaired by swapping one of its parts with another rival's,
 *     which keeps those counts.
 *   - Paint: the liveries the player is not wearing, shuffled, one each, so no two cars of a grid of eight share a colour.
 *   - Glow: the six palettes, shuffled, in turn. (In a race the rig colours a rival's lamps by RIVAL_GLOWS; this id is for the garage.)
 * `allow(kind, id)` lets Stage 5 keep parts out of the rivals' hands; by default they may use everything.
 * The order of the draws is part of the contract: the liveries, the glows, then one column per slot in SLOTS order.
 */
/**
 * The build the rivals are drawn around (hardening prompt 4.2 c): the player's own in a single race, so no rival wears
 * the player's paint or drives the player's build; the garage's base loadout in a daily, so the seven rival builds and
 * paints depend on the day alone and every player meets the same grid.
 */
export const rivalBasis = (playerLoadout, daily) => (daily ? DEFAULT_LOADOUT : playerLoadout);

export function rivalLoadouts({ seed, raceSeed = 0, count = 7, player = DEFAULT_LOADOUT, allow = () => true }) {
  const rng = mulberry32(hash32(seed >>> 0, raceSeed >>> 0, RIVAL_SALT));
  const shuffle = (list) => { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = randInt(rng, i + 1), t = a[i]; a[i] = a[j]; a[j] = t; } return a; };
  const pool = (list, fallback) => (list.length ? list : [fallback]);
  const liveries = shuffle(pool(LIVERY_IDS.filter((id) => id !== player.liveryId && allow('livery', id)), DEFAULT_LOADOUT.liveryId));
  const glows = shuffle(GLOW_IDS);
  const col = {};
  for (const slot of SLOTS) { const ids = pool(partsOf(slot).filter((id) => allow('part', id)), DEFAULT_PARTS[slot]), c = []; while (c.length < count) c.push(...shuffle(ids)); c.length = count; col[slot] = c; }
  const key = (i) => SLOTS.map((s) => col[s][i]).join('|'), mine = SLOTS.map((s) => player.parts[s]).join('|');
  const taken = (i) => { const k = key(i); if (k === mine) return true; for (let j = 0; j < count; j++) if (j !== i && key(j) === k) return true; return false; };
  for (let i = 0; i < count; i++) {
    if (!taken(i)) continue;
    repair: for (const slot of SLOTS) for (let d = 1; d < count; d++) {
      const j = (i + d) % count, c = col[slot]; if (c[i] === c[j]) continue;
      let t = c[i]; c[i] = c[j]; c[j] = t;
      if (!taken(i) && !taken(j)) break repair;
      t = c[i]; c[i] = c[j]; c[j] = t;
    }
  }
  const out = [];
  for (let i = 0; i < count; i++) { const parts = {}; for (const slot of SLOTS) parts[slot] = col[slot][i]; out.push({ parts, liveryId: liveries[i % liveries.length], glowId: glows[i % glows.length] }); }
  return out;
}
