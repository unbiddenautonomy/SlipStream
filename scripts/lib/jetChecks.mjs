// scripts/lib/jetChecks.mjs — the Stage 4 validation check (Stage 4 prompt section 9.3).
//
//   jetsCheck   every run: the 30 jet courses against their fixture, the flight corridor and the ring and hazard plan
//               of all 150 courses, flights with the stick held against the envelope assist, and all-AI jet races on
//               the car circuits and on the jet courses in both modes.
// It takes { tracks, limits, metric, print, flags } from validate.mjs (the built car catalog, LIMITS.jets, the metric
// helper, the fingerprint helper and the flags) and returns { summary, metrics, lines } like every other check.
import fs from 'node:fs';
import { AERIAL_KINDS, FIXED_DT, createInputState, createJetSpec, createRaceConfig } from '../../src/contracts.js';
import { TUNING } from '../../src/engine/tuning.js';
import { hashStep } from '../../src/engine/prng.js';
import { MIN_SPACING, O, padHash, obstacleHash, validateFairness } from '../../src/engine/obstacles.js';
import { prepTrack } from '../../src/engine/carPhysics.js';
import { prepJet } from '../../src/engine/jetPhysics.js';
import { planJetElements, validateJetElements } from '../../src/engine/jetPacing.js';
import { createRace } from '../../src/engine/race.js';
import { JC, buildJetCatalog, buildJetCourse } from '../../src/tracks/jetCourses.js';
import { THEME_DEFS } from '../../src/themes/themeManager.js';
import { runRace, sumRaces } from './raceHarness.mjs';
import { measureCorridorScenery } from './artMeasure.mjs';

const J = TUNING.jet;
export const JET_GOLDEN_PATH = new URL('../golden/jetCourses.v1.json', import.meta.url);
const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const inBand = (v, [lo, hi]) => v >= lo && v <= hi;

/** A track prepared the way createRace prepares it for a jet race whose spacing floor is `floor`. */
function prepared(track, floor = MIN_SPACING) {
  const tk = prepTrack(track, floor);
  prepJet(tk);
  return tk;
}

/** One number for a plan of gates, rings and hazards. */
export function elementHash(el, N) {
  let h = 0x811c9dc5;
  for (const g of el.gates) { h = hashStep(h, g.i); h = hashStep(h, Math.round(g.x * 1000)); h = hashStep(h, Math.round(g.y * 1000)); }
  for (const r of el.rings) { h = hashStep(h, Math.round(r.t * N)); h = hashStep(h, Math.round(r.x * 1000)); h = hashStep(h, Math.round(r.y * 1000)); }
  for (const z of el.hazards) {
    h = hashStep(h, Math.round(z.t * N)); h = hashStep(h, AERIAL_KINDS.indexOf(z.kind)); h = hashStep(h, z.lane + 1);
    h = hashStep(h, Math.round(z.y * 1000)); h = hashStep(h, Math.round(z.phaseOffset * 16));
  }
  return h >>> 0;
}

/** The fixture row of one built jet course (scripts/golden/jetCourses.v1.json). */
export function jetGoldenRow(recipe, tr) {
  const tk = prepared(tr), el = planJetElements(tr, tk.rows, tk.jet);
  return {
    id: recipe.id, name: recipe.name, themeId: recipe.themeId, tier: recipe.tier, seed: recipe.seed, chunkSequence: recipe.chunkSequence,
    attempt: tr.attempt, length: Math.round(tr.length * 100) / 100, geometryHash: tr.geometryHash, attrHash: tr.attrHash,
    padHash: padHash(tr.pads), obstacleHash: obstacleHash(tr.obstacles), exactHash: tr.exactHash,
    rings: el.rings.length, hazards: el.hazards.length, elementHash: elementHash(el, tr.frames.length),
  };
}

/** `node scripts/lib/jetChecks.mjs --write` rewrites the fixture. Do it only in a commit whose purpose is to change the jet courses. */
export function writeJetGolden() {
  const rows = buildJetCatalog().map((recipe) => {
    const tr = buildJetCourse(recipe);
    if (tr.error) throw new Error(`jet golden: ${recipe.id} does not build: ${JSON.stringify(tr.reasons)}`);
    return jetGoldenRow(recipe, tr);
  });
  fs.writeFileSync(JET_GOLDEN_PATH, JSON.stringify({ v: 1, masterSeed: JC.MASTER_SEED, courses: rows }, null, 1) + '\n');
  return rows.length;
}

