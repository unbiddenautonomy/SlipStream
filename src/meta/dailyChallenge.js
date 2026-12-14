// src/meta/dailyChallenge.js — the Daily Challenge: the day's seed, track, vehicle and mode, three bounties, the
// streak (Stage 5 prompt section 6.4), and since the hardening pass the UTC day, the countdown and the personal best
// of the day. Pure: the date comes in as a Date or a 'YYYY-MM-DD' key, never from a clock in here.
import { THEME_IDS, GRAMMAR_VERSION } from '../contracts.js';
import { fnv1a, mulberry32 } from '../engine/prng.js';
import { addCredits } from './progression.js';

export const DAILY = Object.freeze({
  MULTIPLIER: 3,                                   // on the place and the bonuses of the day's first finished run
  LAPS: 3, RIVALS: 7, SKILL: 0.6,
  TIERS: Object.freeze([0, 0, 0, 1, 1, 1, 2, 2, 3]),          // Novice and Pro three days in nine, Master two, Hyper one
  JET_ONE_IN: 3,
  BOUNTY_PAY: 250, STREAK_PAY: 100, STREAK_CAP: 7,            // streak bonus: 100 x min(streak, 7) on the day's first finish
  RETRIES: 4,                                      // seeds tried when a day's track does not build
  UTC: true,                                       // the day is the UTC date: one track for every player in the world, changing at 00:00 UTC
  LOG_DAYS: 14,                                    // days of personal bests kept in daily.log
});

/**
 * 'YYYY-MM-DD' of a Date: the UTC date by default (DAILY.UTC), so that the day key, and with it the track, the hazards,
 * the theme, the vehicle, the mode, the rivals and the bounties, is the same for every player at the same moment.
 * `utc` false gives the date in the player's local time.
 */
export function dayKeyOf(date, utc = DAILY.UTC) {
  const p = (n) => String(n).padStart(2, '0');
  return utc ? `${date.getUTCFullYear()}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())}`
    : `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}
/** Milliseconds from `date` to the next day key (the next 00:00 UTC by default): what the card counts down. 1 ... 86400000. */
export function msToNextDay(date, utc = DAILY.UTC) {
  const DAY = 86400000;
  const into = utc ? ((date.getTime() % DAY) + DAY) % DAY : ((date.getHours() * 60 + date.getMinutes()) * 60 + date.getSeconds()) * 1000 + date.getMilliseconds();
  return DAY - Math.min(DAY - 1, Math.max(0, into));
}
/** 'HH:MM:SS' of a countdown in milliseconds (rounded up to the second, so it reads 00:00:01 until the day turns). */
export function countdownText(ms) {
  const t = Math.max(0, Math.ceil((Number.isFinite(ms) ? ms : 0) / 1000)), p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(t / 3600))}:${p(Math.floor(t / 60) % 60)}:${p(t % 60)}`;
}
/** Four characters that name a built track (from its exactHash): two players compare them to see they race the same one. */
export const trackTag = (track) => ((track && track.exactHash) >>> 0).toString(16).padStart(8, '0').slice(-4).toUpperCase();
/** Days since 1970-01-01 of a day key (calendar days, so daylight saving and time zones cannot make a day 23 or 25 hours). -1 for a bad key. */
export function dayNumberOf(dayKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey || '');
  if (!m) return -1;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (y < 1970 || mo < 1 || mo > 12 || d < 1) return -1;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  if (d > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]) return -1;
  return Date.UTC(y, mo - 1, d) / 86400000;                               // arithmetic on the calendar, not a reading of the clock
}

/**
 * What a race offers the count bounties: totals over the whole race. Boost pads and obstacle rows are track data; the
 * rings are those of the race itself (race.jetElements.rings.length per lap), 0 while no race exists yet (the card).
 */
