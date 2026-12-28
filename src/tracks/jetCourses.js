// src/tracks/jetCourses.js — the six jet chunks and the 30 Jet-Extreme courses (Stage 4).
//
// GENERATOR FILE: data and pure functions, the determinism rules of the track grammar apply (trigonometry through
// dmath only, random values drawn in the order written). A jet course is a TrackRecipe with vehicle: 'jet' and a
// curated chunkSequence that mixes the 20 car chunks with the six jet chunks. It is built with the grammar's own
// turtle, return solver, frame builder, gates and obstacle planner, so a jet course is an ordinary TrackDef: the road
// mesh, the art layers, the minimap and the race need nothing new. What differs from buildTrack: the chain follows the
// sequence exactly (no weighted choice), jet chunks may be steeper (JC.MAX_PITCH), and the six jet ids label frames.
// The 120-track catalog and its golden fixture do not pass through this file.

import { Vector3 } from 'three';
import { CHUNK_IDS, JET_CHUNK_IDS, THEME_IDS, GRAMMAR_VERSION } from '../contracts.js';
import { mulberry32, hash32, uniform as U } from '../engine/prng.js';
import { DEG, dsin } from '../engine/dmath.js';
import { SOCK, adjacency, BUILD, NOMINAL_LEN, TIER_TIGHT, TIER_WIDTH } from '../engine/chunkLibrary.js';
import { G, runPrimitive, closureScore, solveReturn, assemble, selfClearance, finalize } from '../engine/trackGrammar.js';
import { buildFrames, attachQueries } from '../engine/spline.js';
import { planObstacles, validateFairness } from '../engine/obstacles.js';
import { buildTrack } from '../engine/trackGrammar.js';

export const JC = Object.freeze({
  MASTER_SEED: 0x4A455458,       // 'JETX'
  STREAM_CHAIN: 0x4A434841,      // 'JCHA'
  MAX_PITCH: 80 * DEG,           // steepest centreline of a jet course (the car gate is 66 degrees)
  MAX_ATTEMPTS: 24,
  TAIL_MAX: 6,                   // sweepers and straights added after the sequence to reach a closure
  EXIT_SPEED: 100,               // m/s: the speed socket of every jet chunk
  MIN_JET_CHUNKS: 2,
  WIDTH: 1.25,                   // the road of a jet course against a circuit's of its tier: a jet is 5 m across, a car 2
  TIER_SLOTS: Object.freeze([[2, 2, 2, 2], [2, 2, 2, 2], [2, 2, 2, 1], [2, 2, 2, 1]]),   // per theme, by tier: 8, 8, 7, 7
});

