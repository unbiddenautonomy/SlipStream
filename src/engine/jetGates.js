// src/engine/jetGates.js — the gates of a jet race: the route through the air every jet has to fly.
//
//   planGates(track, jt, F)                           -> [{ id, s, i, t, x, y, r }] in lap order. Pure: the same on every engine
//   validateGates(track, jt, rows, hazards, F, gates) -> the rules a plan breaks (empty when it is fair)
//   nextGateOf(race, id), initGate(race, id)          the gate a jet has to fly next; start again from where it is
//   gatesStep(race)                                   once per step: who flew through, who missed
//
// The road alone never made a jet brake: a jet that runs wide at full thrust loses less than one that slows for the bend.
// So a gate stands where running wide shows, at the end of the tightest bend within reach, and between gates of that kind
// they change side and height, so that no one height and no one line wins the whole lap. A missed gate is not a crash and
// not a reset: the engines cut out for a moment (MISS) and Flow is lost. Planned first, on a random stream of its own, with
// exact arithmetic only (+ - * /, floor, min, max): the hazards, the rings and the road's rows go where the route leaves
// them room (jetPacing.js). F is the race's spacing floor (1.35 s of the design speed): every distance along the lap grows
// with it, so a faster class has the same time.
import { RACE_EVENTS } from '../contracts.js';
import { mulberry32, hash32, clamp } from './prng.js';
import { nextRowAfter, rowAfter } from './obstacles.js';
import { addFlow, resetFlow } from './flowEnergy.js';
import { TUNING } from './tuning.js';

const J = TUNING.jet, EV = RACE_EVENTS;

export const GATE = Object.freeze({
  STREAM: 0x47415445,                                  // 'GATE'
  RADIUS: 9,                                           // m: the opening as it is modelled, from its centre to its sides
  RADIUS_BY_TIER: Object.freeze([10.5, 9.5, 9, 8.5]),  // m: ... and as it stands on a track
  PASS: 0.4,                                           // m: the jet's centre passes within the radius and this (between side and corner)
  F0: 148.5,                                           // m: the spacing floor the distances below are for (speed class x1)
  SPACING: Object.freeze([[450, 650], [430, 620], [400, 580], [380, 540]].map(Object.freeze)), FIRST: 330, LAST: 120,   // m from gate to gate, by tier; the first after the start, the last before the finish
  HEIGHTS: Object.freeze([8, 20, 33]),                 // m: over the road, above the turrets, high. Never the same twice running
  HEADROOM: 10,                                        // m between a gate's centre and the ceiling
  ROOM_X: 1.5,                                         // m between the opening and the side of the soft corridor
  BEND_K: 1 / 300, BEND_BACK: 150,                     // a bend tighter than this pushes a jet at full thrust outward; how far back it still shows
  INSIDE: Object.freeze([-0.1, 0.4]), ACROSS: Object.freeze([0.25, 0.9]),    // where the gate stands, as a share of the room to the side: in a bend, on a straight
  CLEAR_ROW: 60, CLEAR_AIR: 105,                       // m to an obstacle row of the road and to a hazard of the air
  // the reach rule: a jet at V_FAST that flew through the middle of the last gate gets to the middle of this one, after a
  // REACT of doing nothing. The stick gives 20 m/s sideways and 24 up or down (TUNING.jet.EASY)
  V_FAST: 150, REACT: 0.6, REACH_X: 14, REACH_Y: 18,   // m/s; s; m/s sideways, up or down
  W_PASS: 1.6,                                        // Flow for a gate flown
});

const cycOf = (L) => (a, b) => { const d = Math.abs(a - b) % L; return Math.min(d, L - d); };
const tierOf = (track) => clamp(track.recipe ? track.recipe.tier : 1, 0, 3);
/** The opening of a track's gates. */
export const gateRadius = (track) => GATE.RADIUS_BY_TIER[tierOf(track)];
/** How far a gate's centre may stand to the side at frame i. */
const roomAt = (track, jt, i) => jt.xs[i] - gateRadius(track) - GATE.ROOM_X;

function eligible(track, jt, i) {
  const f = track.frames[i];
  return f.profileType === 'open' && !f.isGap && !jt.tube[i] && roomAt(track, jt, i) >= 0 && jt.yh[i] >= GATE.HEIGHTS[0] + GATE.HEADROOM;
}

/** Push of the bends behind each frame on a jet at full thrust, signed (+ a right-hand bend). */
function bendPush(track) {
  const f = track.frames, N = f.length, ds = track.length / N, n = Math.max(1, Math.floor(GATE.BEND_BACK / ds)), out = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let sum = 0;
    for (let k = 0; k < n; k++) { const c = f[(i - k + N) % N].curveLat; sum += c > GATE.BEND_K ? c - GATE.BEND_K : c < -GATE.BEND_K ? c + GATE.BEND_K : 0; }
    out[i] = sum * ds;
  }
  return out;
}

