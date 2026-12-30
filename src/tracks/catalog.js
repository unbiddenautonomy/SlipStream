// src/tracks/catalog.js — the 120 deterministic catalog recipes (plan 04 section 4.2).
// GENERATOR FILE, ported from the Stage 1 reference: names and seeds are checked by the golden fixture.
import { GRAMMAR_VERSION, THEME_IDS, layoutVersion } from '../contracts.js';
import { mulberry32, hash32, fnv1a } from '../engine/prng.js';

export const CATALOG_MASTER_SEED = 0x51175EED;
export const TIER_NAMES = ['Novice', 'Pro', 'Master', 'Hyper'];
export const TIER_SLOTS = [8, 8, 7, 7];           // per theme: 30 tracks
export const STREAM_NAME = 0x4E414D45;
export const NAME_WORDS = {
  cyber_grid: [
    ['Neon', 'Binary', 'Quantum', 'Voltage', 'Chrome', 'Pulse', 'Vector', 'Static', 'Hex', 'Laser', 'Glitch', 'Proxy'],
    ['Circuit', 'Lattice', 'Mainline', 'Bypass', 'Conduit', 'Array', 'Uplink', 'Gridlock', 'Overpass', 'Loopback', 'Datastream', 'Switchback'],
  ],
  astral_vortex: [
    ['Nebula', 'Comet', 'Zenith', 'Halo', 'Photon', 'Eclipse', 'Nova', 'Pulsar', 'Orbit', 'Stellar', 'Void', 'Aurora'],
    ['Spiral', 'Slingshot', 'Ringway', 'Corona', 'Cascade', 'Tether', 'Helix', 'Passage', 'Gyre', 'Transit', 'Maelstrom', 'Ascent'],
  ],
  solar_ruins: [
    ['Sunken', 'Gilded', 'Ember', 'Obsidian', 'Scorched', 'Fallen', 'Molten', 'Ancient', 'Dust', 'Crimson', 'Sandglass', 'Titan'],
    ['Colonnade', 'Causeway', 'Bastion', 'Ziggurat', 'Aqueduct', 'Sanctum', 'Rampart', 'Crucible', 'Forum', 'Citadel', 'Necropolis', 'Terrace'],
  ],
  arctic_overdrive: [
    ['Glacier', 'Frost', 'Polar', 'Whiteout', 'Crystal', 'Boreal', 'Tundra', 'Icefall', 'Blizzard', 'Permafrost', 'Rime', 'Zero'],
    ['Run', 'Traverse', 'Crevasse', 'Floe', 'Ridge', 'Fjord', 'Summit', 'Pass', 'Shelf', 'Moraine', 'Chute', 'Icefield'],
  ],
};

/**
 * Hand curation: recipe id -> { seed, chunkSequence?, name? }. Empty until the owner pins replacements (plan 04
 * section 4.6). `seed` replaces the slot's seed; `chunkSequence` makes the slot a hand-built sequence; `name` replaces
 * the generated name. Every other slot keeps its seed. Edit this, then run `npm run curate -- --write`.
 */
export const CURATED_OVERRIDES = Object.freeze({});

/**
 * Generator version 4 closed a slot that only some circuits have: every one of the hardest tier and the six below, whose weave
 * has it. The others are the same circuit in version 3 and stay on it, so that their best laps, ghosts and medals stay too
 * (trackKey holds the version). A test looks for the slot on every circuit.
 */
const WEAVES = ['cyber_grid-pro-05', 'astral_vortex-pro-01', 'astral_vortex-pro-04', 'solar_ruins-master-01', 'solar_ruins-master-06', 'arctic_overdrive-master-01'];

/** Two-word name from the theme's word lists. Adds the name to `used`. */
export function trackName(themeId, seed, used) {
  const r = mulberry32(hash32(seed, STREAM_NAME));
  const [adj, noun] = NAME_WORDS[themeId] || NAME_WORDS.cyber_grid;
  let a = Math.min(11, Math.floor(r() * 12)), n = Math.min(11, Math.floor(r() * 12)), tries = 0;
  while (used.has(`${adj[a]} ${noun[n]}`)) { n = (n + 1) % 12; if (++tries % 12 === 0) a = (a + 1) % 12; }
  const name = `${adj[a]} ${noun[n]}`;
  used.add(name);
  return name;
}

