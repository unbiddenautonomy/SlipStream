// src/engine/obstacles.js — layer 2: obstacle planner, blocked intervals, fairness validator, and the race-time row
// helpers (plan 03 section 3.14).
//
// GENERATOR FILE, ported from the Stage 1 reference: same constants, same order of rng() calls, same arithmetic. The
// golden fixture checks the planner through obstacleHash. The laser sweep uses dsin so that the validator and the race
// agree with every other engine about where a laser is. prepRows, activeObstacles, nextRowAfter, rowAfter and
// standingIntervals are run-time helpers; they are not part of generation.
import { mulberry32, hash32, hashStep, uniform as U, clamp } from './prng.js';
import { CLEAR_AFTER } from './chunkLibrary.js';
import { dsin, TAU } from './dmath.js';

export const O = Object.freeze({
  STREAM: 0x4F425354,
  TOP_SPEED_REF: 100, REACTION_TIME: 1.35,       // min row spacing = 135 m
  CLEAR_AFTER: 130, CLEAR_BEFORE_START: 120,
  MIN_WIDTH: 18, MAX_K: 1 / 160, CREST_K: -0.0025, CREST_GUARD: 90, PAD_CLEAR: 40, TIE_EPS: 1e-6,   // TIE_EPS in metres
  TIER_SPACING: [460, 340, 260, 200], TIER_MAX_ROWS: [5, 9, 13, 18], JITTER: [0.85, 1.2], SNAP: 80,
  CORRIDOR: 0.38, VALIDATE_PHASES: 64,
  PYLON_WR: 0.14, BARRIER_SIDE_WR: 0.28, BARRIER_CENTRE_WR: 0.22,
  LASER_WR: 0.20, LASER_AMP: 0.38, LASER_FREQ: 0.35,
  CRUSHER_WR: 0.30, CRUSHER_DUTY: 0.45, CRUSHER_FREQ: 0.5,
  RING_WR: 0.60, RING_DUTY: 0.5, RING_FREQ: 0.4,
  GAUNTLET_ROWS: [75, 225, 375, 525],
  // pattern weights per tier, in this key order
  PATTERN_KEYS: ['P1', 'P2', 'P2b', 'B1', 'B1c', 'B2', 'L1', 'C1', 'C2', 'R1'],
  TIER_PATTERN_W: [
    [0.55, 0.15, 0, 0.30, 0, 0, 0, 0, 0, 0],
    [0.25, 0.20, 0.10, 0.20, 0.05, 0.10, 0.10, 0, 0, 0],
    [0, 0.15, 0.10, 0.10, 0, 0.20, 0.20, 0.15, 0, 0.10],
    [0, 0, 0.10, 0, 0, 0.20, 0.20, 0.10, 0.20, 0.20],
  ],
});
export const MIN_SPACING = O.TOP_SPEED_REF * O.REACTION_TIME;
/** Circuits of GRAMMAR_VERSION 2 have a corner every few hundred metres: rows go closer together, and keep away from turn-ins. */
export const O2 = Object.freeze({
  TIER_SPACING: [190, 165, 145, 137], TIER_MAX_ROWS: [10, 16, 21, 26],
  CLEAR_AFTER: 90,               // metres after a CLEAR_AFTER chunk (130 m in version 1)
  MAX_K: 1 / 130,                // a row may stand in a corner this wide
  TURN_K: 1 / 115, TURN_IN: 40, TURN_OUT: 20,   // metres kept free before and after anything tighter
  PAD_CLEAR: 15,                 // metres beside a pad (40 m in version 1)
  CROSSING: 60,                  // metres kept free on both sides of a point where the lap crosses itself, on both roads
});

/**
 * GRAMMAR_VERSION 3: what a row asks of a driver sets the metres before it. A single side blocked is dodged in 1.35 s; two
 * things to read at once (a turret beside the middle one, a crusher beside a turret) or a moving gap (laser, ring) take 2 s:
 * measured, drivers hit these 2 to 14 times in 100 at 1.35 s and about once or never at 2 s.
 */