// ------------------------------------------------------------------------------------------------ the six jet chunks
// Primitives as in chunkLibrary.js. Every jet chunk enters and leaves flat, upright and open.
export const JET_BUILD = {
  // a rail-less ribbon that snakes over the abyss; two gaps break it between the turns
  abyss_canyon_slalom: (r, c) => {
    const a = U(r, 34, 46) * c.tight * DEG, l = U(r, 150, 190), d = c.dir;
    return [
      { len: 70, w: 0.6, rails: false },
      { len: l, turn: d * a, bank: d * 16 * DEG, w: 0.6, rails: false },
      { len: 50, gap: true, w: 0.6, rails: false },
      { len: 1.3 * l, turn: -2 * d * a, bank: -d * 22 * DEG, w: 0.6, rails: false },
      { len: 50, gap: true, w: 0.6, rails: false },
      { len: l, turn: d * a, bank: d * 16 * DEG, w: 0.6, rails: false },
      { len: 70, w: 1 },
    ];
  },
  // a tube that stands almost on end: up the shaft and over the top
  vertical_reactor_shaft: (r) => [
    { len: 60, w: 1.3 },
    { len: 170, dPitch: 76 * DEG, profile: 'tunnel', w: 1.3 },
    { len: U(r, 110, 160), profile: 'tunnel', w: 1.3 },
    { len: 170, dPitch: -76 * DEG, profile: 'tunnel', w: 1.3 },
    { len: 60, w: 1 },
  ],
  // half a roll, a run with the sky below, the other half
  inverted_sky_rings: (r) => {
    const s = r() < 0.5 ? 1 : -1;
    return [{ len: 40 }, { len: 180, dRoll: s * 180 * DEG }, { len: U(r, 260, 340) }, { len: 180, dRoll: s * 180 * DEG }, { len: 40 }];
  },
  // a wide, rail-less run where the aerial hazards stand at the tightest fair spacing
  orbital_debris_field: (r, c) => [
    { len: 80, w: 1.35, rails: false },
    { len: U(r, 420, 520), turn: c.dir * U(r, 10, 24) * DEG, w: 1.35, rails: false },
    { len: 80, w: 1 },
  ],
  // two decks that wind once around each other
  twin_helix_weave: (r) => {
    const s = r() < 0.5 ? 1 : -1;
    return [
      { len: 130, profile: 'split', split: 10, w: 1.15 },
      { len: U(r, 320, 400), profile: 'split', split: 10, w: 1.15, dRoll: s * 360 * DEG },
      { len: 150, profile: 'split', split: 0, w: 1 },
    ];
  },
  // the deck ends, the course falls away at 44 degrees, a wide deck catches it
  atmosphere_reentry_dive: (r) => [
    { len: 110, dPitch: -44 * DEG, w: 1.3 },
    { len: U(r, 200, 260), gap: true, w: 1.5 },
    { len: 190, dPitch: 44 * DEG, w: 1.2 },
    { len: 60, w: 1 },
  ],
};
/** Nominal length in metres (mean of the parameter ranges): sizes a sequence, as NOMINAL_LEN does for car chunks. */
export const JET_NOMINAL_LEN = Object.freeze({
  abyss_canyon_slalom: 801, vertical_reactor_shaft: 595, inverted_sky_rings: 740, orbital_debris_field: 630,
  twin_helix_weave: 640, atmosphere_reentry_dive: 590,
});
/** Jet chunks inside which the obstacle planner places no row and the element planner no aerial hazard. */
export const JET_HAZARD_FREE = new Set(['abyss_canyon_slalom', 'vertical_reactor_shaft', 'inverted_sky_rings', 'twin_helix_weave', 'atmosphere_reentry_dive']);
/** Landmark anchors of the jet chunks, in the Stage 2 anchor kinds. */
export const JET_ANCHOR_KIND = Object.freeze({
  abyss_canyon_slalom: 'bridge', vertical_reactor_shaft: 'spire', inverted_sky_rings: 'inversion', twin_helix_weave: 'corkscrew',
  atmosphere_reentry_dive: 'drop',
});
const EXT = Object.freeze({ ids: JET_CHUNK_IDS, hazardFree: JET_HAZARD_FREE, anchorKind: JET_ANCHOR_KIND, width: JC.WIDTH });
const isJetChunk = (id) => JET_CHUNK_IDS.includes(id);
const lenOf = (id) => (isJetChunk(id) ? JET_NOMINAL_LEN[id] : NOMINAL_LEN[id]);

// ------------------------------------------------------------------------------------------------ sequence rules
/**
 * Problems of a jet course sequence (empty when it can be attempted). Car chunks keep the grammar's adjacency among
 * themselves; a jet chunk needs a flat, upright socket on both sides, takes any entry speed and leaves at EXIT_SPEED.
 */
