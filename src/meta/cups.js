// src/meta/cups.js — the 16 Grand Prix cups: definitions, points, standings, trophies (Stage 5 prompt section 6.3).
//
// Pure: no three.js, no DOM, no storage. A cup is four races on four circuits of one theme and one difficulty. The run
// in progress is a plain object kept in the progression state (state.cupRun); every function returns new objects.
import { THEME_IDS, DIFFICULTY_TIERS, RACER_COUNT } from '../contracts.js';
import { hash32 } from '../engine/prng.js';
import { recipesFor } from '../tracks/catalog.js';
import { addCredits } from './progression.js';

export const CUP = Object.freeze({
  RACES: 4, LAPS: 3, RIVALS: RACER_COUNT - 1,
  POINTS: Object.freeze([15, 12, 10, 8, 6, 4, 2, 1]),         // by finishing place; a racer that does not finish scores 0
  PICKS: Object.freeze([0, 2, 4, 6]),                          // which circuits of the theme-and-tier group, in catalog order
  SKILL: Object.freeze([0.45, 0.6, 0.75, 0.9]),                // rival skill by difficulty
  PRIZE: Object.freeze([1500, 900, 500]),                      // credits for 1st, 2nd, 3rd overall, times PRIZE_TIER
  PRIZE_TIER: Object.freeze([1, 1.5, 2, 2.5]),
  REPEAT: 0.25,                                                // share of the prize for a place already held or bettered
  TIER_NEED: 2,                                                // trophies of the tier below that open a tier
  CHAMPION: Object.freeze([2000, 4000, 6000, 8000]),           // once, for holding gold in all four cups of a tier
  STREAM: 0x43555053,
});
export const TROPHY_IDS = Object.freeze(['gold', 'silver', 'bronze']);       // overall place 1, 2, 3

const cupId = (themeId, tier) => `cup-${themeId}-${DIFFICULTY_TIERS[tier].toLowerCase()}`;
/** The 16 cups, by difficulty then theme: { id, themeId, tier, trackIds: [4 circuit ids] }. */
export const CUPS = Object.freeze(DIFFICULTY_TIERS.flatMap((_, tier) => THEME_IDS.map((themeId) => {
  const group = recipesFor(themeId, tier);
  return Object.freeze({ id: cupId(themeId, tier), themeId, tier, trackIds: Object.freeze(CUP.PICKS.map((k) => group[k].id)) });
})));
const CUP_AT = new Map(CUPS.map((c) => [c.id, c]));
export const getCup = (id) => CUP_AT.get(id) || null;

/** A cup is open when its difficulty is Novice, or TIER_NEED cups of the difficulty below hold a trophy. */
export function cupUnlocked(state, id) {
  const cup = CUP_AT.get(id);
  if (!cup) return false;
  if (cup.tier === 0) return true;
  let n = 0;
  for (const c of CUPS) if (c.tier === cup.tier - 1 && state.cups[c.id] && state.cups[c.id].best <= 3) n++;
  return n >= CUP.TIER_NEED;
}
/** Trophies of one difficulty: { gold, silver, bronze, champion } (champion: gold in all four). */
export function tierTrophies(state, tier) {
  const out = { gold: 0, silver: 0, bronze: 0, champion: false };
  for (const c of CUPS) if (c.tier === tier) { const b = state.cups[c.id] ? state.cups[c.id].best : 0; if (b >= 1 && b <= 3) out[TROPHY_IDS[b - 1]]++; }
  out.champion = out.gold === THEME_IDS.length;
  return out;
}