export const O3 = Object.freeze({
  HARD_TIME: 2, HARD_PATTERNS: ['P2b', 'L1', 'C2', 'R1'],
  HARD_SNAP: 160, EASIER: { P2b: 'P2', L1: 'B2', C2: 'C1', R1: 'B2' },   // how far a hard row may move on; what stands there instead
  // metres from a side turret to the rail by tier, and from it to a turret beside it: room for a car (1.8 m) and a mistake, less
  // of it on the hardest tier. With the 2.2 to 2.9 m of the versions before, nine tries in ten at that gap were hits. On a narrow
  // road the share of its width, so that two side turrets always leave the corridor (O.CORRIDOR) between them
  RAIL_GAP: [4, 4, 4, 3.3], RAIL_SHARE: (1 - O.CORRIDOR - 2 * O.PYLON_WR) / 2,
});
/** Metres before a hard row, over metres before any other: the race's thinning scales both alike. */
const HARD_SCALE = O3.HARD_TIME / O.REACTION_TIME;
/** Is this row one that needs O3.HARD_TIME? Read from its obstacles, so that the validator and the race agree with the planner. */
export function isHardRow(defs) {
  return defs.some((d) => d.kind === 'laser_sweep' || d.kind === 'pulse_ring') || (defs.length === 2 && defs.some((d) => d.lane === 0) && defs.every((d) => d.kind !== 'barrier_low'));
}

const frac = (x) => x - Math.floor(x);

/**
 * Where the middle of an obstacle stands on a road of width W, metres from the centreline: its lane, or for a turret with
 * `fromRail` (version 3) the place counted from the rail on that side, `railGap` metres free before each: 1 the first turret,
 * 2 the one beside it; or for barricades and a crusher that reach to the middle turret (version 4) their own `centre`.
 */
export function obstacleX(def, W) {
  if (def.centre !== undefined) return def.centre * W;
  if (!def.fromRail) return def.lane * W / 3;
  const n = Math.abs(def.fromRail);
  return Math.sign(def.fromRail) * (W / 2 - n * Math.min(def.railGap, O3.RAIL_SHARE * W) - (n - 0.5) * def.widthRatio * W);
}

/**
 * Blocked lateral intervals of one obstacle at race time `time`, for a road of width W.
 * Writes [lo, hi] pairs (metres) into `out` and returns the number of intervals (0, 1 or 2).
 */
export function blockedIntervals(def, W, time, out) {
  const c = obstacleX(def, W), half = def.widthRatio * W / 2;
  switch (def.kind) {
    case 'pylon': case 'barrier_low': out[0] = c - half; out[1] = c + half; return 1;
    case 'laser_sweep': { const cc = c + O.LASER_AMP * W * dsin(TAU * (def.frequency * time + def.phaseOffset)); out[0] = cc - half; out[1] = cc + half; return 1; }
    case 'crusher': if (frac(def.frequency * time + def.phaseOffset) < O.CRUSHER_DUTY) { out[0] = c - half; out[1] = c + half; return 1; } return 0;
    case 'pulse_ring': {
      if (frac(def.frequency * time + def.phaseOffset) >= O.RING_DUTY) return 0;
      const gate = (1 - def.widthRatio) * W, lim = (W - gate) / 2, cg = clamp(c, -lim, lim);
      out[0] = -W / 2; out[1] = cg - gate / 2; out[2] = cg + gate / 2; out[3] = W / 2; return 2;
    }
    default: return 0;
  }
}

/** Largest free lateral interval (metres) of a row of obstacles at `time`. */
export function largestFreeInterval(defs, W, time) {
  const iv = []; const tmp = [0, 0, 0, 0];
  for (const d of defs) { const n = blockedIntervals(d, W, time, tmp); for (let k = 0; k < n; k++) iv.push([Math.max(-W / 2, tmp[2 * k]), Math.min(W / 2, tmp[2 * k + 1])]); }
  iv.sort((a, b) => a[0] - b[0]);
  let best = 0, cursor = -W / 2;
  for (const [lo, hi] of iv) { if (lo > cursor) best = Math.max(best, lo - cursor); cursor = Math.max(cursor, hi); }
  return Math.max(best, W / 2 - cursor);
}

