// src/meta/officialTracks.js — the 150 medal tracks (Stage 5 prompt 6.1): the 120 catalog circuits driven as a car and the
// 30 Jet-Extreme courses flown as a jet. Medals are stored and paid only on these pairs; any other track shows medal
// times but keeps none. Pure: built once from the two catalogs.
import { buildCatalog, recordKey } from '../tracks/catalog.js';
import { buildJetCatalog } from '../tracks/jetCourses.js';

let keys = null;
/** The record keys of the 150 official pairs. */
export function officialKeys() {
  return keys || (keys = new Set([...buildCatalog().map((r) => recordKey(r, 'car')), ...buildJetCatalog().map((r) => recordKey(r, 'jet'))]));
}
/** recordKey(recipe, vehicle) when that pair is one of the 150, else null (the `officialKey` createMetaGame takes). */
export function officialKey(recipe, vehicle) {
  if (!recipe) return null;
  const k = recordKey(recipe, vehicle === 'jet' ? 'jet' : 'car');
  return officialKeys().has(k) ? k : null;
}
/** The 150 recipes in share-code order: the circuits, then the jet courses (shareCodec's catalog index). */
export const shareCatalog = () => [...buildCatalog(), ...buildJetCatalog()];
