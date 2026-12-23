// src/dev/verifyCatalog.js — the golden check inside the browser (?verify=1). Loaded only by a dynamic import.
// Rebuilds the 120 catalog tracks and compares nine fields with scripts/golden/catalog.v2.json, exactly as the
// `golden` check of scripts/validate.mjs. Returns { matched, total, mismatches: string[], fairness, engine }.
import golden from '../../scripts/golden/catalog.v2.json';
import { buildCatalog } from '../tracks/catalog.js';
import { buildTrack } from '../engine/trackGrammar.js';
import { padHash, obstacleHash, validateFairness } from '../engine/obstacles.js';

export async function verifyCatalog(onProgress) {
  const byId = new Map(golden.tracks.map((t) => [t.id, t]));
  const mismatches = [];
  let matched = 0, fairness = 0, n = 0;
  for (const recipe of buildCatalog(golden.masterSeed)) {
    const g = byId.get(recipe.id);
    const tr = buildTrack(recipe);
    n++;
    if (!g || tr.error) { mismatches.push(`${recipe.id}: missing or failed`); continue; }
    if ((g.chunkSequence || []).join(',') !== (recipe.chunkSequence || []).join(',')) { mismatches.push(`${recipe.id}: chunkSequence`); continue; }
    fairness += validateFairness(tr).length;
    const got = {
      name: recipe.name, seed: recipe.seed, attempt: tr.attempt, length: Math.round(tr.length * 100) / 100,
      geometryHash: tr.geometryHash, attrHash: tr.attrHash, padHash: padHash(tr.pads), obstacleHash: obstacleHash(tr.obstacles), exactHash: tr.exactHash,
    };
    let bad = null;
    for (const k of Object.keys(got)) if (got[k] !== g[k]) { bad = `${recipe.id}: ${k} expected ${g[k]} got ${got[k]}`; break; }
    if (bad) mismatches.push(bad); else matched++;
    if (onProgress && n % 10 === 0) { onProgress(n, golden.tracks.length); await new Promise((r) => setTimeout(r, 0)); }
  }
  const engine = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
  return { matched, total: golden.tracks.length, mismatches, fairness, engine };
}