const mk = (lane, kind, widthRatio, frequency, phaseOffset) => ({ id: 0, t: 0, lane, kind, phaseOffset, frequency, widthRatio });

/** Build the obstacle definitions of one row. Draw order: mirror/lane first, then one phase per dynamic obstacle. */
export function buildPattern(key, rng) {
  switch (key) {
    case 'P1': { const lane = Math.min(2, Math.floor(rng() * 3)) - 1; return [mk(lane, 'pylon', O.PYLON_WR, 0, 0)]; }
    case 'P2': return [mk(-1, 'pylon', O.PYLON_WR, 0, 0), mk(1, 'pylon', O.PYLON_WR, 0, 0)];
    case 'P2b': { const m = rng() < 0.5 ? -1 : 1; return [mk(m, 'pylon', O.PYLON_WR, 0, 0), mk(0, 'pylon', O.PYLON_WR, 0, 0)]; }
    case 'B1': { const m = rng() < 0.5 ? -1 : 1; return [mk(m, 'barrier_low', O.BARRIER_SIDE_WR, 0, 0)]; }
    case 'B1c': return [mk(0, 'barrier_low', O.BARRIER_CENTRE_WR, 0, 0)];
    case 'B2': { const m = rng() < 0.5 ? -1 : 1; return [mk(m, 'barrier_low', O.BARRIER_SIDE_WR, 0, 0), mk(-m, 'pylon', O.PYLON_WR, 0, 0)]; }
    case 'L1': return [mk(0, 'laser_sweep', O.LASER_WR, O.LASER_FREQ, rng())];
    case 'C1': { const m = rng() < 0.5 ? -1 : 1; return [mk(m, 'crusher', O.CRUSHER_WR, O.CRUSHER_FREQ, rng())]; }
    case 'C2': { const m = rng() < 0.5 ? -1 : 1; return [mk(m, 'crusher', O.CRUSHER_WR, O.CRUSHER_FREQ, rng()), mk(0, 'pylon', O.PYLON_WR, 0, 0)]; }
    case 'R1': { const lane = Math.min(2, Math.floor(rng() * 3)) - 1; return [mk(lane, 'pulse_ring', O.RING_WR, O.RING_FREQ, rng())]; }
    default: throw new Error('unknown pattern ' + key);
  }
}

/** Version 3: the turrets of a row stand RAIL_GAP from the rail, and from each other when two stand side by side. No rng() call. */
function setFromRail(defs, tier) {
  const side = defs.find((d) => d.kind === 'pylon' && d.lane !== 0);
  if (side) for (const d of defs) if (d.kind === 'pylon') { d.fromRail = d.lane || 2 * side.lane; d.railGap = O3.RAIL_GAP[tier]; }
  return defs;
}

/**
 * Version 4: barricades or a crusher beside the middle turret reach to it. Before, 2.6 to 3.7 m stayed between the two, which
 * looked like a way through and was none. Their outer edge and the free side of the road stay where they were. No rng() call.
 */
function closeSlot(defs) {
  const turret = defs.find((d) => d.kind === 'pylon' && d.lane === 0), wide = defs.find((d) => d.lane !== 0 && (d.kind === 'barrier_low' || d.kind === 'crusher'));
  if (turret && wide) {
    const inner = turret.widthRatio / 2, outer = 1 / 3 + wide.widthRatio / 2;
    wide.centre = wide.lane * (inner + outer) / 2; wide.widthRatio = outer - inner;
  }
  return defs;
}

/**
 * Clears the frames of the zone [sA, sB) in metres: i = max(0, floor((sA + TIE_EPS) / ds)), i + 1, ... while i < N and
 * i * ds < sB - TIE_EPS. Chunk ends and recharge-pad clear zones fall exactly on frame positions, so both tests carry a
 * tolerance: without it the last bit of L decides whether the boundary frame is cleared, and that bit differs between
 * JS engines. Exported for tests.
 */
