// scripts/lib/garageChecks.mjs — the Stage 3 validation checks (Stage 3 prompt section 8.3).
//
//   garageCheck    every run: the part table, the rivals' builds and a lap of every build on a few tracks
//   balanceCheck   --balance: a time trial of every build on every third catalog track and mixed-build pack races.
//                  Run it whenever a number of the part table, a spec range or a tuning constant changes.
// Both take { tracks, limits, metric } from validate.mjs (the built catalog, their entry of LIMITS, the metric helper)
// and return { summary, metrics, lines } like every other check.
import { createVehicleSpec, validateVehicleSpec, VEHICLE_SPEC_RANGES, VEHICLE_SPEC_OPTIONAL_RANGES } from '../../src/contracts.js';
import { runLap } from '../../src/engine/lapSim.js';
import { SLOTS, PART_IDS, DEFAULT_PARTS, partsOf, resolveSpec, allBuilds, fastestTopSpeed, fits } from '../../src/garage/carParts.js';
import { DEFAULT_LOADOUT, LIVERY_IDS, rivalLoadouts, sanitizeLoadout } from '../../src/garage/loadouts.js';
import { STATS, deriveStats, statRanges } from '../../src/garage/garageStats.js';
import { runRace, runTimeTrial } from './raceHarness.mjs';

const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const nameOf = (parts) => SLOTS.map((s) => parts[s]).join(' + ');
const keyOf = (parts) => SLOTS.map((s) => parts[s]).join('|');
const RANGES = { ...VEHICLE_SPEC_RANGES, ...VEHICLE_SPEC_OPTIONAL_RANGES };

/** Lap-time change in percent of every build against the bare default car, per track: rows[build][track]. */
function lapTable(tracks, time) {
  const base = createVehicleSpec(), builds = allBuilds(), rows = builds.map(() => []), fail = [];
  let falls = 0, wall = 0;
  for (const { recipe, track } of tracks) {
    const ref = time(track, base);
    if (!ref.ok) fail.push(`${recipe.id}: the default car did not finish`);
    builds.forEach((parts, i) => {
      const r = time(track, resolveSpec(parts, base));
      if (!r.ok) fail.push(`${recipe.id}: ${nameOf(parts)} did not finish`);
      falls += r.falls; wall += r.wall;
      rows[i].push(100 * (r.lap / ref.lap - 1));
    });
  }
  const m = rows.map(mean), order = m.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const marginal = {};
  for (const id of PART_IDS) marginal[id] = mean(builds.map((b, i) => (Object.values(b).includes(id) ? m[i] : null)).filter((v) => v !== null));
  const slotGap = {};
  for (const slot of SLOTS) { const v = partsOf(slot).map((id) => marginal[id]); slotGap[slot] = Math.max(...v) - Math.min(...v); }
  return { builds, m, order, marginal, slotGap, fail, falls, wall, spread: order[order.length - 1][0] - order[0][0] };
}