export function raceOffer(track, laps, vehicle, ringsPerLap = 0) {
  const n = Math.max(1, laps | 0);
  return {
    vehicle: vehicle === 'jet' ? 'jet' : 'car',
    pads: n * (track && track.pads ? track.pads.filter((q) => q.type === 'boost').length : 0),
    rows: n * (track && track.obstacles ? new Set(track.obstacles.map((o) => o.t)).size : 0),
    rings: n * Math.max(0, ringsPerLap | 0),
  };
}
const half = (n) => Math.ceil(n / 2);
/** Near misses asked for: a quarter of the obstacle rows of a car race (2 to 8), 6 in a jet. */
export const nearNeed = (o) => (o.vehicle === 'jet' ? 6 : Math.min(8, Math.max(2, Math.ceil(o.rows / 4))));

/**
 * Bounty pool: three groups, a day takes one of each. `test(r)` reads the run record of dailyRun(), whose `offer` is the
 * raceOffer of that race; `text(o)` is the line of the card for an offer. A count bounty asks for a share of what the
 * race holds, so none can ask for more than the day's track has (with nothing to collect, finishing is enough).
 */
export const BOUNTIES = Object.freeze({
  result: Object.freeze([
    { id: 'podium', text: () => 'Finish in the top three', test: (r) => r.finished && r.rank <= 3 },
    { id: 'win', text: () => 'Win the race', test: (r) => r.finished && r.rank === 1 },
    { id: 'silver_lap', text: () => 'Set a lap at Silver time or better', test: (r) => r.medal >= 1 },
    { id: 'gold_lap', text: () => 'Set a lap at Gold time or better', test: (r) => r.medal >= 2 },
  ]),
  style: Object.freeze([
    { id: 'flow4', text: () => 'Reach Flow x4', test: (r) => r.flowPeak >= 4 },
    { id: 'clean', text: () => 'Finish without Limp Mode or a wreck', test: (r) => r.finished && r.limps === 0 && r.wrecks === 0 },
    { id: 'near', text: (o) => `Score ${nearNeed(o)} near misses`, test: (r) => r.nearMisses >= nearNeed(r.offer) },
  ]),
  car_speed: Object.freeze([
    { id: 'drift5', text: () => 'Charge 5 drifts to tier 2', test: (r) => r.drifts2 >= 5 },
    { id: 'pads', text: (o) => `Hit half of the boost pads (${half(o.pads)})`, test: (r) => r.finished && r.pads >= half(r.offer.pads) },
  ]),
  car_combat: Object.freeze([
    { id: 'hits4', text: () => 'Land 4 weapon hits', test: (r) => r.weaponHits >= 4 },
    { id: 'hit3', text: () => 'Finish having taken no more than 3 weapon hits', test: (r) => r.finished && r.timesHit <= 3 },
  ]),
  jet_speed: Object.freeze([
    { id: 'rings', text: (o) => (o.rings > 0 ? `Fly through half of the rings (${half(o.rings)})` : 'Fly through half of the rings'), test: (r) => r.finished && r.rings >= half(r.offer.rings) },
    { id: 'rolls3', text: () => 'Complete 3 barrel rolls', test: (r) => r.rolls >= 3 },
  ]),
  jet_combat: Object.freeze([
    { id: 'hits2', text: () => 'Land 2 weapon hits', test: (r) => r.weaponHits >= 2 },
    { id: 'rolls3', text: () => 'Complete 3 barrel rolls', test: (r) => r.rolls >= 3 },
    { id: 'rings', text: (o) => (o.rings > 0 ? `Fly through half of the rings (${half(o.rings)})` : 'Fly through half of the rings'), test: (r) => r.finished && r.rings >= half(r.offer.rings) },
  ]),
});

/**
 * The challenge of a day. Everything comes from FNV-1a hashes of the day key: the seed from the key itself, each other
 * choice from the key with a suffix, so the choices are independent of one another.
 * `attempt` > 0 gives the next seed for a day whose track does not build (the caller tries 0 ... RETRIES - 1).
 */
