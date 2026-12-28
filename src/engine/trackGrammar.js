// src/engine/trackGrammar.js — the track generator: turtle, sequence rules, outbound chain, closure score, return spine,
// assembly, gates, finalize (chunk instances, profile blend, gaps, pads, grid, anchors, hashes) and buildTrack
// (plan 03 sections 3.0 to 3.11 and 3.15).
//
// GENERATOR FILE, a port of the Stage 1 reference: same constants, same order of rng() calls, same order of
// floating-point operations. The golden fixture checks it bit for bit through exactHash. It uses only + - * /,
// Math.sqrt and the exact Math helpers; every transcendental function comes from dmath.js, squares are written x * x,
// and Vector3 is used only through methods that are exact arithmetic.
import { Vector3 } from 'three';
import { FRAME_COUNT, LAYOUT_CHUNK_IDS, layoutVersion, createTrackFrame } from '../contracts.js';
import { mulberry32, hash32, hashStep, uniform as U, clamp, smoothstep as smooth } from './prng.js';
import { dsin, dcos, datan, datan2, dasin, dexp, dlog, dhypot, dwrapPi, PI, TAU } from './dmath.js';
import {
  DEG, CHUNK_IDS, SOCK, adjacency, TIER_W, THEME_MUL, CAPS, SIGNATURE, sigFamily, TIER_SIG_MIN, TIER_LEN, TIER_WIDTH, TIER_TIGHT,
  BUILD, NOMINAL_LEN, HAZARD_FREE, ANCHOR_KIND,
} from './chunkLibrary.js';
import { TURTLE, dirOf, newState, cloneState, runPrimitive } from './turtle.js';
import { buildFrames, attachQueries, SPLINE } from './spline.js';
import { planLayout, runPlan, TL, TL3 } from './trackLayout.js';
import { planObstacles, validateFairness } from './obstacles.js';

const V3 = Vector3;
const CUSTOM_TAIL = new Set(['sweeping_bank_left', 'sweeping_bank_right', 'straight_sprint']);
export const N_FRAMES = FRAME_COUNT;

// ------------------------------------------------------------------ constants (GRAMMAR_VERSION 1)
export const G = Object.freeze({
  CP_SPACING: TURTLE.CP_SPACING, INT_DS: TURTLE.INT_DS,   // home: turtle.js
  START_STRAIGHT: 220,     // metres of start straight after the line
  OUT_FRACTION: 0.65,      // outbound share of the lap
  TOTAL_OUT: 225 * DEG,    // heading the outbound chain should have wound by its end
  BAND: 120 * DEG,         // tolerated deviation from the winding schedule
  PROBE_BEFORE: 700,       // start trying to close this many metres before the outbound target
  PROBE_AFTER: 700,        // give up this many metres after it
  MAX_STEPS: 60,
  HOME_FROM: 0.3, HOME_BASE: 0.02, HOME_GAIN: 16,
  EXIT_LENS: [120, 200, 280, 360],
  LEAD_INS: [110, 190, 270],
  RET_MULS: [0.6, 0.9, 1.2, 1.5, 1.8, 2.2, 2.6],
  RET_RMIN: 150, RET_PITCH_MAX: 12 * DEG, RET_FRAC: [0.28, 0.42], RET_SAMPLES: 128, RET_DENSE: 512,
  RET_LEN_TOL: [0.85, 1.12],
  RET_CLEAR_XZ: 70, RET_CLEAR_Y: 26,
  CUSTOM_FRAC: [0.15, 0.70], CUSTOM_LEN: [1400, 8000], CUSTOM_MAX_CHUNKS: 24, CUSTOM_TAIL_MAX: 6, CUSTOM_MAX_OUT: 5000,
  LEAD_CP_SPACING: 22,
  V_BANK: 70, G_BANK: 60, BANK_MAX: 30 * DEG,
  SUB: SPLINE.SUB,         // arc-table samples per control-point span (home: spline.js)
  PITCH_LOCK: SPLINE.PITCH_LOCK, // level lock is measured only where |pitch| <= this (home: spline.js)
  MAX_CURVATURE: 1 / 40, MAX_PITCH: 66 * DEG, MAX_LENGTH: 8000,
  SELF_SKIP: 34, SELF_MARGIN: 16, SELF_DY: 24,
  MAX_ATTEMPTS: 24,
  STREAM_CHAIN: 0x51ED5EED,
  RETURN_LABEL_K: 1 / 1200, RETURN_MIN_RUN: 80,
  PROFILE_RAMP: SPLINE.PROFILE_RAMP, // metres (home: trackProfile.js)
  SPEED_CLASS_K: [0.0032, 0.0053, 0.0095],
  ANCHOR_DISTS: [45, 70, 100], ANCHOR_RISE: 10, ANCHOR_RADIUS: 30, ANCHOR_RADIUS_TIGHT: 12,
  GRID_FIRST: 14, GRID_ROW: 9, GRID_X: 3.2,
  STREAM_PADS: 0x50414453,
  PAD: { BOOST_LEN: 24, BOOST_HALF: 2.6, WEAPON_LEN: 18, WEAPON_HALF_RATIO: 0.36, RECHARGE_MARGIN: 40, RECHARGE_HALF_RATIO: 0.16, RAMP_AT: 20, SPIRE_AT: 6, LOOP_AT: 6, STRAIGHT_BOOST_AT: 0.30, STRAIGHT_WEAPON_AT: 0.70, RETURN_FIRST: 130, RETURN_SPACING: 380, RETURN_END_MARGIN: 40, RETURN_MAX_K: 1 / 250, LEADIN_START: 10, LEADIN_END_CLEAR: 60, LEADIN_MIN_LEN: 20, START_WEAPON_AT: 170, SHORT: 230 },
});