export function markZone(clear, ds, sA, sB) {
  const N = clear.length;
  for (let i = Math.max(0, Math.floor((sA + O.TIE_EPS) / ds)); i < N && i * ds < sB - O.TIE_EPS; i++) clear[i] = 1;
}

const NO_DEFS = [];
/** Per-frame eligibility for general obstacle rows. */
export function eligibility(track) {
  const N = track.frames.length, L = track.length, ds = L / N;
  const ok = new Uint8Array(N);
  // clear zones: 130 m after the start line and after every CLEAR_AFTER chunk, 120 m before the start line
  const clear = new Uint8Array(N);
  // Zone [sA, sB) in metres. Chunk ends and recharge-pad clear zones fall exactly on frame positions, so both tests carry a
  // tolerance: without it the last bit of L decides whether the boundary frame is cleared, and that bit differs between JS engines.
  const mark = (sA, sB) => markZone(clear, ds, sA, sB);
  const v2 = track.grammarVersion >= 2, after = v2 ? O2.CLEAR_AFTER : O.CLEAR_AFTER, maxK = v2 ? O2.MAX_K : O.MAX_K, pad = v2 ? O2.PAD_CLEAR : O.PAD_CLEAR;
  mark(0, O.CLEAR_AFTER); mark(L - O.CLEAR_BEFORE_START, L);
  for (const c of track.chunks) if (!c.isReturn && CLEAR_AFTER.has(c.chunkId)) mark(c.tEnd * L, c.tEnd * L + after);
  if (v2) {
    for (const x of track.crossings) for (const t of [x.tA, x.tB]) mark(t * L - O2.CROSSING, t * L + O2.CROSSING);
    for (let i = 0; i < N; i++) if (Math.abs(track.frames[i].curveLat) > O2.TURN_K) mark(Math.max(0, i * ds - O2.TURN_IN), i * ds + O2.TURN_OUT);
  }
  for (const p of track.pads) mark(p.tStart * L - pad, p.tEnd * L + pad);
  // crest guard: a frame is unsafe for CREST_GUARD metres after any crest frame (and on it)
  const guardFrames = Math.ceil(O.CREST_GUARD / ds); let sinceCrest = 1e9;
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < N; i++) {
    const f = track.frames[i];
    sinceCrest = f.curveVert < O.CREST_K ? 0 : sinceCrest + 1;
    if (pass === 0) continue; // first pass only primes `sinceCrest` across the wrap
    const c = track.chunks[f.chunkIndex];
    ok[i] = (!c.hazardFree && c.chunkId !== 'gauntlet_weave' && f.profileType === 'open' && !f.isGap && f.hasRails
      && f.width >= O.MIN_WIDTH && Math.abs(f.curveLat) <= maxK && !clear[i] && sinceCrest > guardFrames
      && (!v2 || rowRule(track, i, NO_DEFS) === '')) ? 1 : 0;
  }
  return ok;
}

/**
 * How much closer than the standard the rows of a track stand: 1, or the player's own setting above it (roadOptions.js).
 * It shrinks the reaction time between two rows as well, or the circuits that are full already would not change.
 */
const crowd = (track) => (track.options && track.options.obstacles > 1 ? track.options.obstacles : 1);

