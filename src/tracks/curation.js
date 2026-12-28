// src/tracks/curation.js — the gates for a hand-curated catalog slot and the curate pass over the golden fixture
// (plan 04 section 4.6; reference run-curate.mjs). Pure: runs in Node (scripts/curate.mjs) and in the browser (the
// Studio's curation panel).
import { buildCatalog } from './catalog.js';
import { buildTrack } from '../engine/trackGrammar.js';
import { TIER_LEN, TIER_SIG_MIN, SIGNATURE, sigFamily } from '../engine/chunkLibrary.js';
import { TL, TL3 } from '../engine/trackLayout.js';
import { validateFairness, obstacleHash, padHash } from '../engine/obstacles.js';
import { runLap } from '../engine/lapSim.js';

export const CURATE = Object.freeze({ PACES: [0.62, 0.78, 0.90], MAX_ROW_HITS: 1, MAX_WALL: 0, MAX_LENGTH: 8000 });

/** The tier's length window for a curated slot: [low · 0.85, min(8000, high · 1.08)] of the generator that built it; from version 3 on, high takes in what a loop and a spiral add. */
export function tierWindow(tier, version = 1) {
  const [lo, hi] = version >= 2 ? TL.LENGTH[tier] : TIER_LEN[tier], longer = version >= 3 ? TL3.LONGER : 0;
  return [lo * 0.85, Math.min(CURATE.MAX_LENGTH, (hi + longer) * 1.08)];
}

/** Signature families among the outbound chunks of a built track. */
export function signatureFamilies(track) {
  return new Set(track.chunks.filter((c) => c.role === 'outbound' && SIGNATURE.has(c.chunkId)).map((c) => sigFamily(c.chunkId)));
}

/**
 * Everything the generated catalog passed, measured on the track itself (04 section 4.6, "Gates"): fairness, the tier's
 * length window, the tier's signature families, and a clean timed lap at each of three paces with at most one
 * obstacle row hit over the three. Returns { problems, report, laps, families }.
 */
export function checkCuratedTrack(track, tier) {
  if (!track || track.error) {
    return { problems: [`does not build: ${track ? JSON.stringify(track.problems || track.reasons || track.error) : 'no track'}`], report: '', laps: [], families: 0 };
  }
  const problems = [];
  const viol = validateFairness(track);
  if (viol.length) problems.push(`${viol.length} fairness violations`);
  const [lo, hi] = tierWindow(tier, track.grammarVersion), sigMin = (track.grammarVersion >= 2 ? TL.SIG_MIN : TIER_SIG_MIN)[tier];
  if (track.length < lo || track.length > hi) problems.push(`length ${track.length.toFixed(0)} m outside the tier window ${lo.toFixed(0)}..${hi.toFixed(0)} m`);
  const families = signatureFamilies(track).size;
  if (families < sigMin) problems.push(`${families} signature families, the tier needs ${sigMin}`);
  const laps = CURATE.PACES.map((pace) => runLap(track, { pace }));
  let hits = 0;
  laps.forEach((l, k) => {
    const p = CURATE.PACES[k];
    hits += l.hits;
    if (!l.finished) problems.push(`pace ${p}: lap not finished`);
    if (l.falls) problems.push(`pace ${p}: ${l.falls} falls`);
    if (l.wall > CURATE.MAX_WALL) problems.push(`pace ${p}: ${l.wall.toFixed(2)} s on a rail`);
    if (l.hard) problems.push(`pace ${p}: ${l.hard} hard landings`);
  });
  if (hits > CURATE.MAX_ROW_HITS) problems.push(`${hits} obstacle rows hit over the three laps`);
  const rows = new Set(track.obstacles.map((o) => o.t)).size;
  const report = `seed ${track.recipe.seed} | attempt ${track.attempt} | ${track.length.toFixed(0)} m | rows ${rows} pads ${track.pads.length} gaps ${track.gaps.length}`
    + ` | signature families ${families} | laps ${laps.map((l) => l.lapTime.toFixed(1)).join(' / ')} s`;
  return { problems, report, laps, families };
}

// ------------------------------------------------------------------------------------------------ the golden fixture
/** The nine compared fields of a golden entry (with id and the descriptive fields of 04 section 4.2). */
export const GOLDEN_FIELDS = ['name', 'seed', 'attempt', 'length', 'geometryHash', 'attrHash', 'padHash', 'obstacleHash', 'exactHash'];

