// scripts/validate.mjs — whole-catalog and statistical checks (Stage 1, 07 section 7.3).
//
//   node scripts/validate.mjs                    every check that exists so far, default sample
//   node scripts/validate.mjs --only=golden,laps only the named checks
//   node scripts/validate.mjs --full             races on all 120 tracks instead of every 4th
//   node scripts/validate.mjs --accept           also the 480-recipe generator acceptance run
//   node scripts/validate.mjs --verbose          per-track lines
//   node scripts/validate.mjs --only=race-fast --speedScale=1.5
//
// Each check prints `name  PASS|FAIL  summary  (seconds)` and a metric table. Exit code 1 if any hard or soft
// limit is broken. Report-only metrics never fail.

import fs from 'node:fs';
import { Vector3 } from 'three';
import { FRAME_COUNT, THEME_IDS } from '../src/contracts.js';
import { buildCatalog } from '../src/tracks/catalog.js';
import { buildTrack } from '../src/engine/trackGrammar.js';
import { padHash } from '../src/engine/obstacles.js';
import { surfaceSteps } from './lib/synthTracks.mjs';

// ---------------------------------------------------------------------------------------------------------------
// Limits. Every limit lives here, so a changed limit is visible in a diff.
// class: 'hard' (invariant), 'soft' (band around measured or designed behaviour), 'report' (never fails)
// ---------------------------------------------------------------------------------------------------------------
export const LIMITS = Object.freeze({
  golden: { matches: 120 },
  frames: {
    basisEps: 1e-9,             // unit length, orthogonality, B - T x N
    arcEps: 1e-9,               // arcLength = t * length
    wrapDot: 0.999,             // normal[799] . normal[0] and tangent[799] . tangent[0] above this
    normalStepDeg: 30,          // largest rotation between neighbouring normals (reference 21.7)
    tangentStepDeg: 15,         // ... and tangents (reference 11.1)
    surfaceStep: 0.001,         // metres (reference under 0.0001 over 371 profile switches)
    gridSlots: 8,
  },
  accept: { built: 480, fairness: 0 },
});

// ---------------------------------------------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------------------------------------------
function parseFlags(argv) {
  const flags = { only: null, full: false, accept: false, verbose: false, speedScale: null };
  for (const arg of argv) {
    const [k, v] = arg.replace(/^--/, '').split('=');
    if (k === 'only') flags.only = new Set(v.split(',').map((s) => s.trim()).filter(Boolean));
    else if (k === 'full') flags.full = true;
    else if (k === 'accept') flags.accept = true;
    else if (k === 'verbose') flags.verbose = true;
    else if (k === 'speedScale') flags.speedScale = Number(v);
    else throw new Error(`validate: unknown flag ${arg}`);
  }
  return flags;
}

// ---------------------------------------------------------------------------------------------------------------
// Metric helpers. A check returns { summary, metrics: [ {name, value, limit, cls, ref, ok} ] }.
// ---------------------------------------------------------------------------------------------------------------
export function metric(name, value, ok, limit, cls = 'hard', ref = '') {
  return { name, value, ok: cls === 'report' ? true : !!ok, limit: limit ?? '', cls, ref };
}
const fmtVal = (v) => (typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toPrecision(4)) : String(v));

// ---------------------------------------------------------------------------------------------------------------
// Check registry. Order is the order of execution. `optIn` checks run only with their flag.
// ---------------------------------------------------------------------------------------------------------------
const CHECKS = [];
function register(name, run, opts = {}) { CHECKS.push({ name, run, optIn: opts.optIn || null }); }

// Shared context: the 120 catalog tracks are built once and shared by all checks.
const ctx = { flags: null, cache: new Map() };
export function shared(key, make) {
  if (!ctx.cache.has(key)) ctx.cache.set(key, make());
  return ctx.cache.get(key);
}