/** Plans layer 2. Returns ObstacleDef[] sorted by t with ascending ids. Deterministic in (recipe.seed, geometry). */
export function planObstacles(track) {
  const N = track.frames.length, L = track.length, ds = L / N, tier = track.recipe.tier, v2 = track.grammarVersion >= 2, v3 = track.grammarVersion >= 3, closed = track.grammarVersion >= 4 ? closeSlot : (defs) => defs, density = crowd(track), floor = MIN_SPACING / density, spacing = (v2 ? O2 : O).TIER_SPACING[tier] / density;
  const rng = mulberry32(hash32(track.recipe.seed, O.STREAM));
  const ok = eligibility(track);
  const rows = []; // { i, defs, authored }
  const cyc = (a, b) => { const d = Math.abs(a - b) % L; return Math.min(d, L - d); };
  const farFromRows = (s) => rows.every((r) => cyc(r.i * ds, s) >= floor);
  // 1. authored gauntlet rows: barrier on one side + centre pylon, alternating sides => a forced weave
  for (const c of track.chunks) if (c.chunkId === 'gauntlet_weave' && !c.isReturn) {
    const m0 = rng() < 0.5 ? -1 : 1;
    O.GAUNTLET_ROWS.forEach((off, k) => {
      const i = Math.round((c.tStart * L + off) / ds) % N; const side = k % 2 === 0 ? m0 : -m0;
      rows.push({ i, authored: true, defs: closed([mk(side, 'barrier_low', O.BARRIER_SIDE_WR, 0, 0), mk(0, 'pylon', O.PYLON_WR, 0, 0)]) });
    });
  }
  // 2. general rows
  const general = [];
  let s = O.CLEAR_AFTER + U(rng, 0, spacing);
  while (s < L - O.CLEAR_BEFORE_START) {
    const place = (from, reach) => { for (let i = Math.ceil(from / ds); i < N && i * ds - from <= reach; i++) if (ok[i] && farFromRows(i * ds) && general.every((r) => cyc(r.i * ds, i * ds) >= floor)) return i; return -1; };
    let found = place(s, O.SNAP);
    if (found < 0) { s += O.SNAP; continue; }
    let w = O.TIER_PATTERN_W[tier], tot = 0;
    // gates passed by timing do not race on a bank (rowRule): on one, a row takes another pattern
    if (v2 && Math.abs(track.frames[found].binormal.y) > TIMED_BANK_SIN) w = w.map((x, k) => (TIMED_PATTERNS.includes(O.PATTERN_KEYS[k]) ? 0 : x));
    for (const x of w) tot += x;
    let x = rng() * tot, pi = w.length - 1; for (let k = 0; k < w.length; k++) { x -= w[k]; if (x <= 0) { pi = k; break; } }
    if (v3 && O3.HARD_PATTERNS.includes(O.PATTERN_KEYS[pi])) {
      // a hard row moves on until it has its 2 s; where the road has no such place soon, an easier row stands here
      const free = floor * HARD_SCALE, timed = TIMED_PATTERNS.includes(O.PATTERN_KEYS[pi]); let i = found;
      const fits = (j) => rows.concat(general).every((r) => ((j - r.i + N) % N) * ds >= free) && !(timed && Math.abs(track.frames[j].binormal.y) > TIMED_BANK_SIN);
      while (i >= 0 && !fits(i)) i = (i + 1) * ds - s <= O3.HARD_SNAP ? place((i + 1) * ds, O3.HARD_SNAP) : -1;
      if (i >= 0) found = i; else pi = O.PATTERN_KEYS.indexOf(O3.EASIER[O.PATTERN_KEYS[pi]]);
    }
    const defs = buildPattern(O.PATTERN_KEYS[pi], rng);
    general.push({ i: found, authored: false, defs: closed(v3 ? setFromRail(defs, tier) : defs) });
    s = found * ds + spacing * U(rng, O.JITTER[0], O.JITTER[1]);
  }
  // 3. cap general rows by even thinning
  const max = Math.round((v2 ? O2 : O).TIER_MAX_ROWS[tier] * density);
  const kept = general.length <= max ? general : Array.from({ length: max }, (_, k) => general[Math.floor(k * general.length / max)]);
  rows.push(...kept);
  rows.sort((a, b) => a.i - b.i);
  const defs = [];
  for (const r of rows) { r.defs.sort((a, b) => a.lane - b.lane); for (const d of r.defs) { d.t = r.i / N; d.id = defs.length; defs.push(d); } }
  return defs;
}

/** Metres a row needs behind the row before it, in a race whose spacing floor is `floor`. */
export function rowGap(track, defs, floor) { return track.grammarVersion >= 3 && isHardRow(defs) ? floor * HARD_SCALE : floor; }