function build(masterSeed, overrides) {
  const out = [];
  for (let th = 0; th < THEME_IDS.length; th++) {
    const themeId = THEME_IDS[th], used = new Set(); let slot = 0;
    // explicit names are reserved first, so a generated name can never collide with one, whatever the slot order
    for (const id of Object.keys(overrides)) if (id.startsWith(themeId + '-') && overrides[id].name) used.add(overrides[id].name);
    for (let tier = 0; tier < 4; tier++) for (let k = 0; k < TIER_SLOTS[tier]; k++, slot++) {
      const id = `${themeId}-${TIER_NAMES[tier].toLowerCase()}-${String(k + 1).padStart(2, '0')}`;
      const ov = overrides[id];
      const seed = ov ? ov.seed >>> 0 : hash32(masterSeed, th, slot);
      let name = ov && ov.name ? ov.name : null;
      if (name === null) name = trackName(themeId, seed, used);
      else used.add(name);
      out.push({ v: !ov && masterSeed === CATALOG_MASTER_SEED && tier < 3 && !WEAVES.includes(id) ? 3 : GRAMMAR_VERSION, id, name, themeId, tier, seed, chunkSequence: ov && ov.chunkSequence ? ov.chunkSequence.slice() : null, source: 'catalog' });
    }
  }
  return out;
}

let memo = null;
/**
 * The 120 recipes in theme, tier, slot order. With no arguments the result is memoised and frozen (array and recipes);
 * with arguments a fresh, unfrozen list is returned.
 */
export function buildCatalog(masterSeed, overrides) {
  if (masterSeed === undefined && overrides === undefined) {
    if (!memo) {
      memo = build(CATALOG_MASTER_SEED, CURATED_OVERRIDES);
      for (const r of memo) { if (r.chunkSequence) Object.freeze(r.chunkSequence); Object.freeze(r); }
      Object.freeze(memo);
    }
    return memo;
  }
  return build(masterSeed ?? CATALOG_MASTER_SEED, overrides ?? CURATED_OVERRIDES);
}

/** Catalog recipe by id, or undefined. */
export function getRecipe(id) { return buildCatalog().find((r) => r.id === id); }

/** Catalog recipes of a theme, optionally of one tier. */
export function recipesFor(themeId, tier) {
  return buildCatalog().filter((r) => r.themeId === themeId && (tier === undefined || tier === null || r.tier === tier));
}

/** `n` as 8 lowercase hex digits. */
export const hex8 = (n) => (n >>> 0).toString(16).padStart(8, '0');

/** A random (non-catalog) recipe. */
export function makeRandomRecipe(themeId, tier, seed) {
  seed = seed >>> 0;
  return { v: GRAMMAR_VERSION, id: 'custom-' + hex8(seed), name: trackName(themeId, seed, new Set()), themeId, tier, seed, chunkSequence: null, source: 'random' };
}

/** The Studio's Reject: a reproducible chain of seeds. */
export function nextSeed(seed) { return hash32(seed, 0x9E3779B9); }

/** Trimmed text: all digits -> Number mod 2^32; 0x + hex -> parsed mod 2^32; anything else -> fnv1a(text). */
export function seedFromText(text) {
  const s = String(text).trim();
  if (/^[0-9]+$/.test(s)) return Number(BigInt(s) % 4294967296n);
  if (/^0[xX][0-9a-fA-F]+$/.test(s)) return Number(BigInt(s) % 4294967296n);
  return fnv1a(s);
}

/** Key for best laps and ghosts. */
export function trackKey(recipe) {
  const seqHash = recipe.chunkSequence ? hex8(fnv1a(recipe.chunkSequence.join(','))) : '0';
  return `g${layoutVersion(recipe)}-${recipe.themeId}-${recipe.tier}-${hex8(recipe.seed)}-${seqHash}`;
}

/**
 * The key best laps and ghosts are stored under: the trackKey for cars, the trackKey + '-jet3' for jets, so a jet lap of
 * a car circuit never replaces the car's record (Stage 4). '-jet' held the laps flown before there were gates, '-jet2'
 * those before the pacing pass (engine/jetPacing.js) set gates, rings and hazards anew.
 */
export function recordKey(recipe, vehicleType = 'car') {
  return vehicleType === 'jet' ? `${trackKey(recipe)}-jet3` : trackKey(recipe);
}