/** A fixture entry from a recipe and its built track (04 section 4.2). */
export function goldenEntry(recipe, track) {
  const e = {
    id: recipe.id, name: recipe.name, seed: recipe.seed, attempt: track.attempt, length: Math.round(track.length * 100) / 100,
    chunks: track.chunks.filter((c) => !c.isReturn).map((c) => c.chunkId), nChunks: track.chunks.length,
    geometryHash: track.geometryHash, attrHash: track.attrHash, padHash: padHash(track.pads), obstacleHash: obstacleHash(track.obstacles),
    exactHash: track.exactHash, pads: track.pads.length, obstacles: track.obstacles.length, rows: new Set(track.obstacles.map((o) => o.t)).size,
    gaps: track.gaps.length, anchors: track.anchors.length,
  };
  if (recipe.chunkSequence) e.chunkSequence = recipe.chunkSequence.slice();
  return e;
}

const sameSeq = (a, b) => (a || []).join(',') === (b || []).join(',');

/**
 * The curate pass (04 section 4.6, "scripts/curate.mjs"): rebuild the catalog with `overrides`, put every replaced slot
 * through checkCuratedTrack, copy every other entry (renaming it when the catalog's name moved), and refuse duplicate
 * names within a theme. Returns { ok, changed: [{ id, report, problems }], renamed: [id], drift: [message], tracks }
 * where `tracks` is the fixture's new track list.
 */
export function curate(golden, overrides) {
  const cat = buildCatalog(golden.masterSeed, overrides), byId = new Map(golden.tracks.map((t) => [t.id, t]));
  const res = { ok: true, changed: [], renamed: [], drift: [], tracks: [] };
  for (const id of Object.keys(overrides)) if (!byId.has(id)) { res.ok = false; res.drift.push(`unknown catalog slot ${id}`); }
  for (const th of new Set(cat.map((r) => r.themeId))) {
    const names = cat.filter((r) => r.themeId === th).map((r) => r.name);
    const dup = names.filter((n, k) => names.indexOf(n) !== k);
    if (dup.length) { res.ok = false; res.drift.push(`duplicate name in ${th}: ${[...new Set(dup)].join(', ')}`); }
  }
  for (const recipe of cat) {
    const g = byId.get(recipe.id);
    if (!g) { res.ok = false; res.drift.push(`${recipe.id} is not in the fixture`); continue; }
    if (g.seed === recipe.seed && sameSeq(g.chunkSequence, recipe.chunkSequence)) {
      // an untouched slot may only change its name; it is not rebuilt here: the golden check covers its geometry
      const e = { ...g };
      if (g.name !== recipe.name) { e.name = recipe.name; res.renamed.push(recipe.id); }
      res.tracks.push(e);
      continue;
    }
    const track = buildTrack(recipe);
    if (track.error) {
      res.ok = false;
      res.changed.push({ id: recipe.id, report: `${g.name} -> ${recipe.name} | seed ${recipe.seed}`, problems: [`does not build: ${JSON.stringify(track.problems || track.reasons)}`] });
      res.tracks.push(g);
      continue;
    }
    const { problems, report } = checkCuratedTrack(track, recipe.tier);
    if (problems.length) res.ok = false;
    const entry = goldenEntry(recipe, track);
    res.changed.push({ id: recipe.id, report: `${g.name} -> ${recipe.name} | ${report} | ${entry.chunks.join(' ')}`, problems });
    res.tracks.push(entry);
  }
  return res;
}

/** The summary line: `curate: R replaced, N renamed, U untouched | OK` (or FAILED). */
export function curateSummary(res, total) {
  return `curate: ${res.changed.length} replaced, ${res.renamed.length} renamed, ${total - res.changed.length - res.renamed.length} untouched | ${res.ok ? 'OK' : 'FAILED'}`;
}

/**
 * The Studio's Export (04 section 4.6): the complete CURATED_OVERRIDES statement for `picks`
 * ({ [catalog id]: { seed, chunkSequence?, name? } }), in catalog order, ready to paste into catalog.js.
 */
export function overridesSource(picks) {
  const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const lines = buildCatalog().map((r) => r.id).filter((id) => picks[id]).map((id) => {
    const p = picks[id], parts = [`seed: ${p.seed >>> 0}`];
    if (p.chunkSequence && p.chunkSequence.length) parts.push(`chunkSequence: [${p.chunkSequence.map(q).join(', ')}]`);
    if (p.name) parts.push(`name: ${JSON.stringify(String(p.name))}`);
    return `  ${q(id)}: { ${parts.join(', ')} },`;
  });
  return ['export const CURATED_OVERRIDES = Object.freeze({', ...lines, '});'].join('\n');
}