// The turtle (dirOf, runPrimitive, states) lives in turtle.js.
export { runPrimitive };

// ------------------------------------------------------------------ custom sequence validation
/**
 * Checks a custom chunk sequence. `errors` can only be cured by removing or replacing chunks. `pending` lists what is still
 * missing at the end (an empty sequence, an open inversion, an open jump): appending chunks cures it.
 */
export function sequenceIssues(seq) {
  const errors = [], pending = [];
  if (!Array.isArray(seq) || seq.length === 0) return { errors, pending: ['sequence is empty'] };
  if (seq.length > G.CUSTOM_MAX_CHUNKS) errors.push(`at most ${G.CUSTOM_MAX_CHUNKS} chunks`);
  let prev = 'straight_sprint', inverted = false, tunnels = 0;
  seq.forEach((id, i) => {
    if (!CHUNK_IDS.includes(id)) { errors.push(`#${i + 1}: unknown chunk "${id}"`); return; }
    if (!adjacency(prev, id)) errors.push(`#${i + 1}: ${id} cannot follow ${prev}`);
    if (id === 'inverted_ceiling_tunnel') { if (!inverted) errors.push(`#${i + 1}: tunnel needs a mobius_half_flip before it`); else tunnels++; }
    else if (id === 'mobius_half_flip') { if (inverted && tunnels === 0) errors.push(`#${i + 1}: put an inverted_ceiling_tunnel between two flips`); inverted = !inverted; if (inverted) tunnels = 0; }
    else if (inverted) errors.push(`#${i + 1}: ${id} cannot be driven inverted`);
    prev = id;
  });
  let est = G.START_STRAIGHT; for (const id of seq) est += NOMINAL_LEN[id] || 0;
  if (est > G.CUSTOM_MAX_OUT) errors.push(`sequence is too long: about ${Math.round(est)} m of ${G.CUSTOM_MAX_OUT} m`);
  if (inverted) pending.push('sequence ends inverted: add a second mobius_half_flip');
  if (SOCK[prev] && SOCK[prev][1] !== 'flat') pending.push('sequence ends in the air: add wide_landing_deck');
  return { errors, pending };
}
/** Returns a list of human-readable problems; empty when the sequence can be attempted. */
export function validateSequence(seq) { const q = sequenceIssues(seq); return q.errors.concat(q.pending); }
/** The chunks that may be appended to `seq` without creating an error, in CHUNK_IDS order. `seq` may be empty. */
export function allowedNext(seq) { return CHUNK_IDS.filter((id) => sequenceIssues([...seq, id]).errors.length === 0); }