export function jetSequenceIssues(seq) {
  const problems = [];
  if (!Array.isArray(seq) || seq.length === 0) return ['sequence is empty'];
  if (seq.length > G.CUSTOM_MAX_CHUNKS) problems.push(`at most ${G.CUSTOM_MAX_CHUNKS} chunks`);
  let prev = 'straight_sprint', inverted = false, tunnels = 0, jets = 0;
  seq.forEach((id, i) => {
    const jet = isJetChunk(id), at = `#${i + 1}`;
    if (!jet && !CHUNK_IDS.includes(id)) { problems.push(`${at}: unknown chunk "${id}"`); return; }
    const prevJet = isJetChunk(prev);
    if (jet) {
      jets++;
      if (prev === id) problems.push(`${at}: ${id} cannot follow itself`);
      if (!prevJet && SOCK[prev][1] !== 'flat') problems.push(`${at}: ${id} needs a flat exit before it`);
      if (inverted) problems.push(`${at}: ${id} cannot start inverted`);
    } else {
      if (prevJet) { if (SOCK[id][0] !== 'flat' || JC.EXIT_SPEED < SOCK[id][2] || JC.EXIT_SPEED > SOCK[id][3]) problems.push(`${at}: ${id} cannot follow ${prev}`); }
      else if (!adjacency(prev, id)) problems.push(`${at}: ${id} cannot follow ${prev}`);
      if (id === 'inverted_ceiling_tunnel') { if (!inverted) problems.push(`${at}: tunnel needs a mobius_half_flip before it`); else tunnels++; }
      else if (id === 'mobius_half_flip') { if (inverted && tunnels === 0) problems.push(`${at}: put an inverted_ceiling_tunnel between two flips`); inverted = !inverted; if (inverted) tunnels = 0; }
      else if (inverted) problems.push(`${at}: ${id} cannot be flown inverted`);
    }
    prev = id;
  });
  let est = G.START_STRAIGHT; for (const id of seq) est += lenOf(id) || 0;
  if (est > G.CUSTOM_MAX_OUT) problems.push(`sequence is too long: about ${Math.round(est)} m of ${G.CUSTOM_MAX_OUT} m`);
  if (jets < JC.MIN_JET_CHUNKS) problems.push(`a jet course has at least ${JC.MIN_JET_CHUNKS} jet chunks`);
  if (inverted) problems.push('sequence ends inverted');
  if (!isJetChunk(prev) && SOCK[prev] && SOCK[prev][1] !== 'flat') problems.push('sequence ends in the air');
  return problems;
}

// ------------------------------------------------------------------------------------------------ chain
const TAIL = ['straight_sprint', 'sweeping_bank_left', 'sweeping_bank_right'];
const V3 = Vector3;
const cloneState = (st) => ({ p: st.p.clone(), psi: st.psi, phi: st.phi, roll: st.roll, w: st.w, split: st.split, lift: st.lift, s: st.s });

/**
 * The outbound chain of a jet course: the start straight, the sequence in order, then up to TAIL_MAX tail chunks (the
 * best of straight, left sweeper and right sweeper by the grammar's closure score) until the return solver closes the
 * loop. Returns the same shape as the grammar's buildChain: { cps, inst, st, Ltot, wind, retn } or { fail }.
 */
export function buildJetChain(recipe, attempt) {
  const seq = recipe.chunkSequence, tier = recipe.tier;
  const rng = mulberry32(hash32(recipe.seed, attempt, JC.STREAM_CHAIN));
  let est = G.START_STRAIGHT; for (const id of seq) est += lenOf(id);
  const Ltot = est / G.OUT_FRACTION, LoutTarget = est;
  // the course winds the way most of its sweepers turn; a draw decides a tie
  let net = 0; for (const id of seq) net += id === 'sweeping_bank_right' ? 1 : id === 'sweeping_bank_left' ? -1 : 0;
  const draw = rng() < 0.5 ? 1 : -1, wind = net > 0 ? 1 : net < 0 ? -1 : draw;
  const st = { p: new V3(0, 0, 0), psi: 0, phi: 0, roll: 0, w: 1, split: 0, lift: 0, s: 0 };
  const cps = [{ pos: st.p.clone(), roll: 0, width: 1, profile: 'open', gap: false, rails: true, split: 0, lift: 0, psi: 0, phi: 0, chunk: 0 }];
  const inst = [];
  const add = (id, prims, meta = {}) => {
    const idx = inst.length, s0 = st.s;
    for (const pr of prims) runPrimitive(st, pr, (cp) => { cp.chunk = idx; cps.push(cp); });
    inst.push({ id, s0, s1: st.s, ...meta });
  };
  const ctxOf = (cr) => {
    const f = Math.min(1, st.s / LoutTarget);
    return { dir: (wind * st.psi < G.TOTAL_OUT * f ? 1 : -1) * wind * (cr() < 0.8 ? 1 : -1), tier, tight: TIER_TIGHT[tier] };
  };
  add('straight_sprint', [{ len: G.START_STRAIGHT }], { start: true });
  for (let step = 0; step < seq.length; step++) {
    const id = seq[step], cr = mulberry32(hash32(recipe.seed, attempt, step + 1, 1));
    add(id, (JET_BUILD[id] || BUILD[id])(cr, ctxOf(cr)));
  }
  for (let tail = 0; ; tail++) {
    const retn = solveReturn({ cps, inst, st, Ltot, wind, custom: true });
    if (retn) return { cps, inst, st, Ltot, wind, retn };
    if (tail >= JC.TAIL_MAX) return { fail: 'no_closure' };
    let best = null, bestScore = -1;
    const prev = inst[inst.length - 1].id;
    for (let i = 0; i < TAIL.length; i++) {
      const id = TAIL[i];
      if (!isJetChunk(prev) && !adjacency(prev, id)) continue;
      const cr = mulberry32(hash32(recipe.seed, attempt, seq.length + 1 + tail, i + 1));
      const prims = BUILD[id](cr, ctxOf(cr));
      const sim = cloneState(st);
      for (const pr of prims) runPrimitive(sim, pr, () => {});
      const score = closureScore(sim, wind);
      if (score > bestScore) { bestScore = score; best = { id, prims }; }
    }
    if (!best) return { fail: 'no_candidates' };
    add(best.id, best.prims);
  }
}

