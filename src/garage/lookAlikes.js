// src/garage/lookAlikes.js — cars of one race that look alike, and the paint that tells them apart. Pure data and pure
// functions over PartLoadouts: no three.js, no DOM, no storage. Paint only: a repaint never changes a part, so the
// specs, the physics and the results of a race are the same with and without it.
//
// Two cars look alike when all three hold:
//   - they have the same chassis;
//   - at least ALIKE.SHARE of their other fitted pieces are the same: the three other parts and the six body kit pieces;
//   - their body colours look the same (paintDistance under ALIKE.PAINT), whatever the paints are called: Pearl White and
//     Ceramic White are two ids and one colour.
//
//   looksAlike(a, b), sharedPieces(a, b), paintDistance(idA, idB)
//   twinsOf(grid, id) -> the racer ids that look like racer `id`
//   settleGrid(grid, seed) -> the grid with every look-alike rival in a metallic paint of its own; the player's car, entry
//     0, is never touched. Deterministic: a cup or a daily that passes the same grid and seed gets the same colours.
//   paintChoices(grid, isUnlocked) -> the paints to offer the player: theirs to use, and like no car on the grid
//   repaint(loadout, liveryId) -> the build in another paint (a metallic one comes in the metallic finish)
import { hash32 } from '../engine/prng.js';
import { SLOTS, sanitizeKit } from './carParts.js';
import { CAR_KIT_SLOTS } from '../contracts.js';
import { LIVERIES, LIVERY_IDS, METALLIC_IDS, STARTER, DEFAULT_LOADOUT, copyLoadout, sanitizeLoadout } from './loadouts.js';

export const ALIKE = Object.freeze({
  SHARE: 0.8,      // of the pieces other than the chassis: one part of the three may differ, two may not
  // Colours closer than PAINT look the same. OKLab distance with lightness at LIGHT of its weight, because the light on the
  // road changes how bright a paint looks and not its hue: the whites and silver are within 0.045, the two greens 0.063
  // apart, graphite and the dark green 0.074, red and orange 0.10.
  PAINT: 0.07, LIGHT: 0.5,
});
const REPAINT_SALT = 0x5041494e;      // 'PAIN'
const OTHER_PARTS = SLOTS.filter((s) => s !== 'chassis');

/** An sRGB colour in OKLab, where equal distances look about equally different. */
function oklab(hex) {
  const lin = (c) => { const v = (c & 255) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const r = lin(hex >> 16), g = lin(hex >> 8), b = lin(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
const LAB = Object.fromEntries(LIVERY_IDS.map((id) => [id, oklab(LIVERIES[id].primary)]));
/** How different two paints look on the body: 0 the same, about 0.1 for red against orange. An unknown id is the default paint, as on the car. */
export function paintDistance(a, b) {
  const p = LAB[a] || LAB[DEFAULT_LOADOUT.liveryId], q = LAB[b] || LAB[DEFAULT_LOADOUT.liveryId];
  return Math.hypot((p[0] - q[0]) * ALIKE.LIGHT, p[1] - q[1], p[2] - q[2]);
}
/** The share of the pieces other than the chassis that two builds have in common, 0 ... 1. */
export function sharedPieces(a, b) {
  const ka = sanitizeKit(a.kit, a.parts.chassis), kb = sanitizeKit(b.kit, b.parts.chassis);
  const same = OTHER_PARTS.filter((s) => a.parts[s] === b.parts[s]).length + CAR_KIT_SLOTS.filter((s) => ka[s] === kb[s]).length;
  return same / (OTHER_PARTS.length + CAR_KIT_SLOTS.length);
}
const samePaint = (a, b) => paintDistance(a.liveryId, b.liveryId) < ALIKE.PAINT;
export const looksAlike = (a, b) => a.parts.chassis === b.parts.chassis && sharedPieces(a, b) >= ALIKE.SHARE && samePaint(a, b);
export const twinsOf = (grid, id) => grid.flatMap((l, k) => (k !== id && looksAlike(l, grid[id]) ? [k] : []));

/** `loadout` in another paint. A metallic paint brings the metallic finish: in gloss, gold is only yellow. */
export function repaint(loadout, liveryId) {
  const next = copyLoadout(sanitizeLoadout(loadout));
  next.liveryId = liveryId;
  if (METALLIC_IDS.includes(liveryId)) next.look.finish = 'metallic';
  return next;
}

export function settleGrid(grid, seed = 0) {
  const out = grid.slice(), first = hash32(seed >>> 0, REPAINT_SALT) % METALLIC_IDS.length;
  for (let id = 1; id < out.length; id++) {
    if (!out.some((l, k) => k < id && looksAlike(l, out[id]))) continue;
    // the first metallic, from a place of the seed's choosing, that no car on the grid comes near
    const free = METALLIC_IDS.map((_, k) => METALLIC_IDS[(first + k) % METALLIC_IDS.length]).find((m) => out.every((l) => paintDistance(m, l.liveryId) >= ALIKE.PAINT));
    if (free) out[id] = repaint(out[id], free);
  }
  return out;
}

export function paintChoices(grid, isUnlocked = () => false) {
  const mine = LIVERY_IDS.filter((id) => !METALLIC_IDS.includes(id) && (STARTER.livery.includes(id) || isUnlocked('livery', id) === true));
  const clear = (id) => grid.every((l) => paintDistance(id, l.liveryId) >= ALIKE.PAINT);
  return [...mine, ...METALLIC_IDS].filter(clear);
}
