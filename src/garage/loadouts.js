// src/garage/loadouts.js — liveries, glow palettes, the stored loadout and the rivals' builds (Stage 3 prompt section 6.2).
// Pure data and pure functions: no three.js, no DOM, no storage.
import { mulberry32, hash32, randInt } from '../engine/prng.js';
import { CAR_LOOK_SLOTS } from '../contracts.js';
import { SLOTS, PARTS, DEFAULT_PARTS, partsFor, ownPart, fits, fallbackPart, sanitizeKit } from './carParts.js';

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
  ceramic_white: { name: 'Ceramic White', primary: 0xe9ebee, secondary: 0x15171a },      // the white hypercar's own: white over carbon
  emerald_green: { name: 'Emerald', primary: 0x0f6b40, secondary: 0x15171a },            // the green prototype's own: deep emerald over carbon
  // the metallics (METALLIC_IDS): what a look-alike is repainted in (lookAlikes.js), each one far from every other paint here
  solar_gold: { name: 'Solar Gold', primary: 0xcfa03a, secondary: 0x1a1a1c },
  rose_gold: { name: 'Rose Gold', primary: 0xcb8f8d, secondary: 0x241c20 },
  glacier_blue: { name: 'Glacier Blue', primary: 0x6fb2de, secondary: 0x14202c },
  petrol_teal: { name: 'Petrol Teal', primary: 0x0e8a92, secondary: 0xd6dade },
  magenta_flare: { name: 'Magenta Flare', primary: 0x9c2487, secondary: 0x17131b },
  volt_lime: { name: 'Volt Lime', primary: 0x86c232, secondary: 0x16191a },
  bronze: { name: 'Bronze', primary: 0x7d5a30, secondary: 0xe0d2b4 },
  amethyst: { name: 'Amethyst', primary: 0x8a74cf, secondary: 0x1a1826 },
});
/** The metallic paints a look-alike is repainted in. Free for the player, and never dealt to a rival by rivalLoadouts. */
export const METALLIC_IDS = Object.freeze(['solar_gold', 'rose_gold', 'glacier_blue', 'petrol_teal', 'magenta_flare', 'volt_lime', 'bronze', 'amethyst']);
/** Every livery is the same metallic paint (the Stage 3 brief): only the two colours differ. */
export const PAINT = Object.freeze({ metalness: 0.85, roughness: 0.22 });
/** Glow palettes: the colour of the accent strips, the rim rings, the exhaust and the trails. */
export const GLOWS = Object.freeze({
  ice: { name: 'Ice', color: 0x9fe8ff }, amber: { name: 'Amber', color: 0xffb347 }, ion_blue: { name: 'Ion Blue', color: 0x4aa8ff },
  ember: { name: 'Ember', color: 0xff5a3c }, lime: { name: 'Lime', color: 0x9dff6a }, violet: { name: 'Violet', color: 0xb08cff },
});
/**
 * Looks that need no fitting (contract set 8): one table per CAR_LOOK_SLOTS entry. They are settings of the shared car
 * material and of the trail effect, so every one works on every part. The first id of a table is the default and gives
 * the car exactly the look it had before these slots existed.
 *   finish  how the paint reflects: metalness and roughness of both livery colours; `pearl` 0..1 adds a second tone
 *           that shows where the body turns away from the eye
 *   accent  the colour of small painted details (brake callipers; `ss_accent` of a saved part file): `trim: true`
 *           takes the livery's second colour instead
 *   rims    colour, metalness and roughness of the wheel rims; `body: true` takes the livery's main colour instead
 *   tint    colour, metalness and roughness of the windows
 *   decal   bands of the livery's second colour on the body paint, in car space (metres): `bands` is up to two
 *           [centre x, half width] stripes running nose to tail, `sill` the height below which the body is banded
 *   trail   the colour of the exhaust flame and the light trails: a GLOWS id, or 'match' for the fitted glow colour
 */