export function dailyChallenge(dayKey, attempt = 0) {
  // FNV-1a alone is weak in its low bits (the lowest is the parity of the text, so `% 2` would alternate with the date's
  // digits): each choice seeds mulberry32 with its own hash and takes the first draw.
  const pick = (tag, n) => Math.floor(mulberry32(fnv1a(`${dayKey}:${tag}`))() * n);
  const seed = attempt === 0 ? fnv1a(dayKey) : fnv1a(`${dayKey}#${attempt}`);
  const themeId = THEME_IDS[pick('theme', THEME_IDS.length)], tier = DAILY.TIERS[pick('tier', DAILY.TIERS.length)];
  const vehicle = pick('vehicle', DAILY.JET_ONE_IN) === 0 ? 'jet' : 'car', mode = pick('mode', 2) === 0 ? 'speed' : 'combat';
  const take = (group, tag) => BOUNTIES[group][pick(tag, BOUNTIES[group].length)];
  return {
    dayKey, seed, themeId, tier, vehicle, mode, laps: DAILY.LAPS, aiCount: DAILY.RIVALS, aiSkill: DAILY.SKILL,
    recipe: { v: GRAMMAR_VERSION, id: `daily-${dayKey}`, name: `Daily ${dayKey}`, themeId, tier, seed, chunkSequence: null, source: 'daily' },
    bounties: [take('result', 'b0'), take('style', 'b1'), take(`${vehicle}_${mode}`, 'b2')],
  };
}

/**
 * The day's challenge with a track that builds: the first of DAILY.RETRIES attempts whose recipe `build` accepts
 * (`build` is buildTrack: it returns a track, or an object with `error`). Returns the challenge with `attempt` and
 * `track` added, or null when no attempt builds (the caller then offers no challenge that day).
 */
export function resolveDaily(dayKey, build) {
  if (dayNumberOf(dayKey) < 0) return null;
  for (let attempt = 0; attempt < DAILY.RETRIES; attempt++) {
    const c = dailyChallenge(dayKey, attempt), track = build(c.recipe);
    if (track && !track.error) return { ...c, attempt, track };
  }
  return null;
}

/**
 * The run record the bounties are tested on: the race tally (progression.createRaceTally) and the daily tally in one
 * object, the player's result, the medal of the best lap (-1 for none) and the raceOffer of the race.
 */
export function dailyRun(tally, result, medal, offer, fair = true) {
  const finished = !!(result && result.finished), ms = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v * 1000) : 0);
  return {
    ...tally, rank: result ? result.rank : 0, finished, medal: Number.isInteger(medal) ? medal : -1, offer: offer || raceOffer(null, 1, 'car'),
    // for the personal best of the day: the best lap and the race time in ms (0 for none), and whether the run may
    // set one (standard rules, driven by the player: the same rule as a medal)
    lapMs: result ? ms(result.bestLapTime) : 0, totalMs: finished ? ms(result.totalTime) : 0, fair: fair === true,
  };
}
/** The extra counters a daily run needs, from the events. */
export function createDailyTally() { return { nearMisses: 0, drifts2: 0, pads: 0, rolls: 0 }; }
export function dailyTallyEvent(t, e, playerId = 0) {
  if (e.racerId !== playerId) return;
  if (e.type === 'near_miss') t.nearMisses++;
  else if (e.type === 'drift_tier' && e.value === 2) t.drifts2++;
  else if (e.type === 'pad' && e.detail === 'boost') t.pads++;
  else if (e.type === 'barrel_roll' && e.value === 0) t.rolls++;
}