/** Fairness validator. Returns violations as strings; empty = fair. */
export function validateFairness(track) {
  const N = track.frames.length, L = track.length, ds = L / N; const v = [];
  const rows = new Map();
  for (const d of track.obstacles) { const i = Math.round(d.t * N); if (!rows.has(i)) rows.set(i, []); rows.get(i).push(d); }
  const idx = [...rows.keys()].sort((a, b) => a - b);
  // V1 reaction spacing (cyclic)
  for (let k = 0; k < idx.length; k++) {
    const a = idx[k], b = idx[(k + 1) % idx.length]; if (idx.length < 2) break;
    const gap = ((b - a + N) % N) * ds;
    if (gap < rowGap(track, rows.get(b), MIN_SPACING / crowd(track)) - 1e-6) v.push(`V1 spacing ${gap.toFixed(1)} m between rows at frames ${a} and ${b}`);
  }
  const ok = eligibility(track);
  for (const i of idx) {
    const f = track.frames[i], defs = rows.get(i), c = track.chunks[f.chunkIndex];
    // V2 free corridor at every sampled instant of the slowest cycle in the row
    let fmin = Infinity; for (const d of defs) if (d.frequency > 0) fmin = Math.min(fmin, d.frequency);
    const period = Number.isFinite(fmin) ? 1 / fmin : 1; const samples = Number.isFinite(fmin) ? O.VALIDATE_PHASES * defs.length : 1;
    for (let k = 0; k < samples; k++) {
      const free = largestFreeInterval(defs, f.width, period * defs.length * k / samples);
      if (free < O.CORRIDOR * f.width - 1e-6) { v.push(`V2 corridor ${(free / f.width).toFixed(3)} at frame ${i}`); break; }
    }
    // V3/V4 placement rules (gauntlet rows are authored inside their own chunk)
    if (c.chunkId === 'gauntlet_weave') { if (f.isGap || f.profileType !== 'open' || !f.hasRails) v.push(`V4 gauntlet row on bad frame ${i}`); }
    else if (!ok[i]) v.push(`V3 row on ineligible frame ${i} (${c.chunkId})`);
    for (const d of defs) if (!(d.widthRatio > 0 && d.widthRatio < 1)) v.push(`V5 widthRatio at frame ${i}`);
  }
  return v;
}

/**
 * Obstacle rows of a race, grouped by frame: [{ i, s, W, defs }] in frame order (i frame index, s arc position, W road width there).
 * `minSpacing` is REACTION_TIME x the design speed of the race. At or below the canonical floor (135 m) every planned row is returned.
 * Above it rows are thinned: rows are only ever dropped, never moved, added or changed, so the result is a subset of track.obstacles.
 *   1. Each gauntlet_weave chunk keeps all its rows when they are still far enough apart, else its first and last row
 *      (which block opposite sides, so the weave survives), else its first row.
 *   2. General rows closer than the scaled crest guard behind a crest frame are dropped.
 *   3. One pass in frame order (gauntlet rows first, then general rows) keeps a row only when it is at least minSpacing from every kept row
 *      (version 3: and a hard row 2 s behind the one before it, rowGap).
 */
/**
 * The race rules a planned row must also pass (hardening pass). Like the spacing floor they only ever drop rows.
 *   CLEAR_BEFORE  metres a row keeps clear ahead of the first frame of a chunk that asks for a line, a speed or a
 *                 lane: a dodge must be over before the entry. Scaled with the spacing floor, like the crest guard.
 *   TIMED_KINDS   the gates a driver passes by timing (they close the corridor part of the time): not on a bank
 *                 steeper than 15 degrees (TIMED_BANK_SIN), where the line is already set by the turn.
 */