// ------------------------------------------------------------------ outbound chain
export function buildChain(recipe, attempt, tryClose) {
  const tier = recipe.tier, theme = recipe.themeId;
  const custom = recipe.chunkSequence || null;
  const rng = mulberry32(hash32(recipe.seed, attempt, G.STREAM_CHAIN));
  let Ltot = U(rng, TIER_LEN[tier][0], TIER_LEN[tier][1]);
  if (custom) { let l = G.START_STRAIGHT; for (const id of custom) l += NOMINAL_LEN[id]; Ltot = l / G.OUT_FRACTION; }
  const LoutTarget = G.OUT_FRACTION * Ltot;
  const wind = rng() < 0.5 ? 1 : -1;
  const st = newState();
  const cps = [{ pos: st.p.clone(), roll: 0, width: 1, profile: 'open', gap: false, rails: true, split: 0, lift: 0, psi: 0, phi: 0, chunk: 0 }];
  const inst = [];
  const counts = {};
  const sig = new Set();
  let inverted = false, prev = null, tunnels = 0;
  const add = (id, prims, meta = {}) => {
    const idx = inst.length; const s0 = st.s;
    for (const pr of prims) runPrimitive(st, pr, (cp) => { cp.chunk = idx; cps.push(cp); });
    inst.push({ id, s0, s1: st.s, ...meta }); counts[id] = (counts[id] || 0) + 1; prev = id;
    if (SIGNATURE.has(id)) sig.add(sigFamily(id));
  };
  add('straight_sprint', [{ len: G.START_STRAIGHT }], { start: true });
  let step = 0;
  while (true) {
    const neutral = !inverted && SOCK[prev][1] === 'flat';
    if (custom) {
      if (step >= custom.length) { // sequence consumed: try to close, otherwise extend with a generated tail of sweepers and straights
        const res = neutral ? tryClose({ cps, inst, st, Ltot, wind, custom: true }) : null;
        if (res) return { cps, inst, st, Ltot, wind, retn: res };
        if (step >= custom.length + G.CUSTOM_TAIL_MAX) return { fail: 'no_closure' };
      }
    } else {
      if (neutral && st.s >= LoutTarget - G.PROBE_BEFORE && sig.size >= TIER_SIG_MIN[tier] && inst.length >= 5) {
        const res = tryClose({ cps, inst, st, Ltot, wind, custom: false });
        if (res) return { cps, inst, st, Ltot, wind, retn: res };
      }
      if (st.s > LoutTarget + G.PROBE_AFTER) return { fail: sig.size < TIER_SIG_MIN[tier] ? 'low_signature' : 'no_closure' };
      if (step > G.MAX_STEPS) return { fail: 'chain_overrun' };
    }
    step++;
    const f = Math.min(1, st.s / LoutTarget);
    const psiAcc = wind * st.psi;
    const deficit = TIER_SIG_MIN[tier] - sig.size;
    const cands = [];
    for (let i = 0; i < CHUNK_IDS.length; i++) {
      const id = CHUNK_IDS[i];
      let base = 1;
      if (custom) {
        if (step - 1 < custom.length) { if (id !== custom[step - 1]) continue; }
        else { if (!CUSTOM_TAIL.has(id) || !adjacency(prev, id)) continue; base = id === 'straight_sprint' ? 0.5 : 1; }
      }
      else {
        if (!adjacency(prev, id)) continue;
        if (inst.length === 1 && id === 'overdrive_recharge_strip') continue;
        if ((counts[id] || 0) >= CAPS[id]) continue;
        base = TIER_W[id][tier] * ((THEME_MUL[theme] || {})[id] || 1);
        if (id === 'inverted_ceiling_tunnel') { if (!inverted || tunnels >= 2) continue; base = tunnels === 0 ? 1e6 : 0.6; }
        else if (id === 'mobius_half_flip') { if (inverted) base = tunnels === 0 ? 0 : 1; else if (st.s > LoutTarget - 700) continue; }
        else if (inverted) continue;
        if (id === 'wide_landing_deck') base = 1e6;
        if (base <= 0) continue;
        if (deficit > 0 && base < 1e5) {
          const isNewSig = SIGNATURE.has(id) && !sig.has(sigFamily(id));
          if (isNewSig) base *= 1 + 5 * f * deficit; else if (f > 0.5) base *= 0.08;
        }
      }
      const cr = mulberry32(hash32(recipe.seed, attempt, step, i + 1));
      const dir = (psiAcc < G.TOTAL_OUT * f ? 1 : -1) * wind * (cr() < 0.8 ? 1 : -1);
      const prims = BUILD[id](cr, { dir, tier, tight: TIER_TIGHT[tier] });
      let turn = 0, dy = 0, len = 0, phi = st.phi;
      for (const pr of prims) { turn += pr.turn || 0; len += pr.len; const dp = pr.dPitch || 0; dy += pr.len * dsin(phi + dp / 2); phi += dp; }
      const f2 = Math.min(1, (st.s + len) / LoutTarget);
      const psi2 = wind * (st.psi + turn);
      const lo = Math.max(-90 * DEG, G.TOTAL_OUT * f2 - G.BAND), hi = Math.min(300 * DEG, G.TOTAL_OUT * f2 + G.BAND);
      let g = 1;
      if (Math.abs(turn) > 1e-6) {
        g *= (psi2 < lo || psi2 > hi) ? 0.04 : 1;
        const e0 = psiAcc - G.TOTAL_OUT * f, e1 = psi2 - G.TOTAL_OUT * f2;
        const q0 = e0 / (90 * DEG), q1 = e1 / (90 * DEG);
        g *= clamp(dexp(-(q1 * q1)) / Math.max(1e-3, dexp(-(q0 * q0))), 0.25, 3);
      }
      if (f2 >= G.HOME_FROM) {
        const sim = cloneState(st);
        for (const pr of prims) runPrimitive(sim, pr, () => {});
        g *= G.HOME_BASE + G.HOME_GAIN * closureScore(sim, wind);
      }
      const y2 = st.p.y + dy;
      if (Math.abs(y2) > 230) g *= 0.02;
      else if (Math.abs(dy) > 20) { const h2 = y2 / 170, h0 = st.p.y / 170; g *= clamp(dexp(-(h2 * h2)) / dexp(-(h0 * h0)), 0.2, 3); }
      cands.push({ id, prims, wgt: base * g });
    }
    if (!cands.length) return { fail: 'no_candidates' };
    let tot = 0; for (const c of cands) tot += c.wgt;
    let x = rng() * tot, pickC = cands[cands.length - 1];
    for (const c of cands) { x -= c.wgt; if (x <= 0) { pickC = c; break; } }
    add(pickC.id, pickC.prims);
    if (pickC.id === 'mobius_half_flip') { inverted = !inverted; if (inverted) tunnels = 0; }
    if (pickC.id === 'inverted_ceiling_tunnel') tunnels++;
  }
}

// Single-arc closure heuristic in [0, 1]: how well can this pose be closed back to the start by one constant-radius arc?
export function closureScore(sim, wind) {
  const exit = 200, lead = 150;
  const px = sim.p.x + dsin(sim.psi) * exit, pz = sim.p.z - dcos(sim.psi) * exit;
  const bx = 0 - px, bz = lead - pz;
  const D = dhypot(bx, bz);
  const a = ((wind * sim.psi) % TAU + TAU) % TAU;
  const chi = ((wind * datan2(bx, -bz)) % TAU + TAU) % TAU;
  const thetaRem = TAU - a;
  const e = dwrapPi(chi - a - thetaRem / 2);
  const R = D / Math.max(1e-3, 2 * dsin(thetaRem / 2));
  const Larc = R * thetaRem;
  const Ldes = (0.35 / 0.65) * (sim.s + exit) - lead;
  const lr = dlog(Math.max(1e-3, Larc / Math.max(1, Ldes)));
  const rr = Math.max(0, R / 220), rOk = R >= 220 ? 1 : rr * rr;
  const qe = e / (45 * DEG), ql = lr / 0.5;
  return dexp(-(qe * qe)) * dexp(-(ql * ql)) * rOk;
}

// ------------------------------------------------------------------ return spine: quintic Hermite, zero end acceleration
function quinticPoint(pA, vA, pB, vB, u, out) {
  const u2 = u * u, u3 = u2 * u, u4 = u3 * u, u5 = u4 * u;
  const h0 = 1 - 10 * u3 + 15 * u4 - 6 * u5, h1 = u - 6 * u3 + 8 * u4 - 3 * u5, h3 = 10 * u3 - 15 * u4 + 6 * u5, h4 = -4 * u3 + 7 * u4 - 3 * u5;
  return out.set(0, 0, 0).addScaledVector(pA, h0).addScaledVector(vA, h1).addScaledVector(pB, h3).addScaledVector(vB, h4);
}

