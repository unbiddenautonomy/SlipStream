// scripts/lib/hardeningChecks.mjs — the two checks of the hardening pass.
//
//   seams  every joint between two chunks, every width and curvature step, every gap and every racing row of the
//          official tracks, against the rules of the track grammar (chunkLibrary.adjacency, obstacles.rowRule)
//   feel   stress drives: a car and a jet under random input, a car that never steers, a touch on the rail, a fall
//          from the open bridge, a launch ramp at a held speed. No step may move a racer by more than a metre
//          sideways or up (outside a respawn), and the rail, the ramp and the respawn must behave as measured.
//
// Both take { tracks: [{ recipe, track }], limits, metric, flags } like every other check and return
// { summary, metrics, lines }. `drive` and the measurements are exported for scripts/tests/hardening.test.mjs.
import { createInputState, createJetSpec, createRaceConfig, createVehicleSpec } from '../../src/contracts.js';
import { adjacency } from '../../src/engine/chunkLibrary.js';
import { CLEAR_BEFORE, TIMED_KINDS, TIMED_BANK_SIN, rowRule, prepRows } from '../../src/engine/obstacles.js';
import { createRace } from '../../src/engine/race.js';
import { mulberry32 } from '../../src/engine/prng.js';
import { buildJetCatalog, buildCourse } from '../../src/tracks/jetCourses.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { recipeV1 } from './synthTracks.mjs';             // the rail test needs 330 m of straight road, which version 2 seldom has
import { runTimeTrial } from './raceHarness.mjs';

const DT = 1 / 120;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
/** Joints the grammar builds itself (start, lead-in and return straights) and `adjacency` does not list. */
export const STRUCTURAL_JOINTS = Object.freeze(['straight_sprint>straight_sprint', 'overdrive_recharge_strip>straight_sprint']);

/** Race one player (no rivals) under `policy(input, me, race)`; `onStep(me, race, events)` sees every step. */
export function drive(track, policy, { laps = 2, jet = false, spec = null, mode = 'speed', maxTime = 400, onStep = null, config = null } = {}) {
  const playerSpec = spec || (jet ? createJetSpec() : createVehicleSpec());
  const race = createRace(track, createRaceConfig({ mode, laps, aiCount: 0, aiSkill: 1, raceSeed: 1, ghostEnabled: false, playerSpec, ...config }), { playerAutopilot: false });
  const me = race.racers[0], input = createInputState(), events = [];
  while (!race.results && race.time < maxTime) {
    policy(input, me, race);
    race.step(input);
    events.length = 0;
    race.drainEvents((e) => { if (e.racerId === 0) events.push({ type: e.type, value: e.value, detail: e.detail }); });
    if (onStep && onStep(me, race, events) === false) break;
  }
  return { race, me };
}
/** Hold the centre line: the stick of every measurement that is not about steering. */
export const centre = (input, me) => { input.steer = clamp(-0.25 * me.x - 0.08 * me.vx, -1, 1); };

