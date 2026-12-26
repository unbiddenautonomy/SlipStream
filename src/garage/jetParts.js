// src/garage/jetParts.js — the jet part catalog (contract set 11), beside carParts.js.
//
// Pure data and pure functions: no three.js, no DOM. A jet part changes what a jet looks like and nothing else: every
// jet flies on the one jet spec (contracts createJetSpec) and is hit as JET_DIMENSIONS, so a medal time, a daily race
// and a ghost are the same whatever jet flies them. That is why a jet part has no `mul` and no `set`.
//
// The catalog starts with the built-in jet, taken apart into the standard's four parts (render/jetRig.js jetStandIns).
// A modelled jet adds one airframe and its own wing, nozzle and fin here, and their files in jetFiles.js.
import { JET_PART_SLOTS, JET_PART_NONE, JET_KIT_SLOTS, JET_KIT_REMOVABLE, JET_ENGINE_SHAPES, KIT_STOCK, KIT_NONE } from '../contracts.js';

export const JET_SLOTS = JET_PART_SLOTS;

/**
 * airframe: `takes` the slots it has mounts for (an airframe without bolt-on wings or fins leaves the slot out),
 *           `shape` the outline of its engine faces (JET_ENGINE_SHAPES), `ownOnly: [slot, ...]` the slots where it
 *           takes only the part made for it.
 * wings, nozzle, fins: `of` the airframe the part was made for; `shape` of a nozzle; `ownOnly: true` for a part that
 *           goes only on its own airframe.
 * The flags repeat what the model files say (`own_only`, `shape`, the markers an airframe has), because a build is
 * checked before a file has loaded; a test compares the table with the shipped files.
 */
export const JET_PARTS = Object.freeze({
  talon_vg: { slot: 'airframe', name: 'Talon VG', takes: ['wings', 'nozzle', 'fins'], shape: 'round' },
  talon_wings: { slot: 'wings', of: 'talon_vg', name: 'Swing Wings' },
  talon_nozzle: { slot: 'nozzle', of: 'talon_vg', name: 'Petal Gimbals', shape: 'round' },
  talon_fins: { slot: 'fins', of: 'talon_vg', name: 'Canted Fins' },
  silver_delta: { slot: 'airframe', name: 'Silver Delta', takes: ['wings', 'nozzle', 'fins'], shape: 'rect' },
  silver_delta_wings: { slot: 'wings', of: 'silver_delta', name: 'Delta Wings' },
  silver_delta_nozzle: { slot: 'nozzle', of: 'silver_delta', name: 'Toothed Box Nozzles', shape: 'rect' },
  silver_delta_fins: { slot: 'fins', of: 'silver_delta', name: 'Swept Blade Fins' },
  blue_twin_boom: { slot: 'airframe', name: 'Blue Twin Boom', takes: ['wings', 'nozzle', 'fins'], shape: 'rect' },
  blue_twin_boom_wings: { slot: 'wings', of: 'blue_twin_boom', name: 'Stub Wings' },
  blue_twin_boom_nozzle: { slot: 'nozzle', of: 'blue_twin_boom', name: 'Eight-Sided Nozzles', shape: 'rect' },
  blue_twin_boom_fins: { slot: 'fins', of: 'blue_twin_boom', name: 'Capped Fins' },
});
export const JET_PART_IDS = Object.freeze(Object.keys(JET_PARTS));
export const DEFAULT_JET_PARTS = Object.freeze({ airframe: 'talon_vg', wings: 'talon_wings', nozzle: 'talon_nozzle', fins: 'talon_fins' });
/** One line per part for its card in the garage. */
export const JET_PART_TEXT = Object.freeze({
  talon_vg: 'Twin-engine fighter with a long nose and a bubble canopy. The jet every pilot starts in.',
  talon_wings: 'Straight-edged wings that swing back in Overdrive.',
  talon_nozzle: 'Round burnt-metal nozzles that tilt with the stick.',
  talon_fins: 'Two short fins leaning outward, each with a band in the glow colour.',
  silver_delta: 'Sharp-nosed delta fighter with a long framed canopy, foreplanes, a ridged spine and two box engines.',
  silver_delta_wings: 'Broad swept delta wings with a tip plate and thin lines in the glow colour.',
  silver_delta_nozzle: 'Box nozzles in dark metal with a row of teeth along the top edge.',
  silver_delta_fins: 'Two swept fins in the second colour, each with a glowing top edge.',
  blue_twin_boom: 'Hover racer on four lift pads: two long booms, a cockpit pod between them and two box engines with slatted intakes.',
  blue_twin_boom_wings: 'Short swept wings with a broad border in the second colour and a shoe along the root.',
  blue_twin_boom_nozzle: 'Eight-sided nozzles in dark metal behind a grey ring.',
  blue_twin_boom_fins: 'Two low swept fins with a cap and a leading edge in the second colour.',
});
export const JET_SLOT_LABEL = Object.freeze({ airframe: 'Airframe', wings: 'Wings', nozzle: 'Nozzles', fins: 'Tail fins' });