/** The corridor arrays of a prepared track against the Stage 4 rules. Returns the number of frames that break one. */
function corridorFaults(tk, acc) {
  const f = tk.track.frames, N = tk.N, jt = tk.jet;
  let bad = 0;
  for (let i = 0; i < N; i++) {
    const fr = f[i], xs = jt.xs[i], yh = jt.yh[i], p = (i + N - 1) % N;
    if (!(xs > 0 && yh > J.Y_MIN) || xs > J.X_RATIO * fr.width + 1e-9 || yh > J.Y_MAX + 1e-9) { bad++; continue; }
    if (!jt.tube[i]) {
      const den = 1 - Math.abs(fr.curveLat) * xs - Math.max(0, fr.curveVert) * yh;
      if (den < acc.denMin) acc.denMin = den;
      if (den < J.DEN_SOFT - 1e-9 && (yh > J.CEIL_MIN + 1e-9 || xs > J.XS_MIN + 1e-9)) bad++;
    }
    acc.stepX = Math.max(acc.stepX, Math.abs(xs - jt.xs[p]) / tk.ds);
    acc.stepY = Math.max(acc.stepY, Math.abs(yh - jt.yh[p]) / tk.ds);
    if (yh < acc.yhMin) acc.yhMin = yh;
    if (xs < acc.xsMin) acc.xsMin = xs;
  }
  return bad;
}

/**
 * One solo flight of `seconds` with the pitch stick held at `pitch` (+1 nose up, -1 nose down) and the envelope
 * assist on. The jet is kept on the centre line (x = 0, heading along the track) so that only the vertical law is on
 * trial. Returns { left: boundary entries, wrecks: corridor or gap wrecks }.
 */
function heldStick(track, pitch, seconds) {
  const race = createRace(track, createRaceConfig({ laps: 9, aiCount: 0, raceSeed: 1, ghostEnabled: false, playerSpec: createJetSpec() }), {});
  const input = createInputState(), me = race.racers[0], aux = race.aux[0];
  let left = 0, wrecks = 0;
  const onEvent = (e) => {
    if (e.type === 'boundary' && e.value === 1) left++;
    else if (e.type === 'wreck' && (e.detail === 'corridor' || e.detail === 'gap')) wrecks++;
  };
  for (let n = Math.round(seconds / FIXED_DT); n > 0 && !race.results; n--) {
    input.pitch = race.phase === 'racing' ? pitch : 0;
    me.x = 0; aux.psiV = 0;
    race.step(input);
    race.drainEvents(onEvent);
  }
  return { left, wrecks };
}

function raceSet(list, mode, limits, lines, verbose) {
  const stats = [];
  let print = 0x811c9dc5;
  for (const { recipe, track } of list) {
    const st = runRace(track, { mode, laps: limits.laps, aiCount: limits.aiCount, aiSkill: limits.aiSkill, raceSeed: limits.raceSeed, playerSpec: createJetSpec() });
    st.race = null;
    stats.push(st); print = hashStep(print, st.hash);
    if (st.unfinished) lines.push(`${recipe.id} (${mode}): ${st.unfinished} jets did not finish`);
    for (const v of st.violations) lines.push(v);
    if (verbose) lines.push(`${recipe.id} (${mode}): winner lap ${st.winnerLap === null ? '-' : st.winnerLap.toFixed(2)} s, outside ${st.wall.toFixed(2)} s, top ${st.vMax.toFixed(1)} m/s`);
  }
  const t = sumRaces(stats);
  t.print = print >>> 0; t.jl = Math.max(1, t.carLaps || 0); t.lap = mean(t.winnerLaps);
  const c = (k) => t.counts[k] || 0;
  t.corridor = c('wreck:corridor'); t.gap = c('wreck:gap'); t.ringsTaken = c('ring') + c('ring:line'); t.deflects = c('deflect:PLASMA_BOLT') + c('deflect:SEEKER_MISSILE');
  t.rolls = Object.entries(t.counts).reduce((a, [k, v]) => a + (k === 'barrel_roll' ? v : 0), 0) / 2;
  t.aerial = AERIAL_KINDS.reduce((a, k) => a + c('hit:' + k), 0);
  t.seekerFired = t.fired.SEEKER_MISSILE || 0; t.seekerHits = c('hit:SEEKER_MISSILE');
  return t;
}