/** A new run of a cup. `seed` is any 32-bit integer (main.js passes the race counter). */
export function startCup(id, { mode = 'speed', vehicle = 'car', seed = 0 } = {}) {
  if (!CUP_AT.has(id)) return null;
  const zero = () => new Array(RACER_COUNT).fill(0);
  return { cupId: id, mode: mode === 'combat' ? 'combat' : 'speed', vehicle: vehicle === 'jet' ? 'jet' : 'car', seed: seed >>> 0, race: 0, points: zero(), wins: zero(), lastRank: zero() };
}
/** A stored run made safe to use, or null. */
export function sanitizeCupRun(raw) {
  try {
    if (!raw || !CUP_AT.has(raw.cupId) || !Number.isInteger(raw.race) || raw.race < 0 || raw.race > CUP.RACES) return null;
    const run = startCup(raw.cupId, raw);
    run.race = raw.race;
    for (const k of ['points', 'wins', 'lastRank']) {
      if (!Array.isArray(raw[k]) || raw[k].length !== RACER_COUNT) return null;
      run[k] = raw[k].map((v) => (Number.isInteger(v) && v >= 0 && v <= CUP.POINTS[0] * CUP.RACES ? v : 0));
    }
    return run;
  } catch { return null; }
}
export const cupDone = (run) => run.race >= CUP.RACES;
/** What the next race of a run is: { trackId, laps, aiCount, aiSkill, mode, vehicle, raceSeed, rivalSeed }. */
export function cupRace(run) {
  const cup = CUP_AT.get(run.cupId);
  return {
    trackId: cup.trackIds[Math.min(run.race, CUP.RACES - 1)], laps: CUP.LAPS, aiCount: CUP.RIVALS, aiSkill: CUP.SKILL[cup.tier],
    mode: run.mode, vehicle: run.vehicle,
    raceSeed: hash32(CUP.STREAM, run.seed, run.race),            // differs per race: order of the grid, rival decisions
    rivalSeed: hash32(CUP.STREAM, run.seed),                     // the same for all four: each rival keeps its car
  };
}
/** The run after a race with these RaceResults. */
export function recordCupRace(run, results) {
  if (cupDone(run)) return run;
  const next = { ...run, race: run.race + 1, points: run.points.slice(), wins: run.wins.slice(), lastRank: run.lastRank.slice() };
  for (const r of results) {
    if (!(r.racerId >= 0 && r.racerId < RACER_COUNT)) continue;
    next.lastRank[r.racerId] = r.rank;
    if (r.finished && r.rank >= 1 && r.rank <= CUP.POINTS.length) { next.points[r.racerId] += CUP.POINTS[r.rank - 1]; if (r.rank === 1) next.wins[r.racerId]++; }
  }
  return next;
}
/** Standings, best first: points, then wins, then the better place in the latest race, then the lower racer id. */
export function cupStandings(run) {
  const rows = run.points.map((points, racerId) => ({ racerId, points, wins: run.wins[racerId], lastRank: run.lastRank[racerId] || RACER_COUNT, place: 0 }));
  rows.sort((a, b) => b.points - a.points || b.wins - a.wins || a.lastRank - b.lastRank || a.racerId - b.racerId);
  rows.forEach((r, k) => { r.place = k + 1; });
  return rows;
}
/**
 * Close a finished run: trophy, prize, a difficulty's champion bonus. Returns { state, place, trophy, prize, champion }
 * (trophy: an index into TROPHY_IDS or -1; champion: the tier just completed or -1). The run is cleared from the state.
 */
export function finishCup(state, run, playerId = 0) {
  const cup = CUP_AT.get(run.cupId);
  if (!cup || !cupDone(run)) return { state, place: 0, trophy: -1, prize: 0, champion: -1 };
  const place = cupStandings(run).find((r) => r.racerId === playerId).place;
  const held = state.cups[cup.id] ? state.cups[cup.id].best : 99, wasChampion = tierTrophies(state, cup.tier).champion;
  let prize = 0;
  if (place <= 3) prize = Math.round(CUP.PRIZE[place - 1] * CUP.PRIZE_TIER[cup.tier] * (place < held ? 1 : CUP.REPEAT));
  let next = { ...state, cupRun: null };
  if (place < held) next = { ...next, cups: { ...next.cups, [cup.id]: { best: place, mode: run.mode, vehicle: run.vehicle } } };
  const champion = !wasChampion && tierTrophies(next, cup.tier).champion ? cup.tier : -1;
  if (champion >= 0) prize += CUP.CHAMPION[cup.tier];
  return { state: addCredits(next, prize), place, trophy: place <= 3 ? place - 1 : -1, prize, champion };
}
