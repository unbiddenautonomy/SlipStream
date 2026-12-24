// scripts/lib/rivalChecks.mjs — can a person beat the rivals? Scripted drivers race the pack at each skill setting of the
// Studio, and the `rivals` validation check holds their places and the rivals' mistakes inside a band.
//
// A scripted driver is the rival controller made human: it plans with less grip, sees some obstacle rows too late, comes
// into some corners too fast, and its hands lag. CASUAL has no drift and no Overdrive, AVERAGE has Overdrive, GOOD both.
import { createRaceConfig, createInputState, createVehicleSpec, completeVehicleSpec } from '../../src/contracts.js';
import { createRace } from '../../src/engine/race.js';
import { prepAi, aiDrive } from '../../src/engine/ai.js';
import { frameIdx } from '../../src/engine/carPhysics.js';
import { mulberry32 } from '../../src/engine/prng.js';
import { rivalLoadouts, DEFAULT_LOADOUT } from '../../src/garage/loadouts.js';
import { resolveSpec, fastestTopSpeed } from '../../src/garage/carParts.js';

/** pace: share of the grip; miss: rows not seen; over: corners too fast; lag: steps (1/120 s); lift: share of the top speed held. */
export const DRIVERS = Object.freeze({
  casual: Object.freeze({ pace: 0.55, miss: 0.25, over: 0.18, lag: 14, lift: 0.93, drift: false, overdrive: false }),
  average: Object.freeze({ pace: 0.68, miss: 0.12, over: 0.10, lag: 9, lift: 0.97, drift: false, overdrive: true }),
  good: Object.freeze({ pace: 0.80, miss: 0.04, over: 0.03, lag: 5, lift: 1, drift: true, overdrive: true }),
});
export const SKILL_LEVELS = Object.freeze({ Rookie: 0.3, Pro: 0.6, Elite: 0.9 });
const OVER_SPEED = 1.22, ZONE_FRAMES = 50;

/** One race of a scripted driver in the starter car against seven rivals. Returns places, times and what went wrong. */
export function humanRace(track, { driver = 'average', skill = 0.6, raceSeed = 1, laps = 3 } = {}) {
  const h = DRIVERS[driver], base = completeVehicleSpec(createVehicleSpec());
  const builds = rivalLoadouts({ seed: track.recipe.seed, raceSeed, count: 7, player: DEFAULT_LOADOUT });
  const race = createRace(track, createRaceConfig({ laps, aiCount: 7, aiSkill: skill, raceSeed, ghostEnabled: false, playerSpec: base,
    rivalSpecs: builds.map((l) => resolveSpec(l.parts, base)), designTopSpeed: fastestTopSpeed(base) }), {});
  const { tk } = race, me = race.racers[0], a = race.aux[0], rng = mulberry32(raceSeed * 31 + driver.length);
  const own = prepAi(tk, h.pace, a.spec), queue = [], input = createInputState();
  const st = { rank: 8, time: Infinity, first: Infinity, gap: Infinity, hits: 0, scrapes: 0, wrecks: 0, ownHits: 0, finite: true };
  const cfg = { drift: h.drift, avoid: true, others: null, padTarget: null };
  let rowS = -1, zone = -1;
  while (!race.results && race.time < laps * 140) {
    const out = createInputState();
    if (race.time <= 0) out.throttle = race.time > -0.8 ? 1 : 0;
    else if (!me.finished) {
      if (a.nextRowS !== rowS) { rowS = a.nextRowS; cfg.avoid = rng() >= h.miss; }
      const i = frameIdx(tk, a.s), z = Math.floor(i / ZONE_FRAMES);
      if (z !== zone) { zone = z; own.over = rng() < h.over ? OVER_SPEED : 1; }
      const engine = a.ai; a.ai = own; aiDrive(me, a, tk, race.time, cfg, out); a.ai = engine;      // the race's own record drives this car again after the finish
      if (me.speed > h.lift * a.spec.topSpeed && h.lift < 1) out.throttle = 0;
      out.overdrive = h.overdrive && me.capacitor > 40 && Math.abs(tk.kL[i]) < 0.003;
    }
    queue.push(out);
    Object.assign(input, queue.length > h.lag ? queue.shift() : queue[0]);
    race.step(input);
    race.drainEvents((e) => {
      if (e.type === 'hit') { if (e.racerId === 0) st.ownHits++; else st.hits++; }
      else if (e.racerId > 0 && e.type === 'wall_scrape') st.scrapes++;
      else if (e.racerId > 0 && e.type === 'wreck') st.wrecks++;
    });
    if (!Number.isFinite(me.speed + me.x + a.s)) { st.finite = false; break; }
  }
  if (race.results) {
    const mine = race.results.find((r) => r.isPlayer), rivals = race.results.filter((r) => !r.isPlayer && r.finished).map((r) => r.totalTime);
    st.rank = mine.rank; st.time = mine.totalTime; st.first = Math.min(...rivals); st.gap = st.time - st.first;
  }
  return st;
}

/** The `rivals` check: each skill setting has a driver it is made for, and each is raced on every `every`-th circuit. */
export function rivalsCheck({ tracks, limits: R, metric }) {
  const run = (driver, level) => {
    const all = tracks.filter((_, k) => k % R.every === 0).map(({ track }, k) => humanRace(track, { driver, skill: SKILL_LEVELS[level], raceSeed: k * 7 + 1 }));
    const mean = (key) => all.reduce((s, x) => s + x[key], 0) / all.length;
    return { driver, level, n: all.length, rank: mean('rank'), wins: all.filter((x) => x.rank === 1).length / all.length, mistakes: mean('hits') + mean('scrapes') + mean('wrecks'), wrecks: mean('wrecks'), gap: mean('gap'), finite: all.every((x) => x.finite) };
  };
  const rows = R.pairs.map(([driver, level, band]) => ({ ...run(driver, level), band }));
  const pro = rows.find((r) => r.level === 'Pro' && r.driver === 'average');
  return {
    summary: rows.map((r) => `${r.driver} driver on ${r.level}: place ${r.rank.toFixed(1)}`).join(', '),
    metrics: [
      ...rows.map((r) => metric(`${r.driver} driver on ${r.level}: mean place of 8 (wins ${Math.round(100 * r.wins)}%, ${r.gap.toFixed(1)} s to the best rival)`, +r.rank.toFixed(2), r.rank >= r.band[0] && r.rank <= r.band[1], r.band.join(' to '), 'soft')),
      metric('rival crashes in a Pro race: obstacles, rails, wrecks', +pro.mistakes.toFixed(1), pro.mistakes >= R.mistakes[0] && pro.mistakes <= R.mistakes[1], R.mistakes.join(' to '), 'soft'),
      metric('  wrecks among them', +pro.wrecks.toFixed(2), true, '', 'report'),
      metric('races with a non-finite state', rows.filter((r) => !r.finite).length, rows.every((r) => r.finite), 0),
    ],
    lines: rows.map((r) => `${r.driver} on ${r.level}, ${r.n} races: place ${r.rank.toFixed(2)}, wins ${Math.round(100 * r.wins)}%`),
  };
}