const shapeOf = (p) => (JET_ENGINE_SHAPES.includes(p.shape) ? p.shape : JET_ENGINE_SHAPES[0]);
/** Whether an airframe has a mount for a slot. */
export const jetTakes = (airframeId, slot, table = JET_PARTS) => { const a = table[airframeId]; return !!a && a.slot === 'airframe' && (slot === 'airframe' || (a.takes || []).includes(slot)); };
/**
 * What fits what. A wing, a nozzle or a fin goes on every airframe that has a mount for its slot, unless
 *   the airframe lists the slot in `ownOnly` (it takes only its own part there),
 *   the part has `ownOnly: true` (it goes only on its own airframe), or
 *   it is a nozzle whose shape is not the shape of the airframe's engine faces;
 * on its own airframe a part always fits. JET_PART_NONE fits exactly where the airframe has no mount.
 */
export function jetFits(airframeId, slot, id, table = JET_PARTS) {
  const a = table[airframeId];
  if (!a || a.slot !== 'airframe') return false;
  if (slot === 'airframe') return id === airframeId;
  if (!jetTakes(airframeId, slot, table)) return id === JET_PART_NONE;
  const p = table[id];
  if (!p || p.slot !== slot) return false;
  if (p.of === airframeId) return true;
  if ((a.ownOnly || []).includes(slot) || p.ownOnly === true) return false;
  return slot !== 'nozzle' || shapeOf(p) === shapeOf(a);
}
/** The parts of a slot that go on an airframe, in table order: what the garage offers. For 'airframe': every airframe. */
export const jetPartsFor = (airframeId, slot, table = JET_PARTS) => Object.keys(table).filter((id) => table[id].slot === slot && (slot === 'airframe' || jetFits(airframeId, slot, id, table)));
/** The part of a slot that was made for an airframe, or null. */
export const jetOwnPart = (airframeId, slot, table = JET_PARTS) => Object.keys(table).find((id) => table[id].slot === slot && table[id].of === airframeId) || null;
/** The part an airframe falls back to in a slot: its own, else the default part where it fits, else the first that fits, else none. */
export function jetFallback(airframeId, slot, table = JET_PARTS, defaults = DEFAULT_JET_PARTS) {
  if (slot === 'airframe') return defaults.airframe;
  if (!jetTakes(airframeId, slot, table)) return JET_PART_NONE;
  return jetOwnPart(airframeId, slot, table) || (jetFits(airframeId, slot, defaults[slot], table) ? defaults[slot] : jetPartsFor(airframeId, slot, table)[0] || JET_PART_NONE);
}
/** A parts map whose every part fits its airframe: one that does not gives way to jetFallback. An unknown airframe changes nothing. */
export function fitJetParts(parts, table = JET_PARTS) {
  const out = { ...parts }, a = table[parts.airframe];
  if (!a || a.slot !== 'airframe') return out;
  for (const slot of JET_SLOTS) if (slot !== 'airframe' && !jetFits(out.airframe, slot, out[slot], table)) out[slot] = jetFallback(out.airframe, slot, table);
  return out;
}
/** Every build whose parts fit its airframe, in a fixed order. */
export function jetBuilds(table = JET_PARTS) {
  const out = [], list = (a, slot) => { const ids = jetPartsFor(a, slot, table); return ids.length ? ids : [JET_PART_NONE]; };
  for (const airframe of jetPartsFor(null, 'airframe', table)) for (const wings of list(airframe, 'wings')) for (const nozzle of list(airframe, 'nozzle')) for (const fins of list(airframe, 'fins')) out.push({ airframe, wings, nozzle, fins });
  return out;
}

/**
 * Body pieces follow one airframe's skin, so they are listed per airframe: JET_KITS[airframeId][slot] is the list of
 * piece ids it offers, its own piece ('stock') first. A slot an airframe does not list cannot be changed on that jet.
 * An airframe saved as a model file lists one entry per `kit_<slot>` node it has, with 'none' where
 * JET_KIT_REMOVABLE allows it (a test checks the list against the file).
 */
const BOTH = Object.freeze([KIT_STOCK, KIT_NONE]), FIXED = Object.freeze([KIT_STOCK]);
export const JET_KITS = Object.freeze({
  talon_vg: Object.freeze({ airbrake: FIXED }),
  silver_delta: Object.freeze({ nose: FIXED, foreplanes: BOTH, intakes: FIXED, airbrake: FIXED, cover: FIXED }),
  blue_twin_boom: Object.freeze({ nose: FIXED, intakes: FIXED, airbrake: FIXED, cover: FIXED, belly: BOTH }),
});
/** The kit list of an airframe read from a file that JET_KITS does not know (tests, a jet being tried out). */
export const jetKitOfPieces = (names) => Object.fromEntries(JET_KIT_SLOTS.filter((s) => names.includes(s)).map((s) => [s, JET_KIT_REMOVABLE.includes(s) ? BOTH : FIXED]));
export const JET_KIT_LABEL = Object.freeze({ nose: 'Nose', foreplanes: 'Foreplanes', intakes: 'Air intakes', airbrake: 'Air brake', cover: 'Engine cover', belly: 'Belly pieces' });
/** The piece ids `airframeId` offers for a kit slot; [] when the jet has no such piece. */
export const jetKitOptions = (airframeId, slot, table = JET_KITS) => (table[airframeId] && table[airframeId][slot]) || [];
/** A valid kit map for an airframe from anything: every slot the airframe has, an unknown id replaced by 'stock'. */
export function sanitizeJetKit(raw, airframeId, table = JET_KITS) {
  const src = raw && typeof raw === 'object' ? raw : {}, out = {};
  for (const slot of JET_KIT_SLOTS) { const ids = jetKitOptions(airframeId, slot, table); if (ids.length) out[slot] = ids.includes(src[slot]) ? src[slot] : ids[0]; }
  return out;
}
