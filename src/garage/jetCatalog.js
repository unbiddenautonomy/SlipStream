// src/garage/jetCatalog.js — what the garage screen lists for a jet (contract set 11): its tabs, the cards of each tab
// and what picking one does to the build. Pure data and pure functions: no DOM, no three.js. garageUi.js draws a
// catalog; its own catalog for cars has the same shape.
//
// A jet's tabs are its four part slots, its body pieces, its paint and its glow. Jet parts are free and change the
// look only, so a part card carries no numbers and the screen shows no performance panel for a jet.
import { JET_KIT_SLOTS, JET_LOOK_SLOTS, JET_PART_NONE } from '../contracts.js';
import { JET_PARTS, JET_SLOTS, JET_PART_TEXT, JET_SLOT_LABEL, JET_KIT_LABEL, jetPartsFor, jetFallback, jetKitOptions, sanitizeJetKit } from './jetParts.js';
import { LIVERIES, GLOWS, LIVERY_IDS, GLOW_IDS, LOOKS, LOOK_LABEL, looksOf } from './loadouts.js';
import { sanitizeJetLook } from './jetLoadouts.js';
import { KIT_PIECES } from './carParts.js';

const isPart = (slot) => JET_SLOTS.includes(slot), isKit = (slot) => JET_KIT_SLOTS.includes(slot), isLook = (slot) => JET_LOOK_SLOTS.includes(slot);
const NOUN = Object.freeze({ wings: 'wings', nozzle: 'nozzles', fins: 'tail fins' });
const frameName = (loadout) => (JET_PARTS[loadout.parts.airframe] || { name: 'jet' }).name;

/** The ids a tab section offers for this build: only what fits its airframe. A body piece with one choice is not listed. */
export function jetItemsOf(loadout, slot) {
  if (slot === 'livery') return LIVERY_IDS;
  if (slot === 'glow') return GLOW_IDS;
  if (isLook(slot)) return looksOf(slot);
  if (isKit(slot)) { const ids = jetKitOptions(loadout.parts.airframe, slot); return ids.length > 1 ? ids : []; }
  return jetPartsFor(loadout.parts.airframe, slot);
}
export const jetCurrent = (loadout, slot) => (slot === 'livery' ? loadout.liveryId : slot === 'glow' ? loadout.glowId : isLook(slot) ? sanitizeJetLook(loadout.look)[slot]
  : isKit(slot) ? sanitizeJetKit(loadout.kit, loadout.parts.airframe)[slot] : loadout.parts[slot]);
/**
 * The build with one item changed. Another airframe arrives as the whole jet it was made as: with its own wings,
 * nozzles and fins, and its own body pieces. (A car's chassis takes the fitted parts along; a jet is picked as a
 * jet first and changed afterwards.)
 */
export function jetWithItem(loadout, slot, id) {
  if (slot === 'livery') return { ...loadout, liveryId: id };
  if (slot === 'glow') return { ...loadout, glowId: id };
  if (isLook(slot)) return { ...loadout, look: { ...loadout.look, [slot]: id } };
  if (isKit(slot)) return { ...loadout, kit: { ...loadout.kit, [slot]: id } };
  if (slot !== 'airframe') return { ...loadout, parts: { ...loadout.parts, [slot]: id } };
  const parts = { airframe: id }; for (const s of JET_SLOTS) if (s !== 'airframe') parts[s] = jetFallback(id, s);
  return { ...loadout, parts, kit: sanitizeJetKit(null, id) };
}
export const jetNameOf = (slot, id) => (slot === 'livery' ? LIVERIES[id].name : slot === 'glow' ? GLOWS[id].name : isLook(slot) ? LOOKS[slot][id].name : isKit(slot) ? KIT_PIECES[id] || id : id === JET_PART_NONE ? 'None' : JET_PARTS[id].name);
/** The airframe's name, then every part that is not the one made for it. */
export function jetBuildName(loadout) {
  const p = loadout.parts, other = JET_SLOTS.filter((s) => s !== 'airframe' && JET_PARTS[p[s]] && JET_PARTS[p[s]].of !== p.airframe).map((s) => JET_PARTS[p[s]].name);
  return [frameName(loadout), ...other].join(' · ');
}

export const JET_CATALOG = Object.freeze({
  vehicle: 'jet', label: 'Jet',
  tabs: Object.freeze(['airframe', 'wings', 'nozzle', 'fins', 'body', 'livery', 'glow']),
  tabLabel: Object.freeze({ ...JET_SLOT_LABEL, nozzle: 'Nozzles', fins: 'Fins', body: 'Body', livery: 'Paint', glow: 'Glow' }),
  /** The slots each tab lists, one titled section each. A tab that is not here lists the slot of its own name. */
  sections: Object.freeze({ body: JET_KIT_SLOTS, livery: Object.freeze(['livery', 'finish', 'accent', 'decal', 'tint']), glow: Object.freeze(['glow', 'trail']) }),
  sectionLabel: Object.freeze({ ...JET_SLOT_LABEL, livery: 'Colours', glow: 'Glow colour', ...LOOK_LABEL, tint: 'Canopy tint', trail: 'Flame', ...JET_KIT_LABEL }),
  /** What the progression is asked about (ProgressionHooks.isUnlocked): paints and glows are the cars'; jet parts are free. */
  kind: Object.freeze({ livery: 'livery', glow: 'glow' }),
  /** A jet is shown in the showroom only: the aero lab and the test drive are a car's. */
  modes: Object.freeze([]), stats: false, test: false,
  isPart, isKit,
  itemsOf: jetItemsOf, current: jetCurrent, withItem: jetWithItem, nameOf: jetNameOf, buildName: jetBuildName,
  partText: (id) => JET_PART_TEXT[id] || '',
  /** A part made for another jet says whose it is. */
  partChips: (loadout, id) => { const p = JET_PARTS[id]; return p && p.of && p.of !== loadout.parts.airframe && JET_PARTS[p.of] ? [{ label: 'From the ' + JET_PARTS[p.of].name, text: '', verdict: 0 }] : []; },
  /** Under a part list of one card: why there is no choice. */
  note(loadout, slot, ids) {
    if (slot === 'airframe') return 'Jet parts change the look only. Every jet flies the same.';
    if (!NOUN[slot] || ids.length !== 1) return '';
    const a = JET_PARTS[loadout.parts.airframe];
    return a && (a.ownOnly || []).includes(slot) ? `The ${a.name} takes only its own ${NOUN[slot]}.` : `No other ${NOUN[slot]} fit the ${frameName(loadout)} yet.`;
  },
  /** In place of a tab that has nothing to list. */
  empty: (loadout, tab) => (tab === 'body' ? `The ${frameName(loadout)} has no body pieces to change.` : NOUN[tab] ? `The ${frameName(loadout)} has no separate ${NOUN[tab]}.` : ''),
});