// ---------------------------------------------------------------------------------------------------------------
// The catalog, built once
// ---------------------------------------------------------------------------------------------------------------
const GOLDEN_PATH = new URL('./golden/catalog.v1.json', import.meta.url);
const golden = () => shared('golden', () => JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')));
const catalogTracks = () => shared('tracks', () => {
  const g = golden();
  return buildCatalog(g.masterSeed).map((recipe) => ({ recipe, track: buildTrack(recipe) }));
});

// ---------------------------------------------------------------------------------------------------------------
// golden: rebuild the 120 catalog tracks and compare with the fixture (reference verify-golden.mjs)
// ---------------------------------------------------------------------------------------------------------------
register('golden', () => {
  const g = golden();
  const byId = new Map(g.tracks.map((t) => [t.id, t]));
  const lines = [];
  let match = 0, mismatch = 0;
  for (const { recipe, track: tr } of catalogTracks()) {
    const e = byId.get(recipe.id);
    if (!e || tr.error) { mismatch++; lines.push(`MISSING/FAILED ${recipe.id}`); continue; }
    if ((e.chunkSequence || []).join(',') !== (recipe.chunkSequence || []).join(',')) { mismatch++; lines.push(`MISMATCH ${recipe.id} chunkSequence`); continue; }
    const got = {
      name: recipe.name, seed: recipe.seed, attempt: tr.attempt, length: Math.round(tr.length * 100) / 100,
      geometryHash: tr.geometryHash, attrHash: tr.attrHash, padHash: padHash(tr.pads), exactHash: tr.exactHash,
    };
    let bad = null;
    for (const k of Object.keys(got)) if (got[k] !== e[k]) { bad = `${k} expected ${e[k]} got ${got[k]}`; break; }
    if (bad) { mismatch++; lines.push(`MISMATCH ${recipe.id} ${bad}`); } else match++;
  }
  
  return {
    summary: `${match} of ${g.tracks.length} tracks match on 8 fields (exactHash included)`,
    metrics: [metric('tracks matching the fixture', match, match === LIMITS.golden.matches, `${LIMITS.golden.matches} of 120`, 'hard', '120')],
    lines,
  };
});

// ---------------------------------------------------------------------------------------------------------------
// frames: frame, chunk, pad and grid invariants, and surface continuity, on every catalog track
// ---------------------------------------------------------------------------------------------------------------
register('frames', () => {
  const L = LIMITS.frames, N = FRAME_COUNT;
  const tmp = new Vector3();
  let basis = 0, tExact = 0, arc = 0, wrapN = 1, wrapT = 1, nStep = 0, tStep = 0, chunkBad = 0, padBad = 0, gapBad = 0, gridBad = 0, surf = 0, switches = 0;
  const lines = [];
  const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, a.dot(b) / (a.length() * b.length())))) * 180 / Math.PI;
  for (const { recipe, track: tr } of catalogTracks()) {
    if (tr.error) { chunkBad++; continue; }
    const F = tr.frames;
    for (let i = 0; i < N; i++) {
      const f = F[i];
      basis = Math.max(basis, Math.abs(f.tangent.length() - 1), Math.abs(f.normal.length() - 1), Math.abs(f.binormal.length() - 1),
        Math.abs(f.tangent.dot(f.normal)), Math.abs(f.tangent.dot(f.binormal)), Math.abs(f.normal.dot(f.binormal)),
        tmp.crossVectors(f.tangent, f.normal).sub(f.binormal).length());
      if (f.t !== i / N) tExact++;
      arc = Math.max(arc, Math.abs(f.arcLength - f.t * tr.length));
      const g = F[(i + 1) % N];
      nStep = Math.max(nStep, ang(f.normal, g.normal)); tStep = Math.max(tStep, ang(f.tangent, g.tangent));
    }
    wrapN = Math.min(wrapN, F[N - 1].normal.dot(F[0].normal)); wrapT = Math.min(wrapT, F[N - 1].tangent.dot(F[0].tangent));
    const C = tr.chunks;
    let cOk = C.length > 0 && C[0].tStart === 0 && C[C.length - 1].tEnd === 1;
    for (let k = 0; k + 1 < C.length; k++) if (C[k].tEnd !== C[k + 1].tStart) cOk = false;
    if (!cOk) { chunkBad++; lines.push(`${recipe.id}: chunks not contiguous`); }
    for (const p of tr.pads) if (!(p.tStart >= 0 && p.tStart < p.tEnd && p.tEnd <= 1)) { padBad++; lines.push(`${recipe.id}: pad ${p.id}`); }
    const gapFrames = new Set();
    for (const gp of tr.gaps) {
      const a = Math.round(gp.tStart * N), b = Math.round(gp.tEnd * N);
      for (let i = a; i !== b; i = (i + 1) % N) gapFrames.add(i);
    }
    for (let i = 0; i < N; i++) if (F[i].isGap !== gapFrames.has(i)) { gapBad++; lines.push(`${recipe.id}: gap frame ${i}`); break; }
    if (tr.grid.length !== L.gridSlots) gridBad++;
    const st = surfaceSteps(tr);
    switches += st.switches;
    if (st.worst > surf) surf = st.worst;
    if (st.worst > L.surfaceStep) lines.push(`${recipe.id}: surface step ${st.worst.toFixed(5)} m at frame ${st.at}`);
  }
  return {
    summary: `120 tracks, ${switches} profile switches, largest surface step ${surf.toExponential(1)} m`,
    metrics: [
      metric('frame bases: unit, orthogonal, B = T x N (worst)', basis, basis <= L.basisEps, L.basisEps, 'hard', '4.4e-16'),
      metric('frames whose t is not i / 800', tExact, tExact === 0, 0),
      metric('arcLength - t * length (worst)', arc, arc <= L.arcEps, L.arcEps),
      metric('normal[799] . normal[0] (lowest)', wrapN, wrapN > L.wrapDot, `> ${L.wrapDot}`),
      metric('tangent[799] . tangent[0] (lowest)', wrapT, wrapT > L.wrapDot, `> ${L.wrapDot}`),
      metric('largest normal step (deg)', nStep, nStep <= L.normalStepDeg, L.normalStepDeg, 'hard', '21.7'),
      metric('largest tangent step (deg)', tStep, tStep <= L.tangentStepDeg, L.tangentStepDeg, 'hard', '11.1'),
      metric('tracks with chunks that are not contiguous', chunkBad, chunkBad === 0, 0),
      metric('pads outside 0 <= tStart < tEnd <= 1', padBad, padBad === 0, 0),
      metric('tracks whose gap frames differ from isGap', gapBad, gapBad === 0, 0),
      metric('tracks without 8 grid slots', gridBad, gridBad === 0, 0),
      metric('largest surface step at a frame (m)', surf, surf <= L.surfaceStep, L.surfaceStep, 'hard', '< 0.0001'),
    ],
    lines,
  };
});