export const LOOKS = Object.freeze({
  finish: Object.freeze({
    metallic: { name: 'Metallic', metalness: 0.85, roughness: 0.22, pearl: 0 },
    gloss: { name: 'Gloss', metalness: 0.10, roughness: 0.10, pearl: 0 },
    satin: { name: 'Satin', metalness: 0.60, roughness: 0.42, pearl: 0 },
    matte: { name: 'Matte', metalness: 0.25, roughness: 0.68, pearl: 0 },
    pearl: { name: 'Pearl', metalness: 0.50, roughness: 0.16, pearl: 0.5 },
    chrome: { name: 'Chrome', metalness: 1.00, roughness: 0.05, pearl: 0 },
  }),
  accent: Object.freeze({
    trim: { name: 'Match Trim', color: 0xffffff, trim: true },
    teal: { name: 'Teal', color: 0x12b5a6 }, red: { name: 'Red', color: 0xc8201a }, yellow: { name: 'Yellow', color: 0xe0b010 }, orange: { name: 'Orange', color: 0xe06a12 },
    blue: { name: 'Blue', color: 0x1c5fd0 }, lime: { name: 'Lime', color: 0x7fd41e }, white: { name: 'White', color: 0xe6e6e6 }, black: { name: 'Black', color: 0x0c0c0e },
  }),
  rims: Object.freeze({
    alloy: { name: 'Alloy', color: 0xb4b7bd, metalness: 1.0, roughness: 0.30 },
    black: { name: 'Gloss Black', color: 0x0c0c0e, metalness: 0.6, roughness: 0.30 },
    gunmetal: { name: 'Gunmetal', color: 0x4a4d53, metalness: 1.0, roughness: 0.36 },
    bronze: { name: 'Bronze', color: 0x9a6a3a, metalness: 1.0, roughness: 0.32 },
    gold: { name: 'Gold', color: 0xd4a640, metalness: 1.0, roughness: 0.24 },
    white: { name: 'White', color: 0xe6e6e6, metalness: 0.1, roughness: 0.40 },
    chrome: { name: 'Chrome', color: 0xe8eaee, metalness: 1.0, roughness: 0.06 },
    body: { name: 'Body Colour', color: 0xffffff, metalness: 0.85, roughness: 0.22, body: true },
  }),
  tint: Object.freeze({
    smoke: { name: 'Smoke', color: 0x05070a, metalness: 0.0, roughness: 0.04 },
    cobalt: { name: 'Cobalt', color: 0x0a2550, metalness: 0.0, roughness: 0.04 },
    amber: { name: 'Amber', color: 0x4a2a06, metalness: 0.0, roughness: 0.04 },
    crimson: { name: 'Crimson', color: 0x3a0609, metalness: 0.0, roughness: 0.04 },
    mirror: { name: 'Mirror', color: 0xbfc6cf, metalness: 1.0, roughness: 0.03 },
  }),
  decal: Object.freeze({
    none: { name: 'None', bands: [], sill: null },
    centre_stripe: { name: 'Centre Stripe', bands: [[0, 0.11]], sill: null },
    twin_stripes: { name: 'Twin Stripes', bands: [[-0.11, 0.055], [0.11, 0.055]], sill: null },
    offset_stripe: { name: 'Offset Stripe', bands: [[0.20, 0.07], [0.31, 0.015]], sill: null },
    sill_band: { name: 'Sill Band', bands: [], sill: -0.06 },
    stripe_and_sill: { name: 'Stripe and Sill', bands: [[0, 0.11]], sill: -0.06 },
  }),
  trail: Object.freeze({
    match: { name: 'Match Glow', glowId: null },
    ...Object.fromEntries(Object.keys(GLOWS).map((id) => [id, { name: GLOWS[id].name, glowId: id }])),
  }),
});
export const LOOK_SLOTS = CAR_LOOK_SLOTS;
export const LOOK_LABEL = Object.freeze({ finish: 'Finish', accent: 'Accent', rims: 'Rims', tint: 'Window tint', decal: 'Decal', trail: 'Trail' });
export const looksOf = (slot) => Object.keys(LOOKS[slot] || {});
/** The first id of every look slot: the look a car had before the slots existed, and the look of a build that names none. */
export const DEFAULT_LOOK = Object.freeze(Object.fromEntries(LOOK_SLOTS.map((s) => [s, looksOf(s)[0]])));
/** A valid look map from anything: every look slot, an unknown id replaced by the slot's default. */
export function sanitizeLook(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}, out = {};
  for (const slot of LOOK_SLOTS) { const id = src[slot]; out[slot] = typeof id === 'string' && Object.hasOwn(LOOKS[slot], id) ? id : DEFAULT_LOOK[slot]; }
  return out;
}
export const LIVERY_IDS = Object.freeze(Object.keys(LIVERIES));
export const GLOW_IDS = Object.freeze(Object.keys(GLOWS));
/**
 * The starter build: the white hypercar as its reference sheet shows it (gloss white over carbon, teal details).
 * Its ids are never locked: Stage 5 must answer isUnlocked(...) = true for them.
 */