// ---------------------------------------------------------------------------------------------------------------
// garage: the part table and the rivals' builds (pure), then one solver lap of every build on a few tracks
// ---------------------------------------------------------------------------------------------------------------
export function garageCheck({ tracks, limits: R, metric }) {
  const base = createVehicleSpec(), builds = allBuilds(), lines = [];
  let invalid = 0, onLimit = 0;
  for (const parts of builds) {
    const s = resolveSpec(parts, base), bad = validateVehicleSpec(s);
    if (bad.length || s.type !== base.type) { invalid++; lines.push(`${nameOf(parts)}: ${bad.join('; ')}`); }
    for (const k of Object.keys(RANGES)) if (!(s[k] > RANGES[k][0] && s[k] < RANGES[k][1])) { onLimit++; lines.push(`${nameOf(parts)}: ${k} = ${s[k]} sits on its range limit`); }
  }
  const stock = resolveSpec({}, base), stockSame = Object.keys(base).every((k) => stock[k] === base[k]) && Object.keys(stock).length === Object.keys(base).length;
  const ranges = statRanges(base);
  let flatStats = 0;
  for (const st of STATS) { const [lo, hi] = ranges[st.id]; if (!(Number.isFinite(lo) && Number.isFinite(hi) && hi > lo)) { flatStats++; lines.push(`stat ${st.id}: range ${lo} to ${hi}`); } }
  const defStats = deriveStats(resolveSpec(DEFAULT_PARTS, base));

  // rivals: R.rivalRaces races, the player's build walking through every build
  // A grid deals every chassis in turn, so each is on its fair share of the seven cars, rounded down or up. The other
  // slots are dealt the same way and then follow the chassis (a car that takes only its own part), so they are counted
  // over all the grids: no part may be missing from the rivals' hands.
  const chassisIds = partsOf('chassis'), shareLo = Math.floor(7 / chassisIds.length), shareHi = Math.ceil(7 / chassisIds.length), dealt = {};
  let repeat = 0, dupBuild = 0, copyOfPlayer = 0, dupPaint = 0, badCount = 0, badIds = 0, misfit = 0;
  for (let n = 0; n < R.rivalRaces; n++) {
    const player = { ...DEFAULT_LOADOUT, parts: builds[n % builds.length], liveryId: LIVERY_IDS[n % LIVERY_IDS.length] };
    const args = { seed: (0x51c0ffee + 7919 * n) >>> 0, raceSeed: n % 17, player };
    const a = rivalLoadouts(args), b = rivalLoadouts(args);
    if (JSON.stringify(a) !== JSON.stringify(b)) repeat++;
    const keys = a.map((l) => keyOf(l.parts));
    if (new Set(keys).size !== keys.length) dupBuild++;
    if (keys.includes(keyOf(player.parts))) copyOfPlayer++;
    if (new Set([player.liveryId, ...a.map((l) => l.liveryId)]).size !== a.length + 1) dupPaint++;
    const count = {}; for (const l of a) for (const s of SLOTS) { count[l.parts[s]] = (count[l.parts[s]] || 0) + 1; dealt[l.parts[s]] = (dealt[l.parts[s]] || 0) + 1; }
    if (chassisIds.some((id) => !(count[id] >= shareLo && count[id] <= shareHi))) badCount++;
    if (a.some((l) => SLOTS.some((s) => !fits(l.parts.chassis, l.parts[s])))) misfit++;
    if (a.some((l) => JSON.stringify(sanitizeLoadout(l)) !== JSON.stringify(l))) badIds++;
  }

  // one solver lap (no game layer) of every build on a few tracks: every build must be drivable by the rivals' controller
  const sample = R.lapTracks.map((k) => tracks[k]).filter((t) => t && !t.track.error);
  const T = lapTable(sample, (track, spec) => { const r = runLap(track, { pace: R.pace, spec }); return { ok: r.finished && !r.timeout && !r.nonFinite, lap: r.lapTime, falls: r.falls, wall: r.wall }; });
  for (const f of T.fail) lines.push(f);
  lines.push(`fastest ${T.order[0][0].toFixed(2)}% ${nameOf(T.builds[T.order[0][1]])}; slowest ${T.order[T.order.length - 1][0].toFixed(2)}% ${nameOf(T.builds[T.order[T.order.length - 1][1]])}`);
  const top = fastestTopSpeed(base);
  return {
    summary: `${builds.length} builds valid, fastest top speed ${top.toFixed(2)} m/s; ${R.rivalRaces} rival grids; ${builds.length * sample.length} laps on ${sample.length} tracks, spread ${T.spread.toFixed(2)}%`,
    metrics: [
      metric('builds', builds.length, builds.length === R.builds, R.builds, 'hard'),
      metric('builds that resolve to an invalid spec', invalid, invalid === 0, 0, 'hard'),
      metric('spec fields on a range limit (a clamp hides a part)', onLimit, onLimit === 0, 0, 'hard'),
      metric('the contract stock loadout resolves to the base spec', stockSame, stockSame, true, 'hard'),
      metric('stats whose best and worst build are equal', flatStats, flatStats === 0, 0, 'hard'),
      metric('fastest top speed of any build (m/s)', top, Math.abs(top - R.topSpeed) < 1e-9, R.topSpeed, 'soft', 'designTopSpeed'),
      metric('default build: top speed (km/h), grip (g)', `${defStats.topSpeed.toFixed(1)}, ${defStats.grip.toFixed(3)}`, true, '', 'report', '361.8, 3.124'),
      metric(`rival grids that differ on a second call (of ${R.rivalRaces})`, repeat, repeat === 0, 0, 'hard'),
      metric('rival grids with two equal builds', dupBuild, dupBuild === 0, 0, 'hard'),
      metric("rival grids with a copy of the player's build", copyOfPlayer, copyOfPlayer === 0, 0, 'hard'),
      metric('grids with a paint colour used twice', dupPaint, dupPaint === 0, 0, 'hard'),
      metric(`rival grids where a chassis appears under ${shareLo} or over ${shareHi} times (of seven cars)`, badCount, badCount === 0, 0, 'hard'),
      metric('rival grids with a part that does not fit its car', misfit, misfit === 0, 0, 'hard'),
      metric(`rarest part in the rivals' hands (share of ${7 * R.rivalRaces} cars, %)`, 100 * Math.min(...PART_IDS.map((id) => dealt[id] || 0)) / (7 * R.rivalRaces), PART_IDS.every((id) => dealt[id] > 0), '> 0', 'hard'),
      metric('rival builds that sanitizeLoadout would change', badIds, badIds === 0, 0, 'hard'),
      metric(`laps that did not finish (of ${builds.length * sample.length})`, T.fail.length, T.fail.length === 0, 0, 'hard', '0'),
      metric('falls in those laps', T.falls, T.falls <= R.falls, `<= ${R.falls}`, 'soft', '0'),
      metric('wall contact in those laps (s)', T.wall, T.wall <= R.wallSeconds, `<= ${R.wallSeconds}`, 'soft', R.ref.wall),
      metric('lap-time spread of the builds (%)', T.spread, T.spread <= R.spreadMax, `<= ${R.spreadMax}`, 'soft', R.ref.spread),
    ],
    lines,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// balance (--balance): time trials with the whole game layer, then pack races with the game's own rival builds
// ---------------------------------------------------------------------------------------------------------------
export function balanceCheck({ tracks, limits: R, metric }) {
  const lines = [], sample = tracks.filter((t, k) => k % R.trackEvery === 0 && !t.track.error);
  const T = lapTable(sample, (track, spec) => { const r = runTimeTrial(track, spec, { laps: R.trialLaps }); return { ok: r.finished, lap: r.lapTime, falls: r.falls, wall: r.wall }; });
  for (const f of T.fail) lines.push(f);
  T.order.forEach(([v, i], n) => { if (n < 5 || n >= T.order.length - 5) lines.push(`time trial ${String(n + 1).padStart(2)}: ${v.toFixed(2)}% ${nameOf(T.builds[i])}`); });
  for (const slot of SLOTS) lines.push(`time trial, ${slot}: ` + partsOf(slot).map((id) => `${id} ${T.marginal[id].toFixed(2)}%`).join(', '));

  // pack races: the player's build walks through the catalog of builds, the rivals get the game's own draw
  const base = createVehicleSpec(), builds = T.builds, top = fastestTopSpeed(base);
  const tally = {}; for (const id of PART_IDS) tally[id] = { n: 0, place: 0, wins: 0, od: 0 };
  let races = 0, unfinished = 0, violations = 0;
  sample.forEach(({ track }, k) => {
    for (let r = 0; r < R.packSeeds; r++) {
      const raceSeed = R.packSeed + r, player = { ...DEFAULT_LOADOUT, parts: builds[(21 * k + 13 * r) % builds.length] };
      const rivals = rivalLoadouts({ seed: track.recipe.seed, raceSeed, player }), loadouts = [player, ...rivals];
      const st = runRace(track, { mode: R.packMode, laps: R.packLaps, aiCount: 7, aiSkill: R.packSkill, raceSeed, loadouts, designTopSpeed: top,
        playerSpec: resolveSpec(player.parts, base), rivalSpecs: rivals.map((l) => resolveSpec(l.parts, base)) });
      races++; unfinished += st.unfinished; violations += st.violations.length;
      for (const v of st.violations.slice(0, 3)) lines.push(v);
      loadouts.forEach((l, id) => { for (const slot of SLOTS) { const t = tally[l.parts[slot]]; t.n++; t.place += st.ranks[id]; if (st.ranks[id] === 1) t.wins++; t.od += st.overdriveBy[id]; } });
    }
  });
  const place = (id) => tally[id].place / Math.max(1, tally[id].n);
  for (const slot of SLOTS) lines.push(`pack, ${slot}: ` + partsOf(slot).map((id) => `${id} place ${place(id).toFixed(2)}, wins ${(100 * tally[id].wins / races).toFixed(0)}%, Overdrive ${(tally[id].od / Math.max(1, tally[id].n)).toFixed(1)} s`).join('; '));
  const places = PART_IDS.map(place), worstGap = Math.max(...SLOTS.map((s) => T.slotGap[s]));
  const inBand = (v, [lo, hi]) => v >= lo && v <= hi;
  return {
    summary: `${builds.length} builds on ${sample.length} tracks: fastest ${T.order[0][0].toFixed(2)}%, slowest ${T.order[T.order.length - 1][0].toFixed(2)}%, spread ${T.spread.toFixed(2)}%; ${races} pack races, mean place per part ${Math.min(...places).toFixed(2)} to ${Math.max(...places).toFixed(2)}`,
    metrics: [
      metric(`time trials that did not finish (of ${builds.length * sample.length})`, T.fail.length, T.fail.length === 0, 0, 'hard', '0'),
      metric('falls in the time trials', T.falls, T.falls <= R.falls, `<= ${R.falls}`, 'soft', '0'),
      metric('wall contact in the time trials (s)', T.wall, T.wall <= R.wallSeconds, `<= ${R.wallSeconds}`, 'soft', R.ref.wall),
      metric('lap-time spread, fastest to slowest build (%)', T.spread, T.spread <= R.spreadMax, `<= ${R.spreadMax}`, 'soft', R.ref.spread),
      metric('fastest build against the bare default car (%)', T.order[0][0], T.order[0][0] >= R.fastestMin, `>= ${R.fastestMin}`, 'soft', R.ref.fastest),
      metric('slowest build against the bare default car (%)', T.order[T.order.length - 1][0], T.order[T.order.length - 1][0] <= R.slowestMax, `<= ${R.slowestMax}`, 'soft', R.ref.slowest),
      metric('largest gap between the parts of one slot (% of lap time)', worstGap, worstGap <= R.slotGapMax, `<= ${R.slotGapMax}`, 'soft', R.ref.slotGap),
      metric('fastest build', nameOf(builds[T.order[0][1]]), true, '', 'report', R.ref.fastestBuild),
      metric('slowest build', nameOf(builds[T.order[T.order.length - 1][1]]), true, '', 'report', R.ref.slowestBuild),
      metric(`pack: racers that did not finish (of ${8 * races})`, unfinished, unfinished === 0, 0, 'hard', '0'),
      metric('pack: invariant violations', violations, violations === 0, 0, 'hard', '0'),
      metric('pack: best mean place of a part', Math.min(...places), inBand(Math.min(...places), R.placeBand), R.placeBand.join(' to '), 'soft', R.ref.placeBest),
      metric('pack: worst mean place of a part', Math.max(...places), inBand(Math.max(...places), R.placeBand), R.placeBand.join(' to '), 'soft', R.ref.placeWorst),
    ],
    lines,
  };
}