export const CLEAR_BEFORE = Object.freeze({
  narrow_abyss_bridge: 110, zero_g_launch_ramp: 90, split_fork_lateral: 80, split_fork_vertical: 80,
  corkscrew_360_cw: 70, corkscrew_360_ccw: 70, mobius_half_flip: 70, hairpin_banked: 70,
  s_chicane: 60, vertical_dive_drop: 60, upward_spire_climb: 60, halfpipe_canyon: 50,
  vertical_loop: 60, spiral_ramp: 60,
});
const CLEAR_MAX = 110;                      // the longest entry of CLEAR_BEFORE: how far ahead the rule looks
export const TIMED_KINDS = Object.freeze(['crusher', 'pulse_ring']);
const TIMED_PATTERNS = ['C1', 'C2', 'R1'];
export const TIMED_BANK_SIN = 0.2588;      // sin 15 degrees, against |binormal.y| (a literal: generator files use exact arithmetic only)
/** Why a planned row does not race, or '' when it does: 'entry' (CLEAR_BEFORE) or 'bank' (TIMED_BANK_SIN). */
export function rowRule(track, i, defs, scale = 1) {
  const f = track.frames, N = f.length, ds = track.length / N, ci = f[i].chunkIndex;
  if (track.chunks[ci].chunkId !== 'gauntlet_weave') {
    // every joint ahead inside the longest clear distance counts, so a short chunk in between hides nothing
    let last = ci;
    for (let j = i + 1; j < i + N && (j - i) * ds < CLEAR_MAX * scale; j++) {
      const c = f[j % N].chunkIndex; if (c === last) continue;
      last = c;
      if ((j - i) * ds < (CLEAR_BEFORE[f[j % N].chunkId] || 0) * scale) return 'entry';
    }
  }
  if (Math.abs(f[i].binormal.y) > TIMED_BANK_SIN && defs.some((d) => TIMED_KINDS.includes(d.kind))) return 'bank';
  return '';
}

export function prepRows(track, minSpacing = MIN_SPACING) {
  const N = track.frames.length, L = track.length, ds = L / N, F = minSpacing / crowd(track);
  const byFrame = new Map();
  for (const d of track.obstacles) { const i = Math.round(d.t * N) % N; if (!byFrame.has(i)) byFrame.set(i, []); byFrame.get(i).push(d); }
  const scale = Math.max(1, minSpacing / MIN_SPACING);
  const all = [...byFrame.entries()].sort((a, b) => a[0] - b[0]).filter(([i, defs]) => rowRule(track, i, defs, scale) === '').map(([i, defs]) => ({ i, s: i * ds, W: track.frames[i].width, defs }));
  if (minSpacing <= MIN_SPACING + O.TIE_EPS) return all;
  const cyc = (a, b) => { const d = Math.abs(a - b) % L; return Math.min(d, L - d); };
  const isG = (r) => { const c = track.chunks[track.frames[r.i].chunkIndex]; return c.chunkId === 'gauntlet_weave' && !c.isReturn; };
  // 1. gauntlet candidates, chunk by chunk
  const cand = [];
  const groups = new Map();
  for (const r of all) if (isG(r)) { const ci = track.frames[r.i].chunkIndex; if (!groups.has(ci)) groups.set(ci, []); groups.get(ci).push(r); }
  for (const ci of [...groups.keys()].sort((a, b) => a - b)) {
    const g = groups.get(ci); let minGap = Infinity; for (let k = 1; k < g.length; k++) minGap = Math.min(minGap, g[k].s - g[k - 1].s);
    if (minGap >= F - O.TIE_EPS) cand.push(...g);
    else if (g.length >= 2 && g[g.length - 1].s - g[0].s >= F - O.TIE_EPS) cand.push(g[0], g[g.length - 1]);
    else cand.push(g[0]);
  }
  // 2. general candidates, with the crest guard scaled by the same factor as the spacing floor
  const guardFrames = Math.ceil(O.CREST_GUARD * (minSpacing / MIN_SPACING) / ds); const since = new Int32Array(N); let sc = 1e9;
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < N; i++) { sc = track.frames[i].curveVert < O.CREST_K ? 0 : sc + 1; since[i] = sc; }
  for (const r of all) if (!isG(r) && since[r.i] > guardFrames) cand.push(r);
  // 3. keep what is far enough from everything already kept
  const kept = [];
  const behind = (a, b) => (a.s - b.s + L) % L, near = (a, b) => behind(a, b) < rowGap(track, a.defs, F) - O.TIE_EPS;    // is a too close behind b?
  for (const r of cand) if (kept.every((k) => cyc(k.s, r.s) >= F - O.TIE_EPS && !near(r, k) && !near(k, r))) kept.push(r);
  return kept.sort((a, b) => a.i - b.i);
}
/** The obstacle definitions of the rows returned by prepRows, in id order: what a race shows and tests against. */
export function activeObstacles(track, minSpacing = MIN_SPACING) { return prepRows(track, minSpacing).flatMap((r) => r.defs).sort((a, b) => a.id - b.id); }
/**
 * The first row strictly ahead of the unwrapped arc position `s`: { k, s } with k the index into tk.rows and s the row's
 * unwrapped position; { k: -1, s: Infinity } when there are no rows. `tk` is anything with { rows, L }: rows from prepRows
 * (sorted by s) and the lap length. Use it once, to start tracking (race start, respawn, a shot being fired).
 */
