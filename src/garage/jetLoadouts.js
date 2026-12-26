// src/garage/jetLoadouts.js — the jet build (contract set 11 JetLoadout): its default, its stored form, its paint and
// the rivals' jets. Pure data and pure functions: no three.js, no DOM, no storage. Paints, glow palettes and looks
// are the cars' (loadouts.js): a paint or a glow that is bought is owned for both.
import { mulberry32, hash32, randInt } from '../engine/prng.js';
import { JET_LOOK_SLOTS } from '../contracts.js';
import { LIVERIES, GLOWS, GLOW_IDS, LOOKS, STARTER, RIVAL_LIVERY_IDS, looksOf, paintOf, glowOf } from './loadouts.js';
import { JET_SLOTS, JET_PARTS, DEFAULT_JET_PARTS, jetFits, jetFallback, jetPartsFor, jetOwnPart, sanitizeJetKit } from './jetParts.js';

/**
 * The look of a jet that names none: the first id of each table, in a satin finish. The built-in jet was painted
 * between satin and metallic before it had a build; satin is the nearer of the two.
 */
export const DEFAULT_JET_LOOK = Object.freeze({ ...Object.fromEntries(JET_LOOK_SLOTS.map((s) => [s, looksOf(s)[0]])), finish: 'satin' });
export function sanitizeJetLook(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}, out = {};
  for (const slot of JET_LOOK_SLOTS) { const id = src[slot]; out[slot] = typeof id === 'string' && Object.hasOwn(LOOKS[slot], id) ? id : DEFAULT_JET_LOOK[slot]; }
  return out;
}
/** The starter jet: the built-in jet in Arctic Silver, the colour it had before a jet could be painted. Its ids are never locked. */
export const DEFAULT_JET_LOADOUT = Object.freeze({ vehicle: 'jet', parts: DEFAULT_JET_PARTS, liveryId: 'arctic_silver', glowId: 'ice', look: DEFAULT_JET_LOOK, kit: Object.freeze(sanitizeJetKit(null, DEFAULT_JET_PARTS.airframe)) });
export const JET_STORED_VERSION = 1;
/** A jet build, as opposed to a car's PartLoadout or anything else. */
export const isJetLoadout = (l) => !!l && typeof l === 'object' && l.vehicle === 'jet' && !!l.parts && typeof l.parts === 'object';

/**
 * A valid jet build from anything. An id that is unknown, belongs to another slot, does not fit the airframe or (for a
 * paint or a glow) is locked is replaced. Never throws. Jet parts are not sold yet, so `isUnlocked` is asked for the
 * paint and the glow only, with the cars' kinds 'livery' and 'glow'.
 */
export function sanitizeJetLoadout(raw, isUnlocked = () => true, table = JET_PARTS) {
  const src = raw && typeof raw === 'object' ? raw : {}, p = src.parts && typeof src.parts === 'object' ? src.parts : {}, parts = {};
  const ok = (kind, id) => STARTER[kind].includes(id) || isUnlocked(kind, id) === true;
  const a = p.airframe; parts.airframe = typeof a === 'string' && Object.hasOwn(table, a) && table[a].slot === 'airframe' ? a : DEFAULT_JET_PARTS.airframe;
  for (const slot of JET_SLOTS) if (slot !== 'airframe') parts[slot] = typeof p[slot] === 'string' && jetFits(parts.airframe, slot, p[slot], table) ? p[slot] : jetFallback(parts.airframe, slot, table);
  const liv = src.liveryId, glow = src.glowId;
  return {
    vehicle: 'jet', parts,
    liveryId: typeof liv === 'string' && Object.hasOwn(LIVERIES, liv) && ok('livery', liv) ? liv : DEFAULT_JET_LOADOUT.liveryId,
    glowId: typeof glow === 'string' && Object.hasOwn(GLOWS, glow) && ok('glow', glow) ? glow : DEFAULT_JET_LOADOUT.glowId,
    look: sanitizeJetLook(src.look),
    kit: sanitizeJetKit(src.kit, parts.airframe),
  };
}
const sameMap = (a, b) => { const ka = Object.keys(a), kb = Object.keys(b); return ka.length === kb.length && ka.every((k) => a[k] === b[k]); };
/** The same jet in the same looks, of two sanitized builds. */
export const sameJetLoadout = (a, b) => a.liveryId === b.liveryId && a.glowId === b.glowId && sameMap(a.parts, b.parts) && sameMap(a.look, b.look) && sameMap(a.kit, b.kit);
export const copyJetLoadout = (l) => ({ vehicle: 'jet', parts: { ...l.parts }, liveryId: l.liveryId, glowId: l.glowId, look: { ...l.look }, kit: { ...l.kit } });
/** What goes into storage under STORAGE_KEYS.jetGarage, and back out of it. */
export const jetToStored = (loadout) => ({ v: JET_STORED_VERSION, loadout: copyJetLoadout(sanitizeJetLoadout(loadout)) });
export const jetFromStored = (stored, isUnlocked) => sanitizeJetLoadout(stored && stored.v === JET_STORED_VERSION ? stored.loadout : null, isUnlocked);
/** Everything the shared material takes for a jet build (carMaterial.setLivery): the paint in its finish, the accent, the canopy tint, the decal. */
export const jetPaintOf = (loadout) => { const l = sanitizeJetLoadout(loadout); return paintOf({ liveryId: l.liveryId, look: l.look }); };