export function solveReturn(chain) {
  const { cps, st } = chain;
  const fracLim = chain.custom ? G.CUSTOM_FRAC : G.RET_FRAC;
  const dA = dirOf(st.psi, st.phi), d0 = new V3(0, 0, -1);
  let best = null; const pts = []; for (let i = 0; i <= G.RET_SAMPLES; i++) pts.push(new V3());
  const e1 = new V3(), e2 = new V3();
  for (const exitLen of G.EXIT_LENS) for (const leadIn of G.LEAD_INS) {
    const pA = st.p.clone().addScaledVector(dA, exitLen), pB = new V3(0, 0, leadIn);
    const D = pA.distanceTo(pB);
    for (const ma of G.RET_MULS) for (const mb of G.RET_MULS) {
      const vA = dA.clone().multiplyScalar(ma * D), vB = d0.clone().multiplyScalar(mb * D);
      for (let i = 0; i <= G.RET_SAMPLES; i++) quinticPoint(pA, vA, pB, vB, i / G.RET_SAMPLES, pts[i]);
      let L = 0, kMax = 0, qMax = 0;   // qMax: steepest |sin(pitch)| over the samples
      for (let i = 1; i <= G.RET_SAMPLES; i++) {
        const seg = pts[i].distanceTo(pts[i - 1]); L += seg;
        qMax = Math.max(qMax, Math.abs(clamp((pts[i].y - pts[i - 1].y) / Math.max(seg, 1e-6), -1, 1)));
        if (i >= 2) {
          const a = pts[i - 2], b = pts[i - 1], c = pts[i];
          const ab = b.distanceTo(a), bc = c.distanceTo(b), ac = c.distanceTo(a);
          const area2 = e1.subVectors(b, a).cross(e2.subVectors(c, a)).length();
          kMax = Math.max(kMax, (2 * area2) / Math.max(1e-9, ab * bc * ac));
        }
      }
      const total = st.s + exitLen + L + leadIn, frac = (L + leadIn) / total;
      const pMax = dasin(qMax);        // one asin per candidate: asin is monotonic, so this is the steepest pitch
      if (kMax > 1 / G.RET_RMIN) continue;
      if (pMax > G.RET_PITCH_MAX) continue;
      if (frac < fracLim[0] || frac > fracLim[1]) continue;
      if (chain.custom) { if (total < G.CUSTOM_LEN[0] || total > G.CUSTOM_LEN[1]) continue; }
      else if (total < chain.Ltot * G.RET_LEN_TOL[0] || total > chain.Ltot * G.RET_LEN_TOL[1]) continue;
      let ok = true;
      for (let i = Math.round(G.RET_SAMPLES * 0.1); i <= Math.round(G.RET_SAMPLES * 0.9) && ok; i += 2) {
        const p = pts[i];
        for (let j = 6; j < cps.length - 8; j += 2) {
          const q = cps[j].pos; const dx = p.x - q.x, dz = p.z - q.z;
          if (dx * dx + dz * dz < G.RET_CLEAR_XZ * G.RET_CLEAR_XZ && Math.abs(p.y - q.y) < G.RET_CLEAR_Y) { ok = false; break; }
        }
      }
      if (!ok) continue;
      const J = kMax * G.RET_RMIN + 2 * Math.abs(frac - 0.35) / 0.07 + 0.5 * pMax / G.RET_PITCH_MAX;
      if (!best || J < best.J) best = { J, ma, mb, L, frac, kMax, pMax, vA, vB, pA, pB, exitLen, leadIn, total };
    }
  }
  if (!best) return null;
  const { pA, pB } = best;
  const dense = [], NS = G.RET_DENSE; const acc = [0];
  for (let i = 0; i <= NS; i++) { dense.push(quinticPoint(pA, best.vA, pB, best.vB, i / NS, new V3())); if (i) acc.push(acc[i - 1] + dense[i].distanceTo(dense[i - 1])); }
  const n = Math.max(4, Math.round(acc[NS] / G.CP_SPACING)); const ret = [];
  let j = 0;
  for (let k = 1; k <= n; k++) {
    const target = acc[NS] * k / n; while (j < NS - 1 && acc[j + 1] < target) j++;
    const f = (target - acc[j]) / Math.max(1e-9, acc[j + 1] - acc[j]);
    ret.push(new V3().lerpVectors(dense[j], dense[j + 1], f));
  }
  return { best, ret, pA, pB };
}