export function planGates(track, jt, F) {
  const N = track.frames.length, L = track.length, ds = L / N, push = bendPush(track), q = Math.max(1, F / GATE.F0), r = gateRadius(track), [near, far] = GATE.SPACING[tierOf(track)];
  const rng = mulberry32(hash32(track.recipe ? track.recipe.seed : 0, GATE.STREAM));
  const gates = [], free = (i) => eligible(track, jt, i);
  let level = 1 + Math.min(1, Math.floor(rng() * 2)), side = rng() < 0.5 ? -1 : 1;
  let end = L - GATE.LAST;
  for (let from = q * GATE.FIRST; from < end;) {
    // the window of the next gate: the frame the bends push hardest at, else a place at random on the straight
    const a = Math.ceil(from / ds), b = Math.min(N - 1, Math.floor(Math.min(end, from + q * (far - near)) / ds));
    let at = -1, most = 0, count = 0;
    const u = rng(), v = rng(), w = rng();
    for (let i = a; i <= b; i++) if (free(i)) { count++; const p = Math.abs(push[i]); if (p > most) { most = p; at = i; } }
    if (count === 0) { from = (b + 1) * ds; if (b < a) break; continue; }
    if (at < 0) { let nth = Math.min(count - 1, Math.floor(u * count)); for (let i = a; i <= b; i++) if (free(i) && nth-- === 0) { at = i; break; } }
    const s = at * ds, room = roomAt(track, jt, at), last = gates[gates.length - 1];
    // height: another one than the last, as high as the ceiling allows
    level = (level + 1 + Math.min(1, Math.floor(w * 2))) % 3;
    let y = Math.min(GATE.HEIGHTS[level], jt.yh[at] - GATE.HEADROOM), x;
    if (most > 0) { side = push[at] > 0 ? 1 : -1; x = side * room * (GATE.INSIDE[0] + v * (GATE.INSIDE[1] - GATE.INSIDE[0])); }
    else { side = -side; x = side * room * (GATE.ACROSS[0] + v * (GATE.ACROSS[1] - GATE.ACROSS[0])); }
    if (last) { const t = reachTime((s - last.s) / q); x = clamp(x, last.x - GATE.REACH_X * t, last.x + GATE.REACH_X * t); y = clamp(y, last.y - GATE.REACH_Y * t, last.y + GATE.REACH_Y * t); }
    gates.push({ id: gates.length, s, i: at, t: at / N, x, y, r });
    end = Math.min(end, gates[0].s + L - q * near);      // the first gate of the next lap has to be as far
    from = s + q * near;
  }
  return gates;
}

/** Seconds a jet at V_FAST has to move, over d metres. */
const reachTime = (d) => Math.max(0, d / GATE.V_FAST - GATE.REACT);

export function validateGates(track, jt, rows, hazards, F, gates) {
  const problems = [], N = track.frames.length, L = track.length, ds = L / N, cyc = cycOf(L), q = Math.max(1, F / GATE.F0);
  gates.forEach((g, k) => {
    const next = gates[(k + 1) % gates.length], d = next.s > g.s ? next.s - g.s : next.s - g.s + L, t = reachTime(d / q);
    if (!eligible(track, jt, g.i)) problems.push(`gate ${g.id} stands where no gate may`);
    if (Math.abs(g.x) > roomAt(track, jt, g.i) + 1e-6 || g.y > jt.yh[g.i] - GATE.HEADROOM + 1e-6 || g.y < Math.min(GATE.HEIGHTS[0], jt.yh[g.i] - GATE.HEADROOM) - 1e-6) problems.push(`gate ${g.id} is outside the corridor`);
    for (const r of rows) if (cyc(r.s, g.s) < q * GATE.CLEAR_ROW - 1e-6) problems.push(`gate ${g.id} is too close to a row`);
    for (const h of hazards) if (cyc(h.t * L, g.s) < q * GATE.CLEAR_AIR - 1e-6) problems.push(`gate ${g.id} is too close to a hazard`);
    if (gates.length > 1 && (d < q * GATE.SPACING[tierOf(track)][0] - ds || Math.abs(next.x - g.x) > GATE.REACH_X * t + 1e-6 || Math.abs(next.y - g.y) > GATE.REACH_Y * t + 1e-6)) problems.push(`gate ${next.id} is out of reach of gate ${g.id}`);
  });
  return problems;
}

// ------------------------------------------------------------------------------------------------ the race
/** The gate jet `id` has to fly next and how far ahead it is, or null. */
export function nextGateOf(race, id) {
  const el = race.jetElements, j = race.aux[id].jet;
  return el && j && j.nextGateK >= 0 ? { gate: el.gates[j.nextGateK], d: j.nextGateS - race.aux[id].s } : null;
}

/** Start again from arc position aux.s (race start, respawn): a gate behind it asks nothing. */
export function initGate(race, id) {
  const a = race.aux[id], r = nextRowAfter(race.jetElements.gateCursor, a.s);
  a.jet.nextGateK = r.k; a.jet.nextGateS = r.s;
}

export function gatesStep(race) {
  const { racers, aux, env } = race, el = race.jetElements;
  if (!el.gates.length) return;
  for (let id = 0; id < racers.length; id++) {
    const c = racers[id], a = aux[id], j = a.jet;
    if (c.respawnTimer > 0 || c.finished || c.isGhost || a.s < j.nextGateS) continue;
    const g = el.gates[j.nextGateK], n = rowAfter(el.gateCursor, j.nextGateK, j.nextGateS), dx = c.x - g.x, dy = c.y - g.y;
    j.nextGateK = n.k; j.nextGateS = n.s;
    if (dx * dx + dy * dy <= (g.r + GATE.PASS) * (g.r + GATE.PASS)) { addFlow(c, a, env, GATE.W_PASS); env.emit(EV.GATE, id, g.id, '', -1); }
    else { j.missT = J.MISS.TIME; resetFlow(c, env); env.emit(EV.GATE_MISS, id, g.id, '', -1); }
  }
}