/** The colour of a jet build's flames: its trail look, or its glow colour for 'match'. */
export const jetTrailOf = (loadout) => { const l = sanitizeJetLoadout(loadout), t = LOOKS.trail[l.look.trail]; return glowOf(t.glowId || l.glowId); };
/** What the rig asks of a build (PartLoadoutHooks.describeLivery): the body colour, the glow colour and the flame colour. */
export const describeJet = (loadout) => { const l = sanitizeJetLoadout(loadout); return { body: LIVERIES[l.liveryId].primary, glow: GLOWS[l.glowId].color, trail: jetTrailOf(l) }; };

export const RIVAL_JET_SALT = 0x4a4c4f44;      // 'JLOD'
export const RIVAL_JET_LOOK_SALT = 0x4a4c4f4b; // 'JLOK'
export const RIVAL_JET_BAG_SALT = 0x4a4c4f42;  // 'JLOB'
/**
 * The jets of the rivals of one jet race: `count` builds, index = racer id - 1. Deterministic in (seed, raceSeed).
 *   - Airframes are dealt from shuffled bags, so every airframe of the catalog flies about equally often; each other
 *     slot then takes the airframe's own part or, one time in three, another part that fits it.
 *   - Paint: the rivals' liveries (loadouts.RIVAL_LIVERY_IDS) the player is not wearing, shuffled, one each.
 *   - Glow: the six palettes, shuffled, in turn. (In a race the rig colours a rival's lamps by RIVAL_GLOWS.)
 * `player`: the build the grid is drawn around, or null for none (a daily race, so every player meets the same grid).
 * The order of the draws is part of the contract: the liveries, the glows, then per rival its slots. The airframes
 * are dealt from a stream of their own (how many bags a grid needs depends on `count`), so a grid of fewer rivals is
 * the start of a longer one whatever the number of airframes in the catalog.
 */
export function rivalJetLoadouts({ seed, raceSeed = 0, count = 7, player = null, table = JET_PARTS }) {
  const rng = mulberry32(hash32(seed >>> 0, raceSeed >>> 0, RIVAL_JET_SALT));
  const brng = mulberry32(hash32(seed >>> 0, raceSeed >>> 0, RIVAL_JET_BAG_SALT));
  const shuffle = (list, r = rng) => { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = randInt(r, i + 1), t = a[i]; a[i] = a[j]; a[j] = t; } return a; };
  const mine = player ? player.liveryId : null, pool = RIVAL_LIVERY_IDS.filter((id) => id !== mine);
  const liveries = shuffle(pool.length ? pool : RIVAL_LIVERY_IDS), glows = shuffle(GLOW_IDS);
  const frames = Object.keys(table).filter((id) => table[id].slot === 'airframe'), bag = [];
  while (bag.length < count) bag.push(...shuffle(frames.length ? frames : [DEFAULT_JET_PARTS.airframe], brng));
  const lrng = mulberry32(hash32(seed >>> 0, raceSeed >>> 0, RIVAL_JET_LOOK_SALT)), pick = (slot) => { const ids = looksOf(slot); return ids[randInt(lrng, ids.length)]; };
  const out = [];
  for (let i = 0; i < count; i++) {
    const parts = { airframe: bag[i] };
    for (const slot of JET_SLOTS) {
      if (slot === 'airframe') continue;
      const ids = jetPartsFor(parts.airframe, slot, table), own = jetOwnPart(parts.airframe, slot, table), other = randInt(rng, 3) === 0 && ids.length > 1;
      parts[slot] = other ? ids[randInt(rng, ids.length)] : own && ids.includes(own) ? own : jetFallback(parts.airframe, slot, table);
    }
    const look = { ...DEFAULT_JET_LOOK, finish: pick('finish'), accent: pick('accent'), tint: pick('tint'), decal: pick('decal') };
    out.push({ vehicle: 'jet', parts, liveryId: liveries[i % liveries.length], glowId: glows[i % glows.length], look, kit: sanitizeJetKit(null, parts.airframe) });
  }
  return out;
}