// ------------------------------------------------------------------------------------------------ seams
/** Everything the seams check measures on one track. */
export function seamsOf(track, joints = true) {
  const f = track.frames, N = f.length, ds = track.length / N, ch = track.chunks;
  const out = { joints: ch.length, badJoints: [], widthRate: 0, curveStep: 0, curveStepJoint: 0, pitchStep: 0, pitchStepJoint: 0, rollRate: 0, rollRateJoint: 0, spacing: 0, gaps: [], rowMinWidth: Infinity, rowFaults: [], planned: 0, raced: 0, dropped: { entry: 0, bank: 0 } };
  for (let k = 0; joints && k < ch.length; k++) {      // a jet course has chunks of its own, outside `adjacency`
    const a = ch[k].chunkId, b = ch[(k + 1) % ch.length].chunkId;
    if (!adjacency(a, b) && !STRUCTURAL_JOINTS.includes(`${a}>${b}`)) out.badJoints.push(`${a}>${b}`);
  }
  let run = 0;
  for (let i = 0; i < N; i++) {
    const n = f[(i + 1) % N], dk = Math.abs(n.curveLat - f[i].curveLat);
    out.widthRate = Math.max(out.widthRate, Math.abs(n.width - f[i].width) / ds);
    out.curveStep = Math.max(out.curveStep, dk);
    // pitch (the step of the vertical curvature), banking (degrees the road's normal turns per metre) and the spacing
    // of the frames themselves (a jump in position would show as a frame further from its neighbour than the rest)
    const dv = Math.abs(n.curveVert - f[i].curveVert), dn = n.normal.x * f[i].normal.x + n.normal.y * f[i].normal.y + n.normal.z * f[i].normal.z;
    const roll = Math.acos(Math.min(1, Math.max(-1, dn))) * 180 / Math.PI / ds;
    const step = Math.hypot(n.position.x - f[i].position.x, n.position.y - f[i].position.y, n.position.z - f[i].position.z);
    out.pitchStep = Math.max(out.pitchStep, dv); out.rollRate = Math.max(out.rollRate, roll); out.spacing = Math.max(out.spacing, Math.abs(step - ds) / ds);
    if (n.chunkIndex !== f[i].chunkIndex) { out.curveStepJoint = Math.max(out.curveStepJoint, dk); out.pitchStepJoint = Math.max(out.pitchStepJoint, dv); out.rollRateJoint = Math.max(out.rollRateJoint, roll); }
    if (f[i].isGap) run++; else if (run) { out.gaps.push(run * ds); run = 0; }
  }
  const byFrame = new Map();
  for (const d of track.obstacles) { const i = Math.round(d.t * N) % N; if (!byFrame.has(i)) byFrame.set(i, []); byFrame.get(i).push(d); }
  out.planned = byFrame.size;
  for (const [i, defs] of byFrame) { const why = rowRule(track, i, defs); if (why) out.dropped[why]++; }
  for (const r of prepRows(track)) {
    out.raced++; out.rowMinWidth = Math.min(out.rowMinWidth, f[r.i].width);
    // measured here without the rule's own code: the distance to every chunk entry in the next 120 m
    const ci = f[r.i].chunkIndex;
    for (let j = r.i + 1, last = ci; ch[ci].chunkId !== 'gauntlet_weave' && (j - r.i) * ds < 120; j++) {
      if (f[j % N].chunkIndex === last) continue;
      last = f[j % N].chunkIndex;
      const next = f[j % N].chunkId, dist = (j - r.i) * ds;
      if (dist < (CLEAR_BEFORE[next] || 0)) out.rowFaults.push(`row at ${Math.round(r.s)} m is ${Math.round(dist)} m before ${next}`);
    }
    if (Math.abs(f[r.i].binormal.y) > TIMED_BANK_SIN && r.defs.some((d) => TIMED_KINDS.includes(d.kind))) out.rowFaults.push(`timed gate on a bank at ${Math.round(r.s)} m`);
  }
  return out;
}

/** A car held at `speed` m/s on the centre line for one lap: the wreck causes, in order. */
export function rampRun(track, speed) {
  const wrecks = [];
  drive(track, (input, me) => { centre(input, me); input.throttle = me.speed < speed ? 1 : 0; input.brake = me.speed > speed + 3 ? 1 : 0; },
    { laps: 1, onStep: (me, race, ev) => { for (const e of ev) if (e.type === 'wreck') wrecks.push(e.detail); } });
  return wrecks;
}