/** The daily part of a state on `dayKey`: yesterday's ticks are cleared when the day has changed. Pure. */
export function dailyView(state, dayKey) {
  const d = state.daily;
  return d.dayKey === dayKey ? d : { ...d, dayKey, raced: false, bounties: [false, false, false] };
}
/** 3 while the day's first finished run is still to come and the day is not older than the latest day played, else 1. */
export function dailyMultiplier(state, dayKey) {
  const day = dayNumberOf(dayKey), d = dailyView(state, dayKey);
  return day >= 0 && day >= state.daily.lastDay && !d.raced ? DAILY.MULTIPLIER : 1;
}
/**
 * Book a daily run started on `dayKey` (the key the race began on, not the key at its end). Returns
 * { state, bounties: [paid now], bountyCredits, streakCredits, streak, firstOfDay, best, newBestLap, newBestTotal,
 * previousLapMs, previousTotalMs }: `best` is the day's personal best after this run (null while no fair run has finished).
 */
export function applyDailyRun(state, dayKey, run, challenge = dailyChallenge(dayKey)) {
  const day = dayNumberOf(dayKey), none = { state, bounties: [false, false, false], bountyCredits: 0, streakCredits: 0, streak: state.daily.streak, firstOfDay: false, best: null, newBestLap: false, newBestTotal: false, previousLapMs: 0, previousTotalMs: 0 };
  if (day < 0 || day < state.daily.lastDay) return none;             // a day before the latest one played: the clock went back
  const d = { ...dailyView(state, dayKey) };
  d.bounties = d.bounties.slice();
  const paid = [false, false, false];
  let bountyCredits = 0, streakCredits = 0, firstOfDay = false;
  challenge.bounties.forEach((b, k) => { if (!d.bounties[k] && b.test(run) === true) { d.bounties[k] = true; paid[k] = true; bountyCredits += DAILY.BOUNTY_PAY; } });
  if (run.finished && !d.raced) {
    firstOfDay = true; d.raced = true;
    d.streak = d.lastDay === day - 1 ? d.streak + 1 : d.lastDay === day ? Math.max(1, d.streak) : 1;
    d.bestStreak = Math.max(d.bestStreak, d.streak); d.lastDay = day;
    streakCredits = DAILY.STREAK_PAY * Math.min(DAILY.STREAK_CAP, d.streak);
  }
  // the personal best of the day (local): the best lap, the best race time and the best place of fair, finished runs
  const before = dailyBest(state, dayKey), best = { ...(before || { dayKey, lapMs: 0, totalMs: 0, rank: 0, runs: 0 }) };
  let newBestLap = false, newBestTotal = false;
  if (run.fair === true && run.finished) {
    best.runs += 1;
    if (run.lapMs > 0 && (best.lapMs === 0 || run.lapMs < best.lapMs)) { best.lapMs = run.lapMs; newBestLap = true; }
    if (run.totalMs > 0 && (best.totalMs === 0 || run.totalMs < best.totalMs)) { best.totalMs = run.totalMs; newBestTotal = true; }
    if (run.rank >= 1 && (best.rank === 0 || run.rank < best.rank)) best.rank = run.rank;
    d.log = [best, ...(Array.isArray(d.log) ? d.log : []).filter((e) => e.dayKey !== dayKey)].slice(0, DAILY.LOG_DAYS);
  }
  return {
    state: addCredits({ ...state, daily: d }, bountyCredits + streakCredits), bounties: paid, bountyCredits, streakCredits, streak: d.streak, firstOfDay,
    best: best.runs > 0 ? best : null, newBestLap, newBestTotal, previousLapMs: before ? before.lapMs : 0, previousTotalMs: before ? before.totalMs : 0,
  };
}
/** The player's best of `dayKey` from daily.log: { dayKey, lapMs, totalMs, rank, runs }, or null when no fair run finished that day. */
export function dailyBest(state, dayKey) {
  const log = state && state.daily && Array.isArray(state.daily.log) ? state.daily.log : [];
  return log.find((e) => e.dayKey === dayKey) || null;
}
/** The streak as it stands on `dayKey`: 0 once a day has been missed. */
export function currentStreak(state, dayKey) {
  const day = dayNumberOf(dayKey);
  return day >= 0 && day - state.daily.lastDay <= 1 ? state.daily.streak : 0;
}
