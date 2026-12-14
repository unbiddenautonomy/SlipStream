// scripts/lib/metaChecks.mjs — the Stage 5 validation check (Stage 5 prompt section 11.3).
//
//   metaCheck   every run: the Ace times of the 150 medal tracks against their fixture, the Ace time against a measured
//               reference lap, a year of Daily Challenges, share codes of real ghost laps (size, exact round trip,
//               playback error, damaged and random codes), the cups, and the pace of the credit economy.
// It takes { tracks, limits, metric, flags } from validate.mjs and returns { summary, metrics, lines }.
//
//   node scripts/lib/metaChecks.mjs --write     rewrites the medal fixture. Do it only in a commit whose purpose is to
//                                               change the medal formula or the tracks.
import fs from 'node:fs';
import { createJetSpec, createRaceConfig, createVehicleSpec, validateTrackRecipe } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { createRace } from '../../src/engine/race.js';
import { ghostRecord, createGhostPlayer } from '../../src/engine/ghost.js';
import { buildCatalog, recordKey } from '../../src/tracks/catalog.js';
import { buildJetCatalog, buildCourse } from '../../src/tracks/jetCourses.js';
import { MEDAL, PAY, UNLOCKS, aceTime, medalTimes, raceAward } from '../../src/meta/progression.js';
import { CUP, CUPS } from '../../src/meta/cups.js';
import { DAILY, dailyChallenge, resolveDaily } from '../../src/meta/dailyChallenge.js';
import { SHARE, encodeShare, decodeShare, framesFromGhost, ghostRecordFromShare } from '../../src/meta/shareCodec.js';
import { runTimeTrial } from './raceHarness.mjs';

export const MEDAL_GOLDEN_PATH = new URL('../golden/medals.v1.json', import.meta.url);
const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const pad2 = (n) => String(n).padStart(2, '0');

/** The 150 medal tracks: every circuit as a car, every Jet-Extreme course as a jet. */
export function officialPairs(carTracks) {
  const cars = carTracks.map(({ recipe, track }) => ({ recipe, track, vehicle: 'car' }));
  const jets = buildJetCatalog().map((recipe) => ({ recipe, track: buildCourse(recipe), vehicle: 'jet' }));
  return [...cars, ...jets];
}
/** Ace times in milliseconds by record key. */
export function medalRows(pairs) {
  const rows = {};
  for (const p of pairs) rows[recordKey(p.recipe, p.vehicle)] = Math.round(aceTime(p.track, p.vehicle) * 1000);
  return rows;
}

/** One ghost lap: a rival at full skill alone on the track, second lap. */
function ghostLap(track, vehicle) {
  const cfg = createRaceConfig({ laps: 2, aiCount: 0, aiSkill: 1, raceSeed: 1, ghostEnabled: true, playerSpec: vehicle === 'jet' ? createJetSpec() : createVehicleSpec() });
  const race = createRace(track, cfg, { playerAutopilot: true });
  while (!race.results && race.time < 400) { race.step(null); race.drainEvents(() => {}); }
  return race.ghost && race.ghost.lastLap ? ghostRecord('k', race.ghost.lastLap) : null;
}

/**
 * The pace of the economy for one kind of player, by arithmetic on raceAward: standard single races of 3 laps against 7
 * rivals, a new medal track every race until the 150 are used up, then repeats. Returns the number of races until the
 * player can pay for the first part and for everything in the shop.
 */