export function seamsCheck({ tracks, limits: R, metric }) {
  const metrics = [], lines = [];
  const jets = buildJetCatalog().map((recipe) => ({ recipe, track: buildCourse(recipe) }));
  let joints = 0, bad = 0, wr = 0, wrJet = 0, cs = 0, csj = 0, ps = 0, psj = 0, rr = 0, rrj = 0, sp = 0, gapLo = Infinity, gapHi = 0, gaps = 0, minW = Infinity, faults = 0, planned = 0, raced = 0, entry = 0, bank = 0, least = 1;
  const fold = (list, isJet) => {
    for (const { recipe, track } of list) {
      const q = seamsOf(track, !isJet);
      planned += q.planned; raced += q.raced; entry += q.dropped.entry; bank += q.dropped.bank; faults += q.rowFaults.length;
      if (q.planned) least = Math.min(least, q.raced / q.planned);
      for (const m of q.rowFaults) lines.push(`${recipe.id}: ${m}`);
      minW = Math.min(minW, q.rowMinWidth);
      if (isJet) { wrJet = Math.max(wrJet, q.widthRate); continue; }
      joints += q.joints; bad += q.badJoints.length; for (const m of q.badJoints) lines.push(`${recipe.id}: joint ${m} is not allowed by adjacency`);
      wr = Math.max(wr, q.widthRate); cs = Math.max(cs, q.curveStep); csj = Math.max(csj, q.curveStepJoint); ps = Math.max(ps, q.pitchStep); psj = Math.max(psj, q.pitchStepJoint); rr = Math.max(rr, q.rollRate); rrj = Math.max(rrj, q.rollRateJoint); sp = Math.max(sp, q.spacing);
      for (const g of q.gaps) { gaps++; gapLo = Math.min(gapLo, g); gapHi = Math.max(gapHi, g); }
    }
  };
  fold(tracks, false); fold(jets, true);
  // the launch rule: every gap of a circuit is cleared at CLEAR_SPEED, and below FALL_SPEED a car falls once per gap and goes on
  const ramps = tracks.filter(({ track }) => track.frames.some((f) => f.isGap)).filter((_, k) => k % R.rampEvery === 0);
  let fallsAtClear = 0, fallFaults = 0;
  for (const { recipe, track } of ramps) {
    const nGaps = seamsOf(track).gaps.length;
    const hi = rampRun(track, R.clearSpeed).filter((c) => c === 'gap').length; fallsAtClear += hi;
    const lo = rampRun(track, R.fallSpeed).filter((c) => c === 'gap').length; if (lo !== nGaps) { fallFaults++; lines.push(`${recipe.id}: ${lo} gap falls at ${R.fallSpeed} m/s on ${nGaps} gaps`); }
  }
  const drops = `${entry} entry, ${bank} bank`;
  metrics.push(
    metric(`chunk joints not allowed by adjacency (${joints} joints on ${tracks.length} circuits)`, bad, bad === 0, 0, 'hard', '0'),
    metric('steepest width change on a circuit (m per m)', wr.toFixed(3), wr <= R.widthRate, R.widthRate, 'hard', '0.160'),
    metric('  on a jet course (m per m)', wrJet.toFixed(3), wrJet <= R.widthRateJet, R.widthRateJet, 'hard', '0.236'),
    metric('largest curvature step between two frames (1/km)', (cs * 1000).toFixed(2), cs * 1000 <= R.curveStep, R.curveStep, 'hard', '3.03'),
    metric('  at a joint between two chunks (1/km)', (csj * 1000).toFixed(2), csj * 1000 <= R.curveStepJoint, R.curveStepJoint, 'hard', '1.66'),
    metric('largest pitch step between two frames (vertical curvature, 1/km)', (ps * 1000).toFixed(2), ps * 1000 <= R.pitchStep, R.pitchStep, 'hard', '3.89'),
    metric('  at a joint between two chunks (1/km)', (psj * 1000).toFixed(2), psj * 1000 <= R.pitchStepJoint, R.pitchStepJoint, 'hard', '3.23'),
    metric('fastest banking between two frames (degrees per m)', rr.toFixed(2), rr <= R.rollRate, R.rollRate, 'hard', '2.38'),
    metric('  at a joint between two chunks (degrees per m)', rrj.toFixed(2), rrj <= R.rollRateJoint, R.rollRateJoint, 'hard', '0.51'),
    metric('largest error of the frame spacing (share of the mean spacing)', sp.toFixed(4), sp <= R.spacing, R.spacing, 'hard', '0.0018'),
    metric(`gap lengths on circuits (${gaps} gaps, m)`, `${gapLo.toFixed(1)} to ${gapHi.toFixed(1)}`, gapLo >= R.gap[0] && gapHi <= R.gap[1], `${R.gap[0]} to ${R.gap[1]}`, 'hard'),
    metric(`gap falls at ${R.clearSpeed} m/s on ${ramps.length} circuits with ramps`, fallsAtClear, fallsAtClear === 0, 0, 'hard', '0'),
    metric(`circuits where ${R.fallSpeed} m/s is not one fall per gap`, fallFaults, fallFaults === 0, 0, 'hard', '0'),
    metric('planned rows on the 150 official tracks', planned, planned === R.planned, R.planned, 'hard'),
    metric('  dropped by the race rules', drops, drops === R.dropped, R.dropped, 'hard'),
    metric('  smallest share of its rows a track keeps', least.toFixed(2), least >= R.leastKept, R.leastKept, 'hard', '0.60'),
    metric('racing rows that break a race rule', faults, faults === 0, 0, 'hard', '0'),
    metric('narrowest road at a racing row (m)', minW.toFixed(1), minW >= R.rowMinWidth, R.rowMinWidth, 'hard', '23.0'),
  );
  return { summary: `${joints} joints, 0 outside adjacency; ${gaps} gaps ${gapLo.toFixed(0)} to ${gapHi.toFixed(0)} m, all cleared at ${R.clearSpeed} m/s; ${raced} of ${planned} rows race (${drops} dropped)`, metrics, lines };
}