// ---------------------------------------------------------------------------------------------------------------
// accept (--accept): 480 recipes outside the catalog (reference run-accept.mjs)
// ---------------------------------------------------------------------------------------------------------------
register('accept', () => {
  const t0 = process.hrtime.bigint();
  const fails = {};
  let ok = 0, total = 0, attSum = 0, worst = 0;
  const lines = [];
  for (let tier = 0; tier < 4; tier++) for (let th = 0; th < 4; th++) for (let k = 0; k < 30; k++) {
    const recipe = { v: 1, id: 'x', name: 'x', themeId: THEME_IDS[th], tier, seed: (0x5117 ^ (tier * 7919 + th * 104729 + k * 1299709)) >>> 0, chunkSequence: null, source: 'random' };
    total++;
    const tr = buildTrack(recipe, (a, r) => { if (r !== 'ok') fails[r] = (fails[r] || 0) + 1; });
    if (tr.error) { lines.push(`FAILED seed ${recipe.seed} ${JSON.stringify(tr.reasons)}`); continue; }
    ok++; attSum += tr.attempt + 1; worst = Math.max(worst, tr.attempt + 1);
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / total;
  return {
    summary: `built ${ok}/${total}, failed attempts by reason ${JSON.stringify(fails)}`,
    metrics: [
      metric('recipes built', ok, ok === LIMITS.accept.built, `${LIMITS.accept.built} of 480`, 'hard', '480'),
      metric('mean attempts', attSum / Math.max(1, ok), true, '', 'report', '2.37'),
      metric('worst attempts', worst, true, '', 'report', '12'),
      metric('ms per track', ms, true, '', 'report', '60'),
    ],
    lines,
  };
}, { optIn: 'accept' });

// ---------------------------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------------------------
async function main() {
  const flags = parseFlags(process.argv.slice(2));
  ctx.flags = flags;
  let ran = 0, failed = 0;
  for (const c of CHECKS) {
    if (flags.only && !flags.only.has(c.name)) continue;
    if (!flags.only && c.optIn && !flags[c.optIn]) continue;
    const t0 = process.hrtime.bigint();
    let res;
    try { res = await c.run(ctx); } catch (err) {
      res = { summary: `threw: ${err && err.stack ? err.stack : err}`, metrics: [metric('no exception', 'threw', false, 'none')] };
    }
    const secs = Number(process.hrtime.bigint() - t0) / 1e9;
    const ok = res.metrics.every((m) => m.ok);
    ran++; if (!ok) failed++;
    console.log(`${c.name.padEnd(12)} ${ok ? 'PASS' : 'FAIL'}  ${res.summary}  (${secs.toFixed(1)} s)`);
    for (const m of res.metrics) {
      console.log(`    ${m.ok ? ' ' : '!'} ${m.name.padEnd(58)} ${fmtVal(m.value).padStart(12)}  limit ${String(m.limit).padEnd(16)} ${m.cls.padEnd(6)} ${m.ref ? 'ref ' + m.ref : ''}`);
    }
    if (res.lines && flags.verbose) for (const l of res.lines) console.log('      ' + l);
  }
  console.log(`validate: ${ran} checks, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main();