// ------------------------------------------------------------------ assemble control points
// Pseudo chunk indices: exit straight = inst.length, return spine = inst.length + 1, lead-in = inst.length + 2.
export function assemble(chain, retn) {
  const cps = chain.cps.map((c) => ({ ...c }));
  const st = chain.st, dA = dirOf(st.psi, st.phi);
  const exitIdx = chain.inst.length, retIdx = exitIdx + 1, leadIdx = exitIdx + 2;
  const base = { width: 1, profile: 'open', gap: false, rails: true, split: 0, lift: 0 };
  const nExit = Math.round(retn.best.exitLen / G.CP_SPACING);
  for (let k = 1; k <= nExit; k++) cps.push({ ...base, pos: st.p.clone().addScaledVector(dA, retn.best.exitLen * k / nExit), roll: st.roll, chunk: exitIdx });
  const pts = [retn.pA.clone(), ...retn.ret];
  const head = []; for (let i = 0; i < pts.length - 1; i++) head.push(datan2(pts[i + 1].x - pts[i].x, -(pts[i + 1].z - pts[i].z)));
  for (let i = 1; i < pts.length; i++) {
    let kh = 0;
    if (i < pts.length - 1) { const dpsi = dwrapPi(head[i] - head[i - 1]); kh = dpsi / (0.5 * (pts[i].distanceTo(pts[i - 1]) + pts[i + 1].distanceTo(pts[i]))); }
    const bank = clamp(datan(kh * G.V_BANK * G.V_BANK / G.G_BANK), -G.BANK_MAX, G.BANK_MAX);
    cps.push({ ...base, pos: pts[i], roll: st.roll + bank, chunk: retIdx });
  }
  cps[0].chunk = leadIdx; // control point 0 describes the span that ENDS at the start line (the last lead-in span)
  const leadIn = retn.best.leadIn, nLead = Math.round(leadIn / G.LEAD_CP_SPACING);
  for (let k = 1; k < nLead; k++) cps.push({ ...base, pos: new V3(0, 0, leadIn - (leadIn * k) / nLead), roll: st.roll, chunk: leadIdx });
  return cps;
}

export function selfClearance(fr, baseW, margin = G.SELF_MARGIN) {
  const N2 = fr.length, loops = loopsOf(fr);
  for (let i = 0; i < N2; i++) for (let j = i + G.SELF_SKIP; j < N2; j++) {
    if (N2 - (j - i) < G.SELF_SKIP) continue;
    const a = fr[i], b = fr[j]; if (a.chunk === b.chunk && loops.has(a.chunk)) continue;   // loopTouch
    const dx = a.pos.x - b.pos.x, dz = a.pos.z - b.pos.z, dy = Math.abs(a.pos.y - b.pos.y);
    const need = 0.5 * (a.widthMul + b.widthMul) * baseW + margin;
    if (dx * dx + dz * dz < need * need && dy < G.SELF_DY) return { i, j };
  }
  return null;
}

/** The chunks of raw frames that hold a loop. */
const loopsOf = (fr) => new Set(fr.filter((f) => f.side).map((f) => f.chunk));
/** Does a loop touch itself? Its way in and its way out pass side by side, so here the distance counts, not the plan. */
function loopTouch(fr, baseW, ds) {
  for (const c of loopsOf(fr)) {
    const own = fr.filter((f) => f.chunk === c), skip = Math.ceil(TL3.LOOP_SKIP / ds);
    for (let i = 0; i < own.length; i++) for (let j = i + skip; j < own.length; j++) {
      const need = 0.5 * (own[i].widthMul + own[j].widthMul) * baseW * TL3.LOOP_WIDTH + TL3.LOOP_GAP;
      if (own[i].pos.distanceToSquared(own[j].pos) < need * need) return true;
    }
  }
  return false;
}

// ------------------------------------------------------------------ finalize: frames -> TrackDef-shaped data
/**
 * `ext` (Stage 4, src/tracks/jetCourses.js) names chunk ids beyond CHUNK_IDS: { ids, hazardFree: Set, anchorKind },
 * and `width`, the road's width as a share of the tier's. Without it the result is exactly the Stage 1 one.
 */