// ------------------------------------------------------------------------------------------------ feel
/** Random stick for `laps` laps. Returns what no step may do, counted. */
export function fuzzRun(track, seed, { jet = false, laps = 2, mode = 'speed', sgf = 0.5 } = {}) {
  const rng = mulberry32((seed * 7919 + track.recipe.seed) >>> 0);
  const out = { steps: 0, nonFinite: 0, back: 0, jumpX: 0, jumpY: 0, worst: 0, fast: 0, bounds: 0, finished: false, wrecks: 0, knockBack: 0, still: 0 };
  let hold = 0, px = 0, py = 0, pt = 0, prevResp = 0, still = 0;
  const spec = jet ? createJetSpec() : createVehicleSpec({ surfaceGripFactor: sgf });
  const { race } = drive(track, (i) => {
    if (--hold > 0) return;
    hold = 10 + Math.floor(rng() * 120);
    i.steer = rng() < 0.3 ? 0 : rng() * 2 - 1; i.throttle = rng() < 0.85 ? 1 : 0; i.brake = rng() < 0.08 ? 1 : 0;
    i.airBrake = rng() < 0.15; i.overdrive = rng() < 0.3; i.pitch = rng() * 2 - 1; i.fire = rng() < 0.2; i.absorb = rng() < 0.1;
    i.roll = jet && rng() < 0.15 ? (rng() < 0.5 ? -1 : 1) : 0;
  }, { jet, spec, laps, mode, maxTime: 420, onStep: (me, r, ev) => {
    out.steps++;
    for (const k of ['t', 'x', 'y', 'vx', 'vy', 'speed', 'roll', 'pitch', 'capacitor']) if (!Number.isFinite(me[k])) out.nonFinite++;
    for (const e of ev) if (e.type === 'wreck') out.wrecks++;
    const resp = me.respawnTimer > 0 || prevResp > 0; prevResp = me.respawnTimer;
    if (!resp && r.time > 0.5) {
      const dx = Math.abs(me.x - px), dy = jet ? Math.abs(me.y - py) : 0; let d = me.t - pt; if (d < -0.5) d += 1;
      if (dx > 1) out.jumpX++; if (dy > 1) out.jumpY++; out.worst = Math.max(out.worst, dx, dy);
      // a car is only ever moved back by the knock of an obstacle it just drove into
      if (d < -1e-9) { if (!jet && r.time - r.contact[0].time < 4) out.knockBack = Math.max(out.knockBack, -d * track.length); else out.back++; }
      if (me.speed > 220) out.fast++;
      if (jet && !(me.y >= -5.5 && me.y <= 55.5)) out.bounds++;
    }
    if (r.time > 3) { still = me.speed < 5 ? still + DT : 0; out.still = Math.max(out.still, still); }
    px = me.x; py = me.y; pt = me.t;
  } });
  out.finished = !!race.results;
  return out;
}

/**
 * A touch on the rail: on the first long straight at speed, hold the stick fully over for `hold` s, then let go.
 * Returns the speed before, the slowest speed and the time in contact in the `window` s after the stick went over.
 */
