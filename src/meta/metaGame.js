// src/meta/metaGame.js — the one object main.js talks to for Stage 5: the stored progression, the cup in progress and
// the day's challenge behind the ProgressionHooks of contracts.js. No DOM and no clock: the store and the day key are
// handed in, so the whole flow runs under Node.
//
//   const meta = createMetaGame({ storage, today: () => dayKeyOf(new Date()), officialKey });
//   createStageHooks({ progression: meta.hooks, ... })
//   const info = meta.begin({ kind, recipe, vehicle, standard, autopilot });     // once per race, before the countdown
//   hookCtx = () => ({ track, race, config, meta: info })                         // what main.js hands every hook
//   after onRaceFinish: meta.lastSummary() -> { award, daily, cup } for the results screen
import { hash32 } from '../engine/prng.js';
import { createProgression } from './progression.js';
import { cupUnlocked, startCup, sanitizeCupRun, cupDone, cupRace, recordCupRace, cupStandings, finishCup } from './cups.js';
import { dayNumberOf, createDailyTally, dailyTallyEvent, dailyRun, dailyView, dailyMultiplier, applyDailyRun, currentStreak, dailyChallenge, dailyBest, raceOffer } from './dailyChallenge.js';

/** The kinds of race main.js starts. Only 'testDrive' never pays; 'cup' and 'daily' add their own bookkeeping. */
export const RACE_KINDS = Object.freeze(['single', 'cup', 'daily', 'challenge', 'testDrive']);

/**
 * @param {{storage: object, today: () => string, officialKey?: (recipe: object, vehicle: string) => string|null,
 *   shop?: boolean, onChange?: (state: object) => void}} deps   today() returns the day key 'YYYY-MM-DD' (dailyChallenge.dayKeyOf: the UTC date);
 *   shop: false while the shop is shelved (progression.js, SHOP): nothing is locked
 */