export function pacing(profile, { tracks = 150, limit = 5000 } = {}) {
  const all = UNLOCKS.reduce((a, u) => a + u.price, 0), part = UNLOCKS.find((u) => u.kind === 'part').price;
  const perRepeat = raceAward({ rank: profile.rank, finished: true, laps: 3, aiCount: 7, aiSkill: profile.aiSkill, mode: 'speed', flowPeak: profile.flowPeak, clean: profile.clean, official: true, medalBefore: profile.medal, medalNow: profile.medal }).total;
  let credits = 0, firstPart = 0, everything = 0, perNew = 0;
  for (let race = 1; race <= limit && !everything; race++) {
    const fresh = race <= tracks;
    const a = raceAward({ rank: profile.rank, finished: true, laps: 3, aiCount: 7, aiSkill: profile.aiSkill, mode: 'speed', flowPeak: profile.flowPeak, clean: profile.clean, official: true, medalBefore: fresh ? -1 : profile.medal, medalNow: profile.medal });
    credits += a.total;
    if (fresh) perNew = a.total;
    if (!firstPart && credits >= part) firstPart = race;
    if (credits >= all) everything = race;
  }
  return { firstPart, everything, perNew, perRepeat, all };
}
export const PROFILES = Object.freeze({
  // consistent with the rivals' own laps (hardening pass): an easy pack laps between Silver and Bronze, the default
  // pack's median rival inside Gold, the best rivals of a hard race near the Ace time
  newcomer: { rank: 6, aiSkill: 0.3, flowPeak: 1, clean: false, medal: 0 },     // sixth against easy rivals, a Bronze lap
  regular: { rank: 4, aiSkill: 0.6, flowPeak: 3, clean: true, medal: 2 },       // fourth against the default rivals, Flow x3, a Gold lap
  expert: { rank: 1, aiSkill: 0.9, flowPeak: 5, clean: true, medal: 3 },        // wins against hard rivals, Flow x5, an Ace lap
});