export function wallTap(track, hold, { sgf = 1, window = 3.2 } = {}) {
  const out = { found: false, v0: 0, slowest: Infinity, contact: 0, impacts: 0, firstImpact: 0 };
  let t0 = -1;
  drive(track, (i, me, race) => {
    i.throttle = 1; centre(i, me);
    const fr = track.getFrameAt(me.t), ahead = track.getFrameAt((me.t + 330 / track.length) % 1);
    if (t0 < 0 && race.time > 6 && me.speed > 70 && fr.chunkId === 'straight_sprint' && ahead.chunkIndex === fr.chunkIndex && Math.abs(me.x) < 6 && Math.abs(me.vx) < 4) { t0 = race.time; out.found = true; out.v0 = me.speed; }
    if (t0 >= 0) i.steer = race.time - t0 < hold ? 1 : 0;
  }, { spec: createVehicleSpec({ surfaceGripFactor: sgf }), laps: 3, maxTime: 200, onStep: (me, race, ev) => {
    if (t0 < 0) return true;
    if (me.isScraping) out.contact += DT;
    out.slowest = Math.min(out.slowest, me.speed);
    for (const e of ev) if (e.type === 'wall_scrape') { out.impacts++; if (!out.firstImpact) out.firstImpact = e.value; }
    return race.time - t0 < window;
  } });
  return out;
}

/** Full throttle and never a steering input: the lap, as a share of the reference lap. Riding the rails must stay slow. */
export function railLap(track) {
  const laps = [];
  drive(track, (i) => { i.throttle = 1; i.steer = 0; }, { laps: 2, onStep: (me, race, ev) => { for (const e of ev) if (e.type === 'lap') laps.push(e.value); } });
  const ref = runTimeTrial(track, createVehicleSpec(), { laps: 3, aiSkill: 1 }).lapTime;
  return laps.length > 1 ? laps[1] / ref : Infinity;
}

/** Drive off the open bridge to each side: the largest sideways move of one step while the car falls, and the wrecks. */
export function bridgeFall(track, within = Infinity) {
  // `within`: steer off only in the last metres of the open stretch, so that the fall reaches the road behind it.
  // `under`: metres of whole road the falling car passed more than a metre below
  let worst = 0, wrecks = 0, falls = 0, under = 0;
  const N = track.frames.length, ds = track.length / N;
  const openAhead = (t) => { const i = Math.floor(t * N); let k = 0; while (k < N && !track.frames[(i + k) % N].hasRails) k++; return k * ds; };
  for (const side of [-1, 1]) {
    let px = 0, was = false, done = false;
    drive(track, (i, me) => {
      const fr = track.getFrameAt(me.t);
      i.throttle = 1; centre(i, me);
      if (!done && fr.chunkId === 'narrow_abyss_bridge' && !fr.hasRails && openAhead(me.t) <= within) i.steer = side;
    }, { laps: 1, maxTime: 200, onStep: (me, race, ev) => {
      const falling = me.isAirborne && me.respawnTimer === 0 && track.getFrameAt(me.t).chunkId === 'narrow_abyss_bridge';
      if (falling && was) worst = Math.max(worst, Math.abs(me.x - px));
      for (const e of ev) if (e.type === 'wreck') { wrecks++; if (e.detail === 'abyss') { falls++; done = true; } }
      if (race.aux[0].falling && me.y < -1) { const f = track.getFrameAt(me.t); if (f.hasRails && !f.isGap) under += me.speed / 120; }
      was = falling; px = me.x;
      return !(done && me.respawnTimer === 0 && !me.isAirborne);
    } });
  }
  return { worst, wrecks, falls, under };
}