export const DEFAULT_LOADOUT = Object.freeze({ parts: DEFAULT_PARTS, liveryId: 'ceramic_white', glowId: 'ice', look: Object.freeze({ ...DEFAULT_LOOK, finish: 'gloss', accent: 'teal' }), kit: Object.freeze(sanitizeKit(null, DEFAULT_PARTS.chassis)) });
export const STARTER = Object.freeze({ part: Object.freeze(Object.values(DEFAULT_PARTS)), livery: Object.freeze([DEFAULT_LOADOUT.liveryId, 'arctic_silver', 'emerald_green', ...METALLIC_IDS]),      // Arctic Silver was the starter paint before Ceramic White and stays free; Emerald is the green prototype's paint
  glow: Object.freeze([DEFAULT_LOADOUT.glowId]) });
export const STORED_VERSION = 1;

/** The livery record a car material takes: { primary, secondary, metalness, roughness }. Unknown ids (and 'stock') give the default. */
export const liveryOf = (id) => ({ ...(LIVERIES[id] || LIVERIES[DEFAULT_LOADOUT.liveryId]), ...PAINT });
export const glowOf = (id) => (GLOWS[id] || GLOWS[DEFAULT_LOADOUT.glowId]).color;
/**
 * Everything the car material takes for a build (carMaterial.setLivery): the livery's two colours in the chosen finish,
 * the rims, the window tint and the decal. A loadout without `look` gives the same record as liveryOf(liveryId) plus
 * the default accent, rims, tint and no decal.
 */
export function paintOf(loadout) {
  const l = loadout || {}, look = sanitizeLook(l.look), liv = LIVERIES[l.liveryId] || LIVERIES[DEFAULT_LOADOUT.liveryId];
  const f = LOOKS.finish[look.finish], a = LOOKS.accent[look.accent], r = LOOKS.rims[look.rims], t = LOOKS.tint[look.tint], d = LOOKS.decal[look.decal];
  return {
    primary: liv.primary, secondary: liv.secondary, metalness: f.metalness, roughness: f.roughness, pearl: f.pearl,
    rim: r.body ? { color: liv.primary, metalness: f.metalness, roughness: f.roughness } : { color: r.color, metalness: r.metalness, roughness: r.roughness },
    accent: a.trim ? liv.secondary : a.color,
    glass: { color: t.color, metalness: t.metalness, roughness: t.roughness },
    decal: { bands: d.bands, sill: d.sill },
  };
}
/** The colour of a build's exhaust flame and light trails: its trail look, or its glow colour for 'match'. */
export function trailOf(loadout) {
  const l = loadout || {}, t = LOOKS.trail[sanitizeLook(l.look).trail];
  return glowOf(t.glowId || l.glowId);
}

/**
 * A valid loadout from anything: a stored object, a shared code of Stage 5, the contract's stock loadout. Every id that is
 * unknown, belongs to another slot or is locked is replaced by the starter id of its slot. Never throws.
 * isUnlocked(kind, id) is ProgressionHooks.isUnlocked with the kinds 'part', 'livery' and 'glow'.
 */