export function jetsCheck({ tracks, limits: R, metric, print, flags }) {
  const lines = [];
  // 1. the jet courses against their fixture
  const golden = JSON.parse(fs.readFileSync(JET_GOLDEN_PATH, 'utf8'));
  const byId = new Map(golden.courses.map((c) => [c.id, c]));
  const jetTracks = [];
  let match = 0, fair = 0, worstAttempt = 0, steepest = 0;
  const lengths = [];
  for (const recipe of buildJetCatalog()) {
    const tr = buildJetCourse(recipe), want = byId.get(recipe.id);
    if (tr.error || !want) { lines.push(`MISSING/FAILED ${recipe.id}`); continue; }
    jetTracks.push({ recipe, track: tr });
    const got = jetGoldenRow(recipe, tr);
    let bad = null;
    for (const k of Object.keys(got)) if (String(got[k]) !== String(want[k])) { bad = `${k} expected ${want[k]} got ${got[k]}`; break; }
    if (bad) lines.push(`MISMATCH ${recipe.id} ${bad}`); else match++;
    for (const m of validateFairness(tr)) { fair++; lines.push(`FAIRNESS ${recipe.id} ${m}`); }
    worstAttempt = Math.max(worstAttempt, tr.attempt + 1); lengths.push(tr.length);
    for (const fr of tr.frames) steepest = Math.max(steepest, Math.abs(Math.asin(Math.max(-1, Math.min(1, fr.tangent.y)))));
  }

  // 2. corridor and element plan of all 150 courses, at every spacing floor of the speed classes
  const all = [...tracks.filter((e) => !e.track.error), ...jetTracks];
  const acc = { denMin: Infinity, stepX: 0, stepY: 0, yhMin: Infinity, xsMin: Infinity };
  let corridorBad = 0, planBad = 0, ringsAll = 0, hazardsAll = 0, ringless = 0, plans = 0;
  const scen = { before: 0, after: 0, instances: 0, worst: 0, worstId: '', byTheme: {} };
  for (const { recipe, track } of all) {
    const tk0 = prepared(track);
    corridorBad += corridorFaults(tk0, acc);
    // scenery, landmarks and boards inside the corridor, before and after the draw rule (8.5)
    const sm = measureCorridorScenery(track, THEME_DEFS[recipe.themeId], tk0.jet);
    scen.before += sm.before; scen.after += sm.after; scen.instances += sm.instances;
    scen.byTheme[recipe.themeId] = (scen.byTheme[recipe.themeId] || 0) + sm.before;
    if (sm.before > scen.worst) { scen.worst = sm.before; scen.worstId = recipe.id; }
    if (sm.after) lines.push(`SCENERY ${recipe.id}: ${sm.after} instances still drawn inside the corridor`);
    for (const scale of R.scales) {
      const floor = Math.max(MIN_SPACING, O.REACTION_TIME * scale * createJetSpec().topSpeed);
      const tk = prepared(track, floor);
      const el = planJetElements(track, tk.rows, tk.jet, floor);
      const again = planJetElements(track, tk.rows, tk.jet, floor);
      const problems = validateJetElements(track, tk.jet, el, floor);
      if (elementHash(el, tk.N) !== elementHash(again, tk.N)) problems.push('the plan is not the same twice');
      plans++; planBad += problems.length;
      for (const p of problems.slice(0, 3)) lines.push(`PLAN ${recipe.id} x${scale}: ${p}`);
      if (scale === 1) { ringsAll += el.rings.length; hazardsAll += el.hazards.length; if (el.rings.length < R.ringsMin) { ringless++; lines.push(`RINGS ${recipe.id}: ${el.rings.length}`); } }
    }
  }

  // 3. the stick held up and held down, assist on
  const sample = (list, every) => list.filter((_, k) => flags.full || k % every === 0);
  const carSample = sample(tracks.filter((e) => !e.track.error), R.sampleEvery);
  let flights = 0, left = 0, stickWrecks = 0;
  for (const { recipe, track } of [...carSample, ...jetTracks]) for (const pitch of [1, -1]) {
    const r = heldStick(track, pitch, R.stickSeconds);
    flights++; left += r.left; stickWrecks += r.wrecks;
    if (r.left || r.wrecks) lines.push(`STICK ${recipe.id} pitch ${pitch}: left the corridor ${r.left} times, ${r.wrecks} wrecks`);
  }

  // 4. races
  const cs = raceSet(carSample, 'speed', R, lines, flags.verbose), cc = raceSet(carSample, 'combat', R, lines, flags.verbose);
  const js = raceSet(jetTracks, 'speed', R, lines, flags.verbose), jc = raceSet(jetTracks, 'combat', R, lines, flags.verbose);
  const sets = [cs, cc, js, jc], sum = (k) => sets.reduce((a, t) => a + (t[k] || 0), 0);
  const viol = sets.reduce((a, t) => a + t.violations.length, 0), jl = sum('jl');
  const comparable = !flags.full;
  const outside = sum('wall') / jl, aerialPct = (100 * sum('aerial')) / Math.max(1, (hazardsAll / all.length) * jl);
  const deflectPct = (100 * (cc.deflects + jc.deflects)) / Math.max(1, cc.seekerFired + jc.seekerFired + (cc.fired.PLASMA_BOLT || 0) + (jc.fired.PLASMA_BOLT || 0));

  return {
    summary: `${match} of ${golden.courses.length} jet courses match; ${plans} plans on ${all.length} courses, ${planBad} faults; ${flights} held-stick flights, ${left} left the corridor; ` +
      `${carSample.length} circuits: lap ${cs.lap.toFixed(2)} s, ${cs.unfinished + cc.unfinished} unfinished; ${jetTracks.length} jet courses: lap ${js.lap.toFixed(2)} s, ${js.unfinished + jc.unfinished} unfinished`,
    metrics: [
      metric('jet courses matching the fixture', match, match === R.courses, `${R.courses} of ${R.courses}`, 'hard', '30'),
      metric('validateFairness violations on the jet courses', fair, fair === 0, 0, 'hard', '0'),
      metric('  worst attempts of a jet course', worstAttempt, worstAttempt <= JC.MAX_ATTEMPTS, `<= ${JC.MAX_ATTEMPTS}`, 'report', '23'),
      metric('  jet course lengths (m)', `${Math.round(Math.min(...lengths))} to ${Math.round(Math.max(...lengths))}`, true, '', 'report', '4724 to 7992'),
      metric('  steepest pitch on a jet course (deg)', (steepest * 180) / Math.PI, steepest <= JC.MAX_PITCH + 1e-9, `<= ${Math.round((JC.MAX_PITCH * 180) / Math.PI)}`, 'hard', '76.2'),
      metric(`corridor frames that break a rule (${all.length} courses)`, corridorBad, corridorBad === 0, 0, 'hard', '0'),
      metric('  least 1 - |kL| xs - max(0, kV) yh outside tubes', acc.denMin, true, `>= ${J.DEN_SOFT} unless at both floors`, 'report'),
      metric('  lowest ceiling and narrowest half width (m)', `${acc.yhMin.toFixed(2)}, ${acc.xsMin.toFixed(2)}`, true, '', 'report'),
      metric('  steepest corridor slope, side and ceiling (m per m)', `${acc.stepX.toFixed(3)}, ${acc.stepY.toFixed(3)}`, acc.stepX <= J.FLARE_X + 1e-6 && acc.stepY <= J.FLARE_Y + 1e-6, `<= ${J.FLARE_X}, ${J.FLARE_Y}`, 'hard'),
      metric(`scenery, landmark and board instances drawn inside the corridor after the rule (${all.length} courses)`, scen.after, scen.after === 0, 0, 'hard', '0'),
      metric(`  hidden by the rule, total of ${scen.instances} (by theme: ${Object.entries(scen.byTheme).map(([k, v]) => `${k} ${v}`).join(', ')})`, scen.before, true, '', 'report'),
      metric(`  most hidden on one course (${scen.worstId})`, scen.worst, true, '', 'report'),
      metric(`ring and hazard plan faults (${plans} plans)`, planBad, planBad === 0, 0, 'hard', '0'),
      metric(`courses with fewer than ${R.ringsMin} rings`, ringless, ringless === 0, 0, 'hard', '0'),
      metric('  rings and aerial hazards per course, mean', `${(ringsAll / all.length).toFixed(1)}, ${(hazardsAll / all.length).toFixed(1)}`, true, '', 'report'),
      metric(`held-stick flights that left the corridor (of ${flights})`, left, left === 0, 0, 'hard', '0'),
      metric('  corridor or gap wrecks in those flights', stickWrecks, stickWrecks === 0, 0, 'hard', '0'),
      metric('invariant violations in the jet races', viol, viol === 0, 0, 'hard', '0'),
      metric(`jets that did not finish (of ${sets.reduce((a, t) => a + t.races, 0) * (1 + R.aiCount)})`, sum('unfinished'), sum('unfinished') === 0, 0, 'hard', '0'),
      print('physics fingerprint, circuits, Speed', cs.print, 'jetSpeed', comparable),
      print('physics fingerprint, circuits, Combat', cc.print, 'jetCombat', comparable),
      print('physics fingerprint, jet courses, Speed', js.print, 'jetCourseSpeed', true),
      print('physics fingerprint, jet courses, Combat', jc.print, 'jetCourseCombat', true),
      metric('corridor and gap wrecks of rivals', sum('corridor') + sum('gap'), sum('corridor') + sum('gap') <= R.corridorWrecks, `<= ${R.corridorWrecks}`, 'soft'),
      metric('time outside the soft corridor per jet-lap (s)', outside, outside <= R.outsidePerLap, `<= ${R.outsidePerLap}`, 'soft'),
      metric('bumps per jet-lap', sum('bumps') / jl, sum('bumps') / jl <= R.bumpsPerLap, `<= ${R.bumpsPerLap}`, 'soft'),
      metric('obstacle and aerial hazard hits per jet-lap', sum('obstacleHits') / jl + sum('aerial') / jl, sum('obstacleHits') / jl + sum('aerial') / jl <= R.hitsPerLap, `<= ${R.hitsPerLap}`, 'soft'),
      metric('  aerial hazard hits (% of hazard crossings, estimate)', aerialPct, true, '', 'report'),
      metric('rings taken per jet-lap', sum('ringsTaken') / jl, sum('ringsTaken') / jl >= R.ringsPerLap, `>= ${R.ringsPerLap}`, 'soft'),
      metric("winner's mean lap on the circuits, Speed (s)", cs.lap, inBand(cs.lap, R.lapCircuits), R.lapCircuits.join(' to '), 'soft'),
      metric("winner's mean lap on the jet courses, Speed (s)", js.lap, inBand(js.lap, R.lapCourses), R.lapCourses.join(' to '), 'soft'),
      metric('highest speed (m/s)', Math.max(...sets.map((t) => t.vMax)), Math.max(...sets.map((t) => t.vMax)) <= R.vMax, `<= ${R.vMax}`, 'soft'),
      metric('barrel rolls per jet-lap, Combat', (cc.rolls + jc.rolls) / (cc.jl + jc.jl), true, '', 'report'),
      metric('bolts and seekers deflected by a roll (% of those fired)', deflectPct, inBand(deflectPct, R.deflectPct), R.deflectPct.join(' to '), 'soft'),
      metric('seeker hits (% of seekers fired)', (100 * (cc.seekerHits + jc.seekerHits)) / Math.max(1, cc.seekerFired + jc.seekerFired), true, '', 'report'),
      metric('Limp entries per jet-lap, Combat', (cc.limps + jc.limps) / (cc.jl + jc.jl), true, '', 'report'),
      metric('milliseconds per step (8 jets)', sum('ms') / sum('steps'), true, '', 'report', '< 0.25 on a laptop'),
    ],
    lines,
  };
}

if (process.argv.includes('--write') && process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('scripts/lib/jetChecks.mjs')) {
  console.log(`wrote ${writeJetGolden()} jet courses to scripts/golden/jetCourses.v1.json`);
}