export function nextRowAfter(tk, s) {
  const { rows, L } = tk; if (!rows.length) return { k: -1, s: Infinity };
  const lapBase = Math.floor(s / L) * L, sl = s - lapBase;
  for (let k = 0; k < rows.length; k++) if (rows[k].s > sl) return { k, s: lapBase + rows[k].s };
  return { k: 0, s: lapBase + L + rows[0].s };
}
/**
 * The row that follows row `k` whose unwrapped position is `sRow`: { k, s }. Tracking advances with this, by index, and never
 * by calling nextRowAfter again: recomputing from a position can return the row just passed when s - lapBase rounds below it.
 */
export function rowAfter(tk, k, sRow) {
  const { rows, L } = tk, k2 = (k + 1) % rows.length;
  let gap = rows[k2].s - rows[k].s; if (gap <= 0) gap += L;
  return { k: k2, s: sRow + gap };
}

/** How many barricades stand side by side in a low barrier `width` metres wide (each up to PANEL_WIDTH: the model's). */
export const PANEL_WIDTH = 3.6;
export const panelCount = (width) => Math.max(1, Math.min(4, Math.round(width / PANEL_WIDTH)));
/**
 * What of an obstacle stands at race time `time`: blockedIntervals without the barricades that are down. `brokenUntil`
 * (race.brokenUntil, by obstacle id: the time it is whole again) and `panelsDown` (race.panelsDown: a bit per barricade, from
 * the left) may be null. Neighbours that still stand are one interval.
 */
export function standingIntervals(def, W, time, brokenUntil, panelsDown, out) {
  const n = blockedIntervals(def, W, time, out);
  if (n !== 1 || !brokenUntil || !(brokenUntil[def.id] > time)) return n;
  const mask = panelsDown ? panelsDown[def.id] : ~0, lo = out[0], count = panelCount(out[1] - lo), w = (out[1] - lo) / count;
  let m = 0, open = false;
  for (let k = 0; k < count; k++) {
    if (mask & (1 << k)) { open = false; continue; }
    if (!open) { out[2 * m] = lo + k * w; m++; open = true; }
    out[2 * m - 1] = lo + (k + 1) * w;
  }
  return m;
}

export function obstacleHash(defs) {
  let h = 0x811c9dc5; const KINDS = ['pylon', 'barrier_low', 'laser_sweep', 'crusher', 'pulse_ring'];
  for (const d of defs) { h = hashStep(h, Math.round(d.t * 800)); h = hashStep(h, d.lane + 1); h = hashStep(h, KINDS.indexOf(d.kind)); h = hashStep(h, Math.round(d.phaseOffset * 1e6)); h = hashStep(h, Math.round(d.widthRatio * 1000)); if (d.fromRail) h = hashStep(hashStep(h, d.fromRail + 8), Math.round(d.railGap * 100)); if (d.centre !== undefined) h = hashStep(h, Math.round(d.centre * 1000)); }
  return h >>> 0;
}
export function padHash(pads) {
  let h = 0x811c9dc5; const T = ['none', 'boost', 'weapon', 'recharge'];
  for (const p of pads) { h = hashStep(h, T.indexOf(p.type)); h = hashStep(h, Math.round(p.tStart * 1e6)); h = hashStep(h, Math.round(p.tEnd * 1e6)); h = hashStep(h, Math.round(p.x * 100)); h = hashStep(h, Math.round(p.halfWidth * 100)); }
  return h >>> 0;
}