export function sanitizeLoadout(raw, isUnlocked = () => true, table = PARTS) {
  const src = raw && typeof raw === 'object' ? raw : {}, p = src.parts && typeof src.parts === 'object' ? src.parts : {}, parts = {};
  const ok = (kind, id) => STARTER[kind].includes(id) || isUnlocked(kind, id) === true;
  // the chassis first (SLOTS order): a part that is unknown, locked or does not fit the chassis gives way to one that fits
  for (const slot of SLOTS) { const id = p[slot]; parts[slot] = typeof id === 'string' && Object.hasOwn(table, id) && table[id].slot === slot && ok('part', id) && (slot === 'chassis' || fits(parts.chassis, id, table)) ? id : fallbackPart(parts.chassis, slot, table); }
  const liv = src.liveryId, glow = src.glowId;
  return {
    parts,
    liveryId: typeof liv === 'string' && Object.hasOwn(LIVERIES, liv) && ok('livery', liv) ? liv : DEFAULT_LOADOUT.liveryId,
    glowId: typeof glow === 'string' && Object.hasOwn(GLOWS, glow) && ok('glow', glow) ? glow : DEFAULT_LOADOUT.glowId,
    // Looks and kit pieces are free: isUnlocked is not asked. A build that names its paint but no look was stored
    // before the looks existed and keeps the look it had; anything less than a build gets the starter's look.
    look: src.look || (typeof liv === 'string' && Object.hasOwn(LIVERIES, liv)) ? sanitizeLook(src.look) : { ...DEFAULT_LOADOUT.look },
    kit: sanitizeKit(src.kit, parts.chassis),      // per chassis: a piece of another chassis falls back to 'stock'
  };
}
const sameMap = (a, b) => { const ka = Object.keys(a), kb = Object.keys(b); return ka.length === kb.length && ka.every((k) => a[k] === b[k]); };
/** The same build and the same looks. A loadout without `look` or `kit` counts as one with the defaults. */
export const sameLoadout = (a, b) => a.liveryId === b.liveryId && a.glowId === b.glowId && SLOTS.every((s) => a.parts[s] === b.parts[s]) 
  && sameMap(sanitizeLook(a.look), sanitizeLook(b.look)) && sameMap(sanitizeKit(a.kit, a.parts.chassis), sanitizeKit(b.kit, b.parts.chassis));
/** A deep copy of a sanitized loadout. */
export const copyLoadout = (l) => ({ parts: { ...l.parts }, liveryId: l.liveryId, glowId: l.glowId, look: { ...l.look }, kit: { ...l.kit } });
/**
 * What goes into storage under STORAGE_KEYS.garage, and back out of it. Still version 1: `look` and `kit` are optional
 * fields, so a build stored before they existed loads with the default looks.
 */
export const toStored = (loadout) => ({ v: STORED_VERSION, loadout: copyLoadout(sanitizeLoadout(loadout)) });
export const fromStored = (stored, isUnlocked) => sanitizeLoadout(stored && stored.v === STORED_VERSION ? stored.loadout : null, isUnlocked);

export const RIVAL_SALT = 0x4c4f4144;      // 'LOAD'
export const RIVAL_LOOK_SALT = 0x4c4f4f4b; // 'LOOK'
/**
 * The builds of the rivals of one race: `count` loadouts, index = racer id - 1. Deterministic in (seed, raceSeed).
 *   - Parts: each slot deals its parts from shuffled bags, so on a grid of seven every part of a slot of two appears three or four times.
 *     A build that equals the player's or another rival's is repaired by swapping one of its parts with another rival's,
 *     which keeps those counts.
 *   - Paint: the rivals' liveries (RIVAL_LIVERY_IDS) the player is not wearing, shuffled, one each, so no two cars of a grid of eight share a colour.
 *   - Glow: the six palettes, shuffled, in turn. (In a race the rig colours a rival's lamps by RIVAL_GLOWS; this id is for the garage.)
 * `allow(kind, id)` lets Stage 5 keep parts out of the rivals' hands; by default they may use everything.
 * The order of the draws is part of the contract: the liveries, the glows, then one column per slot in SLOTS order.
 */
/**
 * The build the rivals are drawn around (hardening prompt 4.2 c): the player's own in a single race, so no rival wears
 * the player's paint or drives the player's build; the garage's base loadout in a daily, so the seven rival builds and
 * paints depend on the day alone and every player meets the same grid.
 */
export const rivalBasis = (playerLoadout, daily) => (daily ? DAILY_BASIS : playerLoadout);
/** Fixed for good: changing it would change every daily's grid. (It is the starter build of the game's first release.) */
export const DAILY_BASIS = Object.freeze({ parts: DEFAULT_PARTS, liveryId: 'arctic_silver', glowId: 'ice' });
/**
 * The paints rivalLoadouts deals. The modelled cars' own paints are the player's alone, so the player's white or green car
 * is never mistaken for a rival's; the metallics are kept for repainting a look-alike. Changing this list changes every grid.
 */