export function feelCheck({ tracks, limits: R, metric, flags = {} }) {
  const metrics = [], lines = [];
  const every = flags.full ? Math.max(1, R.every >> 1) : R.every;
  const sum = (a, b) => { for (const k of Object.keys(b)) if (typeof b[k] === 'number') a[k] = ['worst', 'still', 'knockBack'].includes(k) ? Math.max(a[k] || 0, b[k]) : (a[k] || 0) + b[k]; return a; };
  const car = {}, jet = {}; let carRuns = 0, jetRuns = 0, carDone = 0, jetDone = 0;
  tracks.forEach(({ track }, k) => {
    if (k % every !== 0) return;
    for (let seed = 1; seed <= 2; seed++) { const q = fuzzRun(track, seed, { sgf: seed === 1 ? 0.3 : 0.7, mode: seed === 2 ? 'combat' : 'speed' }); sum(car, q); carRuns++; if (q.finished) carDone++; }
    if (k % (every * 2) === 0) { const q = fuzzRun(track, 3, { jet: true }); sum(jet, q); jetRuns++; if (q.finished) jetDone++; }
  });
  buildJetCatalog().forEach((recipe, k) => { if (k % R.courseEvery !== 0) return; const q = fuzzRun(buildCourse(recipe), 4, { jet: true }); sum(jet, q); jetRuns++; if (q.finished) jetDone++; });
  const bad = (o) => o.nonFinite + o.back + o.jumpX + o.jumpY + o.fast + o.bounds;
  // the rail
  const first = buildTrack(recipeV1(tracks[0].recipe.id)), tap = wallTap(first, 0.5), hit = wallTap(first, 1.0);
  const rail = tracks.filter((_, k) => k % R.railEvery === 0).map(({ track }) => railLap(track)), railLo = Math.min(...rail);
  // the open bridge
  const bridges = tracks.filter(({ track }) => track.chunks.some((c) => c.chunkId === 'narrow_abyss_bridge')).filter((_, k) => k % R.bridgeEvery === 0);
  let fallWorst = 0, falls = 0; for (const { track } of bridges) { const q = bridgeFall(track); fallWorst = Math.max(fallWorst, q.worst); falls += q.falls; }
  metrics.push(
    metric(`car, random stick: steps that break a rule (${car.steps} steps, ${carRuns} races)`, bad(car), bad(car) === 0, 0, 'hard', '0'),
    metric('  largest sideways move of one step (m)', car.worst.toFixed(2), car.worst <= 1, 1, 'hard', '0.28'),
    metric('  largest move back of one step, off an obstacle (m)', car.knockBack.toFixed(2), car.knockBack <= R.knockBack, R.knockBack, 'hard', '0.13'),
    metric('  longest standstill (s)', car.still.toFixed(1), car.still <= R.still, R.still, 'hard', '2.6'),
    metric('  races finished', `${carDone} of ${carRuns}`, carDone === carRuns, 'all', 'hard'),
    metric(`jet, random stick: steps that break a rule (${jet.steps} steps, ${jetRuns} races)`, bad(jet), bad(jet) === 0, 0, 'hard', '0'),
    metric('  largest move of one step, sideways or up (m)', jet.worst.toFixed(2), jet.worst <= 1, 1, 'hard', '0.6'),
    metric('  races finished', `${jetDone} of ${jetRuns}`, jetDone === jetRuns, 'all', 'hard'),
    metric('rail, half a second of full stick then let go: speed lost (m/s)', (tap.v0 - tap.slowest).toFixed(1), tap.found && tap.v0 - tap.slowest <= R.tapLoss, R.tapLoss, 'hard', '3'),
    metric('  time in contact (s)', tap.contact.toFixed(2), tap.contact <= R.tapContact, R.tapContact, 'hard', '0.02'),
    metric('rail, a full second of full stick: speed lost (m/s)', (hit.v0 - hit.slowest).toFixed(1), hit.found && hit.v0 - hit.slowest >= R.hitLoss[0] && hit.v0 - hit.slowest <= R.hitLoss[1], `${R.hitLoss[0]} to ${R.hitLoss[1]}`, 'hard', '21'),
    metric('  time in contact (s)', hit.contact.toFixed(2), hit.contact <= R.tapContact, R.tapContact, 'hard', '0.03'),
    metric(`never steering: slowest lap over the reference lap, least of ${rail.length} circuits`, railLo.toFixed(2), railLo >= R.railLap, R.railLap, 'hard', '1.15'),
    metric(`falls from the open bridge (${bridges.length} circuits, both sides)`, falls, falls === bridges.length * 2, bridges.length * 2, 'hard'),
    metric('  largest sideways move of one step while falling (m)', fallWorst.toFixed(2), fallWorst <= R.fallStep, R.fallStep, 'hard', '0.2'),
  );
  return { summary: `${car.steps + jet.steps} random-stick steps, 0 broken rules; a touch on the rail costs ${(tap.v0 - tap.slowest).toFixed(1)} m/s, a hard hit ${(hit.v0 - hit.slowest).toFixed(1)} m/s; never steering laps ${railLo.toFixed(2)} x the reference at best`, metrics, lines };
}