export function finalize(recipe, attempt, chain, fb, ext) {
  const N = N_FRAMES, { frames, L, ds } = fb, baseW = TIER_WIDTH[recipe.tier] * (ext?.width ?? 1);
  const nOut = chain.inst.length, exitIdx = nOut, retIdx = nOut + 1, leadIdx = nOut + 2;
  // --- chunk instances: outbound, exit straight, labelled return runs, lead-in
  const label = new Array(N); // chunk type id per frame
  for (let i = 0; i < N; i++) {
    const c = frames[i].chunk;
    if (c < nOut) label[i] = chain.inst[c].id;
    else if (c === exitIdx || c === leadIdx) label[i] = 'straight_sprint';
    else label[i] = Math.abs(frames[i].curveLat) < G.RETURN_LABEL_K ? 'straight_sprint' : (frames[i].curveLat > 0 ? 'sweeping_bank_right' : 'sweeping_bank_left');
  }
  // merge short return runs into the run before them
  const minRun = Math.max(1, Math.round(G.RETURN_MIN_RUN / ds));
  let i0 = 0; while (i0 < N && frames[i0].chunk !== retIdx) i0++;
  let i1 = i0; while (i1 < N && frames[i1].chunk === retIdx) i1++;
  for (let pass = 0; pass < 4; pass++) {
    let a = i0;
    while (a < i1) {
      let b = a; while (b < i1 && label[b] === label[a]) b++;
      if (b - a < minRun) { const fill = a > i0 ? label[a - 1] : (b < i1 ? label[b] : label[a]); for (let k = a; k < b; k++) label[k] = fill; }
      a = b;
    }
  }
  const chunks = []; const chunkIndex = new Array(N);
  let key = null;
  for (let i = 0; i < N; i++) {
    const c = frames[i].chunk;
    const k = c < nOut ? `o${c}` : c === exitIdx ? 'exit' : c === leadIdx ? 'lead' : `r:${label[i]}`;
    if (k !== key) {
      key = k;
      chunks.push({ index: chunks.length, chunkId: label[i], tStart: i / N, tEnd: 1, isReturn: c >= nOut, hazardFree: false, role: c < nOut ? 'outbound' : c === exitIdx ? 'exit' : c === leadIdx ? 'leadin' : 'return' });
      if (chunks.length > 1) chunks[chunks.length - 2].tEnd = i / N;
    }
    chunkIndex[i] = chunks.length - 1;
  }
  for (const c of chunks) c.hazardFree = c.index === 0 || c.role === 'leadin' || HAZARD_FREE.has(c.chunkId) || (!!ext && ext.hazardFree.has(c.chunkId));
  // --- profile blend: ramps over PROFILE_RAMP metres at both ends of every contiguous non-open, non-split run
  const blend = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const p = frames[i].profile;
    if (p === 'open') { blend[i] = 0; continue; }
    if (p === 'split') { blend[i] = 1; continue; }
    let a = i; let guard = 0; while (frames[(a - 1 + N) % N].profile !== 'open' && frames[(a - 1 + N) % N].profile !== 'split' && guard++ < N) a--;
    let b = i; guard = 0; while (frames[(b + 1) % N].profile !== 'open' && frames[(b + 1) % N].profile !== 'split' && guard++ < N) b++;
    const dIn = (i - a + 1) * ds, dOut = (b - i + 1) * ds;
    blend[i] = smooth(clamp(Math.min(dIn, dOut) / G.PROFILE_RAMP, 0, 1));
  }
  // --- gap runs
  const gaps = [];
  for (let i = 0; i < N; i++) if (frames[i].gap && !frames[(i - 1 + N) % N].gap) {
    let j = i; while (frames[j % N].gap) j++;
    const deck = chunks[chunkIndex[j % N]];
    gaps.push({ id: gaps.length, tStart: i / N, tEnd: (j % N) / N, length: (j - i) * ds, deckEndT: deck.tEnd });
  }
  const out = frames.map((f, i) => {
    const width = f.widthMul * baseW; const ak = Math.abs(f.curveLat);
    return createTrackFrame({
      t: i / N, arcLength: f.s, position: f.pos, tangent: f.T, normal: f.N, binormal: f.B,
      width, roll: f.roll, profileType: f.profile,
      splitOffset: f.profile === 'split' ? width / 4 + f.split : 0,
      isGap: f.gap, padType: 'none', padX: 0,
      speedClass: ak <= G.SPEED_CLASS_K[0] ? 4 : ak <= G.SPEED_CLASS_K[1] ? 3 : ak <= G.SPEED_CLASS_K[2] ? 2 : 1,
      chunkId: label[i], chunkIndex: chunkIndex[i], curveLat: f.curveLat, curveVert: f.curveVert,
      profileBlend: blend[i], splitLift: f.profile === 'split' ? f.lift : 0, hasRails: f.rails,
    });
  });
  // --- pads (layer 1). One pad at most at any arc position.
  const pads = []; const P = G.PAD; let short = 0;
  const prng = mulberry32(hash32(recipe.seed, G.STREAM_PADS));
  const frameAtS = (s) => out[Math.min(N - 1, Math.max(0, Math.floor(s / ds)))];
  const addPad = (type, sA, sB, x, halfWidth) => { pads.push({ id: pads.length, type, tStart: sA / L, tEnd: sB / L, x, halfWidth }); };
  for (const c of chunks) {
    const sA = c.tStart * L, sB = c.tEnd * L, len = sB - sA;
    if (c.role === 'leadin') { // every lap ends on a recharge strip: lead-in straight, clear of the grid
      if (sB - P.LEADIN_END_CLEAR - (sA + P.LEADIN_START) >= P.LEADIN_MIN_LEN) addPad('recharge', sA + P.LEADIN_START, sB - P.LEADIN_END_CLEAR, 0, P.RECHARGE_HALF_RATIO * baseW);
      continue;
    }
    if (c.index === 0) { addPad('weapon', P.START_WEAPON_AT, P.START_WEAPON_AT + P.WEAPON_LEN, 0, P.WEAPON_HALF_RATIO * frameAtS(P.START_WEAPON_AT + P.WEAPON_LEN / 2).width); continue; }
    if (c.role === 'return') continue;
    if (c.chunkId === 'overdrive_recharge_strip') { if (len > 2 * P.RECHARGE_MARGIN + 30) addPad('recharge', sA + P.RECHARGE_MARGIN, sB - P.RECHARGE_MARGIN, 0, P.RECHARGE_HALF_RATIO * baseW); }
    else if (c.chunkId === 'zero_g_launch_ramp') addPad('boost', sA + P.RAMP_AT, sA + P.RAMP_AT + P.BOOST_LEN, 0, P.BOOST_HALF);
    else if (c.chunkId === 'upward_spire_climb') addPad('boost', sA + P.SPIRE_AT, sA + P.SPIRE_AT + P.BOOST_LEN, 0, P.BOOST_HALF);
    else if (c.chunkId === 'vertical_loop') addPad('boost', sA + P.LOOP_AT, sA + P.LOOP_AT + P.BOOST_LEN, 0, P.BOOST_HALF);
    else if (c.chunkId === 'straight_sprint') {
      const lane = Math.min(2, Math.floor(prng() * 3)) - 1;
      const sBoost = sA + P.STRAIGHT_BOOST_AT * len, sWeapon = sA + P.STRAIGHT_WEAPON_AT * len;
      // versions 2 and 3 have many short straights: one pad each, in turn
      const one = layoutVersion(recipe) >= 2 && len < P.SHORT ? (short++ % 2 === 0 ? 'boost' : 'weapon') : '';
      if (one !== 'weapon') addPad('boost', sBoost, sBoost + P.BOOST_LEN, lane * frameAtS(sBoost + P.BOOST_LEN / 2).width / 3, P.BOOST_HALF);
      if (one !== 'boost') addPad('weapon', sWeapon, sWeapon + P.WEAPON_LEN, 0, P.WEAPON_HALF_RATIO * frameAtS(sWeapon + P.WEAPON_LEN / 2).width);
    }
  }
  { // return spine: alternate boost / weapon every RETURN_SPACING metres where the spine is nearly straight
    const ret = chunks.filter((c) => c.role === 'return');
    if (ret.length) {
      const r0 = ret[0].tStart * L, r1 = ret[ret.length - 1].tEnd * L; let k = 0;
      for (let s = r0 + P.RETURN_FIRST; s + P.BOOST_LEN <= r1 - P.RETURN_END_MARGIN; s += P.RETURN_SPACING, k++) {
        const boost = k % 2 === 0; const len = boost ? P.BOOST_LEN : P.WEAPON_LEN; const f = frameAtS(s + len / 2);
        if (Math.abs(f.curveLat) > P.RETURN_MAX_K) continue;
        if (boost) { const lane = Math.min(2, Math.floor(prng() * 3)) - 1; addPad('boost', s, s + len, lane * f.width / 3, P.BOOST_HALF); }
        else addPad('weapon', s, s + len, 0, P.WEAPON_HALF_RATIO * f.width);
      }
    }
  }
  pads.sort((a, b) => a.tStart - b.tStart); pads.forEach((p, i) => { p.id = i; });
  for (const p of pads) for (let i = Math.ceil(p.tStart * N - 1e-9); i < N && i / N < p.tEnd; i++) { out[i].padType = p.type; out[i].padX = p.x; }
  // --- grid: 4 rows of 2, pole = slot 0, player = slot 7
  const grid = [];
  for (let i = 0; i < 8; i++) { const row = i >> 1; grid.push({ index: i, t: 1 - (G.GRID_FIRST + G.GRID_ROW * row) / L, x: (i & 1) ? G.GRID_X : -G.GRID_X }); }
  // --- anchors (layer 3 hooks)
  const anchors = [];
  const addAnchor = (kind, c) => {
    const mid = out[Math.min(N - 1, Math.round(((c.tStart + c.tEnd) / 2) * N))];
    const bh = new V3(mid.binormal.x, 0, mid.binormal.z); if (bh.lengthSq() < 1e-6) bh.set(1, 0, 0); bh.normalize();
    const first = anchors.length % 2 === 0 ? 1 : -1;
    let chosen = null, fallback = null;
    for (const dist of G.ANCHOR_DISTS) {
      for (const side of [first, -first]) {
        const p = mid.position.clone().addScaledVector(bh, side * (0.5 * mid.width + dist)); p.y += G.ANCHOR_RISE;
        fallback = fallback || p;
        let clear = true;
        for (let k = 0; k < N && clear; k += 2) { const q = out[k]; if (q.position.distanceTo(p) < G.ANCHOR_RADIUS + 0.5 * q.width + 8) clear = false; }
        if (clear) { chosen = p; break; }
      }
      if (chosen) break;
    }
    anchors.push({ id: anchors.length, kind, chunkIndex: c.index, chunkId: c.chunkId, t: (c.tStart + c.tEnd) / 2, position: chosen || fallback, up: new V3(0, 1, 0), radius: chosen ? G.ANCHOR_RADIUS : G.ANCHOR_RADIUS_TIGHT });
  };
  addAnchor('start', chunks[0]);
  for (const c of chunks) { const kind = ANCHOR_KIND[c.chunkId] || (ext && ext.anchorKind[c.chunkId]); if (!c.isReturn && kind) addAnchor(kind, c); }
  // --- hashes
  let gh = 0x811c9dc5, ah = 0x811c9dc5;
  const PROF = ['open', 'halfpipe', 'tunnel', 'split'];
  for (const f of out) {
    gh = hashStep(gh, Math.round(f.position.x * 100)); gh = hashStep(gh, Math.round(f.position.y * 100)); gh = hashStep(gh, Math.round(f.position.z * 100));
    ah = hashStep(ah, Math.round(f.width * 100)); ah = hashStep(ah, Math.round(f.normal.x * 1000)); ah = hashStep(ah, Math.round(f.normal.y * 1000)); ah = hashStep(ah, Math.round(f.normal.z * 1000));
    ah = hashStep(ah, PROF.indexOf(f.profileType)); ah = hashStep(ah, (f.isGap ? 1 : 0) | (f.hasRails ? 2 : 0)); ah = hashStep(ah, f.chunkIndex);
    const ci = CHUNK_IDS.indexOf(f.chunkId);
    ah = hashStep(ah, ci >= 0 ? ci : ext ? CHUNK_IDS.length + ext.ids.indexOf(f.chunkId) : 64 + LAYOUT_CHUNK_IDS.indexOf(f.chunkId)); ah = hashStep(ah, Math.round(f.splitOffset * 100)); ah = hashStep(ah, Math.round(f.splitLift * 100));
    ah = hashStep(ah, Math.round(f.profileBlend * 1000)); ah = hashStep(ah, f.speedClass);
  }
  const back = chain.retn ? chain.retn.best : { frac: 0, kMax: 1 / 1e6, exitLen: 0, leadIn: chain.leadIn };   // version 2 has no return arc
  const track = {
    recipe, grammarVersion: layoutVersion(recipe), attempt, length: L, baseWidth: baseW, rollWinding: chain.st.roll, frames: out, chunks, pads, gaps, grid,
    crossings: (chain.crossings || []).map((x) => ({ tA: x.sA / chain.st.s, tB: x.sB / chain.st.s, over: x.over })),
    obstacles: [], anchors, geometryHash: gh >>> 0, attrHash: ah >>> 0, exactHash: 0,
    stats: { ds, kMax: fb.kMax, pitchMax: fb.pitchMax, holonomy: fb.holonomy, maxDrift: fb.maxDrift, wrapGap: fb.wrapGap, maxStep: fb.maxStep, returnFrac: back.frac, returnMinR: 1 / back.kMax, exitLen: back.exitLen, leadIn: back.leadIn },
  };

  track.exactHash = exactHash(track);
  return track;
}