export const RIVAL_LIVERY_IDS = Object.freeze(LIVERY_IDS.filter((id) => id !== 'ceramic_white' && id !== 'emerald_green' && !METALLIC_IDS.includes(id)));

export function rivalLoadouts({ seed, raceSeed = 0, count = 7, player = DAILY_BASIS, allow = () => true, table = PARTS }) {
  const rng = mulberry32(hash32(seed >>> 0, raceSeed >>> 0, RIVAL_SALT));
  const shuffle = (list) => { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = randInt(rng, i + 1), t = a[i]; a[i] = a[j]; a[j] = t; } return a; };
  const pool = (list, fallback) => (list.length ? list : [fallback]);
  const liveries = shuffle(pool(RIVAL_LIVERY_IDS.filter((id) => id !== player.liveryId && allow('livery', id)), RIVAL_LIVERY_IDS[0]));
  const glows = shuffle(GLOW_IDS);
  const col = {};
  for (const slot of SLOTS) { const ids = pool(Object.keys(table).filter((id) => table[id].slot === slot && allow('part', id)), DEFAULT_PARTS[slot]), c = []; while (c.length < count) c.push(...shuffle(ids)); c.length = count; col[slot] = c; }
  // A part that does not go on the chassis it was dealt to gives way to one that does, the chassis' own first. While
  // every part fits every chassis this changes nothing, so the grids are what they were.
  const fitsAll = (i) => SLOTS.every((s) => s === 'chassis' || fits(col.chassis[i], col[s][i], table));
  for (let i = 0; i < count; i++) for (const slot of SLOTS) {
    if (slot === 'chassis' || fits(col.chassis[i], col[slot][i], table)) continue;
    const ids = partsFor(col.chassis[i], slot, table).filter((id) => allow('part', id)), own = ownPart(col.chassis[i], slot, table);
    col[slot][i] = ids.includes(own) ? own : ids[0] || fallbackPart(col.chassis[i], slot, table);
  }
  const key = (i) => SLOTS.map((s) => col[s][i]).join('|'), mine = SLOTS.map((s) => player.parts[s]).join('|');
  const taken = (i) => { const k = key(i); if (k === mine) return true; for (let j = 0; j < count; j++) if (j !== i && key(j) === k) return true; return false; };
  for (let i = 0; i < count; i++) {
    if (!taken(i)) continue;
    repair: for (const slot of SLOTS) for (let d = 1; d < count; d++) {
      const j = (i + d) % count, c = col[slot]; if (c[i] === c[j]) continue;
      let t = c[i]; c[i] = c[j]; c[j] = t;
      if (!taken(i) && !taken(j) && fitsAll(i) && fitsAll(j)) break repair;
      t = c[i]; c[i] = c[j]; c[j] = t;
    }
    // no swap helped (a chassis that takes few parts leaves few): give this rival any other part that fits and makes its build its own
    if (taken(i)) other: for (const slot of SLOTS) { if (slot === 'chassis') continue; const was = col[slot][i]; for (const id of partsFor(col.chassis[i], slot, table)) { if (id === was || !allow('part', id)) continue; col[slot][i] = id; if (!taken(i)) break other; } col[slot][i] = was; }
  }
  // Looks come from a generator of their own, so the draws above (and with them every rival's parts, paint and glow)
  // are what they were before the look slots existed. Rivals keep the default trail: in a race the rig colours their
  // lamps and trails by RIVAL_GLOWS.
  const lrng = mulberry32(hash32(seed >>> 0, raceSeed >>> 0, RIVAL_LOOK_SALT)), pick = (slot) => { const ids = looksOf(slot); return ids[randInt(lrng, ids.length)]; };
  const out = [];
  for (let i = 0; i < count; i++) {
    const parts = {}; for (const slot of SLOTS) parts[slot] = col[slot][i];
    const look = { ...DEFAULT_LOOK, finish: pick('finish'), accent: pick('accent'), rims: pick('rims'), tint: pick('tint'), decal: pick('decal') };
    out.push({ parts, liveryId: liveries[i % liveries.length], glowId: glows[i % glows.length], look, kit: sanitizeKit(null, parts.chassis) });
  }
  return out;
}