export function metaCheck({ tracks, limits: R, metric, flags }) {
  const lines = [], metrics = [];
  // ---- 1. the medal fixture -----------------------------------------------------------------------------------
  const pairs = officialPairs(tracks), rows = medalRows(pairs);
  const golden = JSON.parse(fs.readFileSync(MEDAL_GOLDEN_PATH, 'utf8'));
  const keys = Object.keys(rows), match = keys.filter((k) => golden.ace[k] === rows[k]).length;
  for (const k of keys) if (golden.ace[k] !== rows[k]) lines.push(`medal ${k}: ${rows[k]} ms, fixture ${golden.ace[k]}`);
  const aces = keys.map((k) => rows[k] / 1000);
  metrics.push(
    metric('Ace times matching the fixture', match, match === R.tracks && keys.length === R.tracks && Object.keys(golden.ace).length === R.tracks, `${R.tracks} of ${R.tracks}`, 'hard', '150'),
    metric('  Ace times, shortest to longest (s)', `${Math.min(...aces).toFixed(1)} to ${Math.max(...aces).toFixed(1)}`, true, '', 'report'),
    metric('  medal factors Bronze, Silver, Gold', MEDAL.FACTORS.slice(0, 3).join(', '), MEDAL.FACTORS.join() === '1.16,1.09,1.04,1', '1.16, 1.09, 1.04', 'hard'),
  );
  // ---- 2. Ace against the reference lap (the rival at full skill alone, laps 2 and 3 of 3) ----------------------
  const every = flags.full ? 1 : R.sampleEvery, groups = { car: [], jetCircuit: [], jetCourse: [] };
  let unfinished = 0;
  const trial = (track, vehicle, group, id) => {
    const q = runTimeTrial(track, vehicle === 'jet' ? createJetSpec() : createVehicleSpec(), { laps: 3, aiSkill: 1 });
    if (!q.finished) { unfinished++; lines.push(`reference lap not finished: ${id} as ${vehicle}`); return; }
    const ratio = aceTime(track, vehicle) / q.lapTime;
    groups[group].push(ratio);
    if (flags.verbose) lines.push(`${id} ${vehicle} reference ${q.lapTime.toFixed(2)} ace/ref ${ratio.toFixed(3)}`);
  };
  tracks.forEach(({ recipe, track }, k) => { if (k % every === 0) { trial(track, 'car', 'car', recipe.id); trial(track, 'jet', 'jetCircuit', recipe.id); } });
  pairs.slice(tracks.length).forEach((p, k) => { if (flags.full || k % 2 === 0) trial(p.track, 'jet', 'jetCourse', p.recipe.id); });
  const allRatios = [...groups.car, ...groups.jetCircuit, ...groups.jetCourse], lo = Math.min(...allRatios), hi = Math.max(...allRatios);
  metrics.push(
    metric(`reference laps not finished (${allRatios.length + unfinished} trials)`, unfinished, unfinished === 0, 0, 'hard', '0'),
    metric('lowest Ace time / reference lap', lo, lo >= R.aceBand[0], `>= ${R.aceBand[0]}`, 'soft', '0.952'),
    metric('highest Ace time / reference lap', hi, hi <= R.aceBand[1], `<= ${R.aceBand[1]}`, 'soft', '1.043'),
    ...['car', 'jetCircuit', 'jetCourse'].map((g) => metric(`  mean Ace / reference, ${g} (${groups[g].length})`, mean(groups[g]), mean(groups[g]) >= R.aceMean[0] && mean(groups[g]) <= R.aceMean[1], `${R.aceMean[0]} to ${R.aceMean[1]}`, 'soft')),
  );
  // ---- 3. a year of Daily Challenges ---------------------------------------------------------------------------
  const count = { theme: {}, tier: {}, vehicle: {}, mode: {} }, bountyIds = new Set();
  let days = 0, unbuilt = 0, retried = 0, badRecipe = 0;
  for (let m = 1; m <= 12; m++) for (let d = 1; d <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]; d++) {
    if (!flags.full && d % R.dayEvery !== 1) continue;
    const key = `${R.year}-${pad2(m)}-${pad2(d)}`, c = resolveDaily(key, buildTrack);
    days++;
    if (!c) { unbuilt++; lines.push(`daily ${key}: no attempt builds`); continue; }
    if (c.attempt > 0) retried++;
    if (validateTrackRecipe(c.recipe).length || c.recipe.source !== 'daily' || c.bounties.length !== 3 || c.bounties.some((b) => typeof b.test !== 'function')) badRecipe++;
    for (const [k, v] of [['theme', c.themeId], ['tier', c.tier], ['vehicle', c.vehicle], ['mode', c.mode]]) count[k][v] = (count[k][v] || 0) + 1;
    c.bounties.forEach((b) => bountyIds.add(b.id));
    const again = dailyChallenge(key, c.attempt);
    if (again.seed !== c.seed || again.bounties.map((b) => b.id).join() !== c.bounties.map((b) => b.id).join()) badRecipe++;
  }
  const jetShare = (count.vehicle.jet || 0) / Math.max(1, days - unbuilt);
  metrics.push(
    metric(`days of ${R.year} without a challenge (${days} days)`, unbuilt, unbuilt === 0, 0, 'hard', '0'),
    metric('  days whose first seed did not build', retried, true, `retries allowed: ${DAILY.RETRIES - 1}`, 'report'),
    metric('daily recipes or bounty sets that are not valid or not repeatable', badRecipe, badRecipe === 0, 0, 'hard', '0'),
    metric('  share of jet days', jetShare, jetShare >= R.jetShare[0] && jetShare <= R.jetShare[1], `${R.jetShare[0]} to ${R.jetShare[1]}`, 'soft'),
    metric('  days by theme, difficulty, mode', `${JSON.stringify(count.theme)} ${JSON.stringify(count.tier)} ${JSON.stringify(count.mode)}`.replace(/"/g, ''), true, '', 'report'),
    metric('  different bounties seen', bountyIds.size, true, '', 'report'),
  );
  // ---- 4. share codes of real ghost laps -----------------------------------------------------------------------
  const catalog = pairs.map((p) => p.recipe), catalogAt = (i) => catalog[i] || null;
  let inexact = 0, worstErr = 0, carMax = 0, jetMax = 0, jetAuto = 0, noLap = 0, sample = null;
  for (const index of R.shareTracks) {
    const p = pairs[index], record = ghostLap(p.track, p.vehicle);
    if (!record) { noLap++; continue; }
    const f10 = framesFromGhost(record, 2), f5 = framesFromGhost(record, 4);
    const code = encodeShare({ recipe: p.recipe, vehicle: p.vehicle, catalogIndex: index, ghost: { lapTime: record.lapTime, frames: f10 } });
    const auto = encodeShare({ recipe: p.recipe, vehicle: p.vehicle, catalogIndex: index, ghost: { lapTime: record.lapTime, frames: f10 }, ghost5: { lapTime: record.lapTime, frames: f5 } });
    const d = decodeShare(code, catalogAt);
    if (!d.ok || d.recipe !== p.recipe || d.vehicle !== p.vehicle || !d.ghost || d.ghost.frames.length !== f10.length || d.ghost.frames.some((q, k) => q.t !== f10[k].t || q.x !== f10[k].x || q.y !== f10[k].y || (q.roll & 255) !== (f10[k].roll & 255))) { inexact++; lines.push(`share ${p.recipe.id}: the code does not come back exactly`); continue; }
    const back = createGhostPlayer(ghostRecordFromShare(d.ghost, p.track.length, p.vehicle)), orig = createGhostPlayer(record), a = {}, b = {};
    for (let tau = record.t0 + 0.2; tau < record.t0 + record.lapTime - 0.3; tau += 0.137) {
      if (!orig.pose(tau, a) || !back.pose(tau - record.t0, b)) continue;
      let dt = Math.abs(a.t - b.t); dt = Math.min(dt, 1 - dt);
      worstErr = Math.max(worstErr, Math.abs(a.x - b.x), Math.abs(a.y - b.y), dt * p.track.length);
    }
    if (p.vehicle === 'car') carMax = Math.max(carMax, code.length); else { jetMax = Math.max(jetMax, code.length); jetAuto = Math.max(jetAuto, auto.length); }
    if (flags.verbose) lines.push(`share ${p.recipe.id} ${p.vehicle} lap ${record.lapTime.toFixed(2)} s: ${code.length} characters at 10 Hz, ${auto.length} sent`);
    sample = sample || code;
  }
  // damage: every character of one code changed in turn, every truncation, and random strings; nothing may throw
  let threw = 0, passedDamage = 0, passedCut = 0, randomOk = 0;
  const safe = (text) => { try { const d = decodeShare(text, catalogAt); if (typeof d.ok !== 'boolean') threw++; return d.ok; } catch { threw++; return false; } };
  if (sample) {
    for (let k = 0; k < sample.length; k++) if (safe(sample.slice(0, k) + (sample[k] === 'A' ? 'B' : 'A') + sample.slice(k + 1))) passedDamage++;
    for (let k = 1; k < sample.length; k++) if (safe(sample.slice(0, k))) passedCut++;
  }
  let s = 0x5eed5;
  const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; };
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  for (let k = 0; k < R.fuzz; k++) { let text = ''; const n = 1 + Math.floor(rnd() * 400); for (let i = 0; i < n; i++) text += abc[Math.floor(rnd() * 64)]; if (safe(text)) randomOk++; }
  const bare = encodeShare({ recipe: catalog[0], catalogIndex: 0 }).length;
  metrics.push(
    metric(`share codes that do not come back exactly (${R.shareTracks.length} ghost laps)`, inexact + noLap, inexact + noLap === 0, 0, 'hard', '0'),
    metric('  longest code of a car lap at 10 Hz (characters)', carMax, carMax <= R.carChars, `<= ${R.carChars}`, 'soft', '1319'),
    metric('  longest code of a jet lap at 10 Hz (characters)', jetMax, true, `over ${SHARE.SOFT_CHARS}: sent at 5 Hz`, 'report', '2996'),
    metric('  longest jet code as sent (characters)', jetAuto, jetAuto <= R.jetChars, `<= ${R.jetChars}`, 'soft', '1927'),
    metric('  a catalog track without a ghost (characters)', bare, bare <= 6, '<= 6', 'soft', '6'),
    metric('  worst playback error of a decoded ghost (m)', worstErr, worstErr <= R.playbackErr, `<= ${R.playbackErr}`, 'soft', '0.27'),
    metric('decoder calls that threw', threw, threw === 0, 0, 'hard', '0'),
    metric(`  damaged codes accepted (${sample ? sample.length : 0} one-character changes)`, passedDamage, passedDamage <= R.damageMax, `<= ${R.damageMax}`, 'soft', '0'),
    metric('  truncated codes accepted', passedCut, passedCut === 0, 0, 'hard', '0'),
    metric(`  random strings accepted (${R.fuzz})`, randomOk, true, '', 'report'),
  );
  // ---- 5. cups and the economy ---------------------------------------------------------------------------------
  const cupIds = new Set(CUPS.flatMap((c) => c.trackIds)), known = new Set(tracks.map((t) => t.recipe.id));
  const cupBad = CUPS.filter((c) => c.trackIds.length !== CUP.RACES || c.trackIds.some((id) => !known.has(id))).length + (cupIds.size === CUPS.length * CUP.RACES ? 0 : 1);
  const all = UNLOCKS.reduce((a, u) => a + u.price, 0), pace = Object.fromEntries(Object.entries(PROFILES).map(([k, p]) => [k, pacing(p)]));
  const cupTotal = CUPS.reduce((a, c) => a + CUP.PRIZE[0] * CUP.PRIZE_TIER[c.tier], 0) + CUP.CHAMPION.reduce((a, b) => a + b, 0);
  metrics.push(
    metric('cups that are not four known circuits, or share a circuit', cupBad, cupBad === 0 && CUPS.length === R.cups, 0, 'hard', '0'),
    metric('priced unlocks and their total (credits)', `${UNLOCKS.length}, ${all}`, UNLOCKS.length === R.unlocks && all === R.unlockTotal, `${R.unlocks}, ${R.unlockTotal}`, 'hard'),
    metric('  races to the first part: newcomer, regular, expert', `${pace.newcomer.firstPart}, ${pace.regular.firstPart}, ${pace.expert.firstPart}`, pace.newcomer.firstPart <= R.firstPartMax, `newcomer <= ${R.firstPartMax}`, 'soft', '11, 2, 1'),
    metric('  races to own everything: newcomer, regular, expert', `${pace.newcomer.everything}, ${pace.regular.everything}, ${pace.expert.everything}`, pace.regular.everything >= R.everything[0] && pace.regular.everything <= R.everything[1], `regular ${R.everything[0]} to ${R.everything[1]}`, 'soft'),
    metric('  credits of a race on a new track, then on a repeat (regular)', `${pace.regular.perNew}, ${pace.regular.perRepeat}`, true, '', 'report'),
    metric('  all 16 cups won once, with the four champion bonuses (credits)', cupTotal, true, '', 'report'),
    metric('  all 150 tracks at Bronze, Silver, Gold, Ace (credits)', [0, 1, 2, 3].map((m) => 150 * PAY.MEDAL.slice(0, m + 1).reduce((a, b) => a + b, 0)).join(', '), true, '', 'report'),
  );
  return {
    summary: `${match}/${R.tracks} Ace times, Ace/reference ${lo.toFixed(3)} to ${hi.toFixed(3)} over ${allRatios.length} laps, ${days - unbuilt}/${days} daily tracks, share ${carMax} (car) and ${jetAuto} (jet) characters, everything after ${pace.regular.everything} races`,
    metrics, lines,
  };
}

if (process.argv.includes('--write') && process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('scripts/lib/metaChecks.mjs')) {
  const pairs = officialPairs(buildCatalog().map((recipe) => ({ recipe, track: buildTrack(recipe) })));
  fs.writeFileSync(MEDAL_GOLDEN_PATH, JSON.stringify({ v: 1, factors: MEDAL.FACTORS, ace: medalRows(pairs) }, null, 1) + '\n');
  console.log(`wrote ${pairs.length} Ace times to scripts/golden/medals.v1.json`);
}