// ------------------------------------------------------------------ bit-exact fingerprint
const _dv = new DataView(new ArrayBuffer(8));
/** Fold the IEEE 754 bit pattern of one number into a running hash: low 32 bits first, then the high 32 bits. */
function foldBits(h, v) { _dv.setFloat64(0, v, true); return hashStep(hashStep(h, _dv.getUint32(0, true)), _dv.getUint32(4, true)); }
/**
 * uint32 fingerprint of every number of layer 1 and layer 3, bit for bit (no rounding). Because the generator uses exact
 * arithmetic only, this value is the same on every JavaScript engine; one changed bit anywhere changes it.
 */
export function exactHash(track) {
  let h = foldBits(0x811c9dc5, track.length);
  const v3 = (p) => { h = foldBits(h, p.x); h = foldBits(h, p.y); h = foldBits(h, p.z); };
  for (const f of track.frames) {
    v3(f.position); v3(f.tangent); v3(f.normal); v3(f.binormal);
    h = foldBits(h, f.width); h = foldBits(h, f.roll); h = foldBits(h, f.splitOffset); h = foldBits(h, f.splitLift);
    h = foldBits(h, f.curveLat); h = foldBits(h, f.curveVert); h = foldBits(h, f.profileBlend);
  }
  for (const p of track.pads) { h = foldBits(h, p.tStart); h = foldBits(h, p.tEnd); h = foldBits(h, p.x); h = foldBits(h, p.halfWidth); }
  for (const g of track.grid) { h = foldBits(h, g.t); h = foldBits(h, g.x); }
  for (const a of track.anchors) { h = foldBits(h, a.t); v3(a.position); h = foldBits(h, a.radius); }
  return h >>> 0;
}