export function createMetaGame({ storage, today, officialKey = () => null, shop = true, onChange = () => {} }) {
  const prog = createProgression({ storage, officialKey, cupUnlocked, shop, onChange });
  let dailyTally = createDailyTally(), offer = raceOffer(null, 1, 'car'), summary = null;
  const base = prog.hooks;

  const hooks = {
    ...base,
    onRaceStart(ctx) {
      base.onRaceStart(ctx); dailyTally = createDailyTally(); summary = null;
      const c = ctx || {}, rings = c.race && c.race.jetElements ? c.race.jetElements.rings.length : 0;
      offer = raceOffer(c.track, c.config ? c.config.laps : 1, c.meta ? c.meta.vehicle : 'car', rings);
    },
    onRaceEvent(e, ctx) { base.onRaceEvent(e, ctx); dailyTallyEvent(dailyTally, e, 0); },
    onRaceFinish(results, ctx) {
      base.onRaceFinish(results, ctx);
      const info = (ctx && ctx.meta) || {}, me = results.find((r) => r.isPlayer), award = prog.lastAward();
      summary = { award, daily: null, cup: null };
      if (!me || info.autopilot === true) return;
      if (info.kind === 'daily' && typeof info.dayKey === 'string') {
        const challenge = dailyChallenge(info.dayKey, info.attempt | 0);
        const r = applyDailyRun(prog.getState(), info.dayKey, dailyRun({ ...prog.tally(), ...dailyTally }, me, award ? award.medalNow : -1, offer, info.standard === true && info.autopilot !== true), challenge);
        if (r.state !== prog.getState()) prog.setState(r.state);
        summary.daily = { dayKey: info.dayKey, offer, bounties: r.bounties, bountyCredits: r.bountyCredits, streakCredits: r.streakCredits, streak: r.streak, firstOfDay: r.firstOfDay, multiplier: info.multiplier || 1,
          best: r.best, newBestLap: r.newBestLap, newBestTotal: r.newBestTotal, previousLapMs: r.previousLapMs, previousTotalMs: r.previousTotalMs };
      }
      if (info.kind === 'cup') {
        const before = sanitizeCupRun(prog.getState().cupRun);
        if (!before || cupDone(before)) return;
        const run = recordCupRace(before, results);
        if (cupDone(run)) {
          const f = finishCup({ ...prog.getState(), cupRun: run }, run, me.racerId);
          prog.setState(f.state);
          summary.cup = { cupId: run.cupId, race: run.race, done: true, standings: cupStandings(run), place: f.place, trophy: f.trophy, prize: f.prize, champion: f.champion };
        } else {
          prog.setState({ ...prog.getState(), cupRun: run });
          summary.cup = { cupId: run.cupId, race: run.race, done: false, standings: cupStandings(run), place: 0, trophy: -1, prize: 0, champion: -1 };
        }
      }
    },
  };

  return {
    hooks,
    getState: prog.getState, buy: prog.buy, setSandbox: prog.setSandbox, medalOf: prog.medalOf, lastAward: prog.lastAward, isNewerSave: prog.isNewerSave, reload: prog.reload,
    /**
     * Call once per race, before the countdown. Returns the frozen `meta` of the race context:
     * { kind, recipe, vehicle, standard, autopilot, multiplier, dayKey, attempt }. A daily run is stamped with the day
     * it starts on and with that moment's multiplier, so a run that crosses midnight still counts for its own day.
     * For a daily run pass `dayKey`, the day of the card the player pressed: the answer is null when that is not today
     * (a tab left open overnight), and main.js then shows today's card instead of starting yesterday's track.
     */
    begin({ kind = 'single', recipe = null, vehicle = 'car', standard = false, autopilot = false, attempt = 0, dayKey: cardDay = null } = {}) {
      const k = RACE_KINDS.includes(kind) ? kind : 'single', dayKey = k === 'daily' ? today() : '';
      if (k === 'daily' && cardDay !== null && cardDay !== dayKey) return null;       // the card is from another day: show today's card instead
      return Object.freeze({
        kind: k, recipe, vehicle: vehicle === 'jet' ? 'jet' : 'car', standard: standard === true, autopilot: autopilot === true,
        dayKey, attempt: k === 'daily' ? attempt | 0 : 0, multiplier: k === 'daily' ? dailyMultiplier(prog.getState(), dayKey) : 1,
      });
    },
    lastSummary: () => summary,
    // ---- cups
    /** Start a cup (it replaces a run in progress). Returns the run, or null for an unknown or locked cup. */
    startCup(id, { mode = 'speed', vehicle = 'car' } = {}) {
      const s = prog.getState();
      if (!prog.hooks.isUnlocked('cup', id)) return null;
      const run = startCup(id, { mode, vehicle, seed: hash32(s.stats.races, s.earned) });
      if (run) prog.setState({ ...s, cupRun: run });
      return run;
    },
    cupRun: () => sanitizeCupRun(prog.getState().cupRun),
    /** The next race of the run in progress (cups.cupRace), or null. */
    nextCupRace() { const run = sanitizeCupRun(prog.getState().cupRun); return run && !cupDone(run) ? cupRace(run) : null; },
    abandonCup() { if (prog.getState().cupRun) prog.setState({ ...prog.getState(), cupRun: null }); },
    // ---- the day
    /** What the daily card shows: { dayKey, valid, raced, bounties, multiplier, streak, bestStreak, best, log } (best: the day's personal best or null; log: the last days' bests). */
    daily() {
      const dayKey = today(), s = prog.getState(), d = dailyView(s, dayKey);
      return { dayKey, valid: dayNumberOf(dayKey) >= 0 && dayNumberOf(dayKey) >= s.daily.lastDay, raced: d.raced, bounties: d.bounties.slice(), multiplier: dailyMultiplier(s, dayKey), streak: currentStreak(s, dayKey), bestStreak: s.daily.bestStreak, best: dailyBest(s, dayKey), log: s.daily.log.slice() };
    },
  };
}