// ------------------------------------------------------------------------------------------------ public entry
/**
 * Builds the TrackDef of a jet course, with the frame queries attached. Never throws on a bad recipe: returns
 * { error: 'invalid_sequence', problems } or { error: 'no_valid_track', reasons }, like buildTrack.
 */
export function buildJetCourse(recipe, onAttempt) {
  const problems = recipe.vehicle === 'jet' ? jetSequenceIssues(recipe.chunkSequence) : ['recipe is not a jet course'];
  if (problems.length) return { error: 'invalid_sequence', problems };
  const reasons = {};
  const note = (attempt, r) => { reasons[r] = (reasons[r] || 0) + 1; if (onAttempt) onAttempt(attempt, r); };
  for (let attempt = 0; attempt < JC.MAX_ATTEMPTS; attempt++) {
    const chain = buildJetChain(recipe, attempt);
    if (chain.fail) { note(attempt, chain.fail); continue; }
    const fb = buildFrames(assemble(chain, chain.retn), chain.st.roll);
    if (fb.kMax > G.MAX_CURVATURE) { note(attempt, 'curvature'); continue; }
    if (fb.pitchMax > JC.MAX_PITCH) { note(attempt, 'pitch'); continue; }
    if (selfClearance(fb.frames, TIER_WIDTH[recipe.tier] * JC.WIDTH)) { note(attempt, 'self_intersect'); continue; }
    if (fb.L < G.CUSTOM_LEN[0] || fb.L > G.CUSTOM_LEN[1]) { note(attempt, 'length'); continue; }
    const track = finalize(recipe, attempt, chain, fb, EXT);
    track.obstacles = planObstacles(track);
    if (validateFairness(track).length) { note(attempt, 'unfair'); continue; }
    note(attempt, 'ok');
    return attachQueries(track);
  }
  return { error: 'no_valid_track', reasons };
}

/** Builds any recipe: a jet course through buildJetCourse, everything else through the grammar's buildTrack. */
export function buildCourse(recipe, onAttempt) {
  return recipe.vehicle === 'jet' ? buildJetCourse(recipe, onAttempt) : buildTrack(recipe, onAttempt);
}