// ------------------------------------------------------------------ public entry
/**
 * Builds a TrackDef from a recipe, with the frame queries attached. Never throws on a bad recipe: returns
 * { error: 'invalid_sequence', problems } or { error: 'no_valid_track', reasons } instead.
 * onAttempt(attempt, reason) is called once per attempt ('ok' for the one that succeeds).
 */
export function buildTrack(recipe, onAttempt) {
  const log = onAttempt;
  if (layoutVersion(recipe) >= 2) return buildLayoutTrack(recipe, onAttempt);
  if (recipe.chunkSequence) { const problems = validateSequence(recipe.chunkSequence); if (problems.length) return { error: 'invalid_sequence', problems }; }
  const reasons = {};
  const note = (attempt, r) => { reasons[r] = (reasons[r] || 0) + 1; log && log(attempt, r); };
  const tl = recipe.chunkSequence ? G.CUSTOM_LEN : [TIER_LEN[recipe.tier][0] * 0.85, Math.min(G.MAX_LENGTH, TIER_LEN[recipe.tier][1] * 1.08)];
  for (let attempt = 0; attempt < G.MAX_ATTEMPTS; attempt++) {
    const chain = buildChain(recipe, attempt, (snap) => solveReturn(snap));
    if (chain.fail) { note(attempt, chain.fail); continue; }
    const cps = assemble(chain, chain.retn);
    const fb = buildFrames(cps, chain.st.roll);
    if (fb.kMax > G.MAX_CURVATURE) { note(attempt, 'curvature'); continue; }
    if (fb.pitchMax > G.MAX_PITCH) { note(attempt, 'pitch'); continue; }
    if (selfClearance(fb.frames, TIER_WIDTH[recipe.tier])) { note(attempt, 'self_intersect'); continue; }
    if (fb.L < tl[0] || fb.L > tl[1]) { note(attempt, 'length'); continue; }
    const track = finalize(recipe, attempt, chain, fb);
    track.obstacles = planObstacles(track);
    if (validateFairness(track).length) { note(attempt, 'unfair'); continue; }
    note(attempt, 'ok');
    return attachQueries(track);
  }
  return { error: 'no_valid_track', reasons };
}

/** Versions 2 and 3 (trackLayout.js): plan, walk, frames, the same gates with a wider clearance, the same finalize and planner. */
function buildLayoutTrack(recipe, onAttempt) {
  const reasons = {}, W = TIER_WIDTH[recipe.tier];
  const note = (attempt, r) => { reasons[r] = (reasons[r] || 0) + 1; if (onAttempt) onAttempt(attempt, r); };
  for (let attempt = 0; attempt < G.MAX_ATTEMPTS; attempt++) {
    const plan = planLayout(recipe, attempt); if (!plan) { note(attempt, 'no_plan'); continue; }
    const chain = runPlan(recipe, attempt, plan);
    const fb = buildFrames(chain.cps, chain.st.roll);
    if (fb.kMax > G.MAX_CURVATURE) { note(attempt, 'curvature'); continue; }
    if (fb.pitchMax > G.MAX_PITCH) { note(attempt, 'pitch'); continue; }
    if (selfClearance(fb.frames, W, TL.GAP) || loopTouch(fb.frames, W, fb.ds)) { note(attempt, 'self_intersect'); continue; }
    if (fb.L > G.MAX_LENGTH) { note(attempt, 'length'); continue; }
    const track = finalize(recipe, attempt, chain, fb);
    track.obstacles = planObstacles(track);
    if (validateFairness(track).length) { note(attempt, 'unfair'); continue; }
    note(attempt, 'ok');
    return attachQueries(track);
  }
  return { error: 'no_valid_track', reasons };
}