// ------------------------------------------------------------------------------------------------ the 30 courses
const KEY = Object.freeze({
  sl: 'sweeping_bank_left', sr: 'sweeping_bank_right', ch: 's_chicane', hp: 'hairpin_banked', hc: 'halfpipe_canyon', wu: 'wave_undulation',
  dd: 'vertical_dive_drop', sc: 'upward_spire_climb', gw: 'gauntlet_weave', rs: 'overdrive_recharge_strip', cw: 'corkscrew_360_cw',
  AC: 'abyss_canyon_slalom', RS: 'vertical_reactor_shaft', SR: 'inverted_sky_rings', DF: 'orbital_debris_field', HW: 'twin_helix_weave',
  RD: 'atmosphere_reentry_dive',
});
/** Curated sequences by tier, in KEY codes. A course takes the next unused one of its tier, in theme order. */
export const JET_SEQUENCES = Object.freeze([
  ['sr DF sr SR sr', 'sl SR sl AC sl', 'sr DF sr wu sr AC', 'sl HW sl DF sl', 'sr SR sr HW sr', 'sl AC sl SR sl', 'sr sc sr RD sr DF', 'sl DF sl RS sl dd'],
  ['sr RS sr RD hp DF', 'sl AC sl HW sl SR ch', 'sr DF hp SR sr AC', 'sl SR sl RS sl RD hc', 'sr HW sr AC sr DF wu', 'sl sc sl RD sl HW ch SR', 'sr AC hc DF sr SR sr', 'sl RS sl dd sl DF AC'],
  ['sr RS sr RD hp AC SR', 'sl HW sl DF hp AC sl SR', 'sr SR sr RS ch RD sr DF', 'sl AC cw DF sl RS sl RD', 'sr DF sr HW sr AC gw SR', 'sl RS sl RD sl HW ch DF', 'sr SR hc AC sr DF sr HW', 'sl DF sl RS hp RD SR'],
  ['sr RS sr RD hp AC SR DF', 'sl HW sl RS RD hp AC SR', 'sr AC sr DF RS ch RD HW sr', 'sl SR HW sl AC hp RS RD', 'sr DF RS sr RD hp HW AC', 'sl AC SR sl RS RD hp DF'],
]);
const NAMES = Object.freeze({
  cyber_grid: ['Lattice Climb', 'Signal Run', 'Relay Descent', 'Conduit Weave', 'Grid Ceiling', 'Uplink Spiral', 'Core Shaft', 'Mainframe Fall'],
  astral_vortex: ['Halo Drift', 'Corona Pass', 'Eventide Roll', 'Nebula Stair', 'Perihelion', 'Umbra Weave', 'Zenith Shaft', 'Starfall'],
  solar_ruins: ['Obelisk Rise', 'Sunken Causeway', 'Colonnade Dive', 'Dust Meridian', 'Ziggurat Shaft', 'Eclipse Gate', 'Sandglass Fall'],
  arctic_overdrive: ['Glacier Lift', 'Whiteout Pass', 'Crevasse Run', 'Aurora Roll', 'Icefall Shaft', 'Polar Descent', 'Frost Meridian'],
});
const TIER_SLUG = ['novice', 'pro', 'master', 'hyper'];

let memo = null;
/** The 30 jet course recipes in theme, tier, slot order: ids like 'jet-cyber_grid-pro-02'. Memoised and frozen. */
export function buildJetCatalog() {
  if (memo) return memo;
  const out = [], used = [0, 0, 0, 0];
  THEME_IDS.forEach((themeId, ti) => {
    let nameAt = 0;
    for (let tier = 0; tier < 4; tier++) for (let slot = 0; slot < JC.TIER_SLOTS[ti][tier]; slot++) {
      const chunkSequence = Object.freeze(JET_SEQUENCES[tier][used[tier]++].split(' ').map((k) => KEY[k]));
      const id = `jet-${themeId}-${TIER_SLUG[tier]}-${String(slot + 1).padStart(2, '0')}`;
      out.push(Object.freeze({ v: GRAMMAR_VERSION, id, name: NAMES[themeId][nameAt++], themeId, tier, seed: hash32(JC.MASTER_SEED, out.length + 1), chunkSequence, source: 'catalog', vehicle: 'jet' }));
    }
  });
  memo = Object.freeze(out);
  return memo;
}
export function getJetRecipe(id) { return buildJetCatalog().find((r) => r.id === id); }
export function jetRecipesFor(themeId, tier) {
  return buildJetCatalog().filter((r) => r.themeId === themeId && (tier === undefined || tier === null || r.tier === tier));
}
