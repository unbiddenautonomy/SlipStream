// src/meta/progression.js — medals, credits, unlocks and the stored progression (Stage 5 prompt section 6).
//
// Pure data and pure functions, then one small runtime at the end (createProgression) that listens to a race through
// the ProgressionHooks and keeps the state in storage. No three.js, no DOM.
//
//   medal times   aceTime(track, vehicle) from the lengths of the track by speed class and its turning; gold, silver
//                 and bronze are 1.06, 1.15 and 1.28 times the Ace time
//   credits       raceAward(summary): the place, first-time medals, Flow, clean-race, ring and Combat bonuses
//   unlocks       UNLOCKS: prices of parts, liveries, glows and Jet-Extreme tiers; the Sandbox switch unlocks all
//   state         migrateProgression(raw): any stored value -> a valid state of the current schema. Never throws.
import { STORAGE_KEYS, DIFFICULTY_TIERS, createProgressionHooks } from '../contracts.js';
import { PART_IDS, RETIRED_PART_IDS, comesWith, partsWith } from '../garage/carParts.js';
import { LIVERY_IDS, GLOW_IDS, STARTER } from '../garage/loadouts.js';

// ------------------------------------------------------------------------------------------------ medals
export const MEDAL_IDS = Object.freeze(['bronze', 'silver', 'gold', 'ace']);
export const MEDAL = Object.freeze({
  // of the Ace time, in MEDAL_IDS order: Gold is the lap of a good driver, Silver of an average one, Bronze a lap with
  // mistakes. (Set when the default pack lapped inside Gold; since the rivals pass a Pro pack laps around Silver and Bronze.)
  FACTORS: Object.freeze([1.16, 1.09, 1.04, 1]),
  // reference speed of each speed class (index = TrackFrame.speedClass, 1 tightest ... 4 straight), m/s
  V: Object.freeze({ car: Object.freeze([0, 98, 98, 104, 104]), jet: Object.freeze([0, 82, 98, 123, 138]) }),
  B: Object.freeze({ car: 0.67, jet: 1.07 }),                          // s lost per radian of lateral turning
  // the fit's scale. The fit is to the fastest lap of a full race at full skill (8 racers, 3 laps) on each of the 270
  // track and vehicle pairs; with these scales the Ace time is on average 0.8 % (car) and 0.5 % (jet) above that lap,
  // and never more than 4.5 % under it. The jet's two scales were set again when the gates came: the same laps, flown
  // through the gates, take 1 % (circuits) and 3 % (jet courses) longer
  ACE_K: Object.freeze({ car: 0.970, jet: 1.030 }),
  // circuits from version 2 on have three times the corners, so their Ace time comes from a speed profile along the lap: V the
  // top speed (m/s), A the grip in a corner, GAIN and BRAKE the pick-up and the braking (m/s²), K the fit's scale. Fitted
  // to the same laps on the 120 circuits: 0.96 to 1.08 (car) and 0.97 to 1.02 (jet) of them, 1.00 on average
  PROFILE: Object.freeze({
    car: Object.freeze({ V: 104, A: 45, GAIN: 20, BRAKE: 45, K: 1.0739 }),
    jet: Object.freeze({ V: 120, A: 35, GAIN: 12, BRAKE: 45, K: 1.005 }),
  }),
});

/** What the medal formula reads of a track: lengths by speed class (m) and the lateral curvature integral (rad). */
export function trackFeatures(track) {
  const f = track.frames, N = f.length, ds = track.length / N, Lc = [0, 0, 0, 0, 0];
  let K = 0;
  for (let i = 0; i < N; i++) { Lc[f[i].speedClass] += ds; K += Math.abs(f[i].curveLat) * ds; }
  return { L: track.length, Lc, K };
}
const round3 = (t) => Math.round(t * 1000) / 1000;

/** Seconds of a lap at the speed the corners allow, braking ahead of them and picking up after them (p = MEDAL.PROFILE entry). */
export function profileTime(track, p) {
  const f = track.frames, N = f.length, ds = track.length / N, v = new Float64Array(N);
  for (let i = 0; i < N; i++) v[i] = Math.min(p.V, Math.sqrt(p.A / Math.max(1e-6, Math.abs(f[i].curveLat))));
  // twice around, so the start line sees the corner behind and ahead of it
  for (let i = 2 * N - 1; i >= 0; i--) { const j = i % N, n = v[(j + 1) % N]; v[j] = Math.min(v[j], Math.sqrt(n * n + 2 * p.BRAKE * ds)); }
  for (let i = 0; i < 2 * N; i++) { const j = (i + 1) % N, n = v[i % N]; v[j] = Math.min(v[j], Math.sqrt(n * n + 2 * p.GAIN * ds)); }
  let t = 0; for (let i = 0; i < N; i++) t += ds / v[i];
  return t;
}

/** The Ace lap time of a track for a vehicle class, seconds, to the millisecond. */
export function aceTime(track, vehicleType = 'car', feat = null) {
  const veh = vehicleType === 'jet' ? 'jet' : 'car', V = MEDAL.V[veh];
  if (track.grammarVersion >= 2 && !feat) return round3(MEDAL.PROFILE[veh].K * profileTime(track, MEDAL.PROFILE[veh]));
  if (!feat) feat = trackFeatures(track);
  let t = MEDAL.B[veh] * feat.K;
  for (let c = 1; c <= 4; c++) t += feat.Lc[c] / V[c];
  return round3(MEDAL.ACE_K[veh] * t);
}
/** [bronze, silver, gold, ace] lap times, seconds. */
export function medalTimes(track, vehicleType = 'car') {
  const ace = aceTime(track, vehicleType);
  return MEDAL.FACTORS.map((k) => round3(ace * k));
}
/** The medal a lap time earns: an index into MEDAL_IDS, or -1. A time equal to a medal time earns that medal. */
export function medalFor(lapTime, times) {
  if (!(lapTime > 0) || !Number.isFinite(lapTime)) return -1;
  let m = -1;
  for (let k = 0; k < times.length; k++) if (lapTime <= times[k] + 1e-9) m = k;
  return m;
}

// ------------------------------------------------------------------------------------------------ credits
export const PAY = Object.freeze({
  RANK: Object.freeze([500, 320, 200, 100, 100, 100, 100, 100]),      // by finishing place, for a finished race
  MEDAL: Object.freeze([150, 300, 600, 1000]),                         // first time, each medal of a track once
  FLOW: Object.freeze([0, 0, 20, 45, 80, 120]),                        // by the highest Flow multiplier reached
  CLEAN: 60,                                                           // no Limp Mode and no wreck
  RING: 5, RING_CAP: 30,                                               // jets, per ring taken
  HIT: 30, HIT_CAP: 8, DEFLECT: 25, DEFLECT_CAP: 4, UNTOUCHED: 40,     // Combat mode only
  BONUS_CAP: 400,                                                      // of all bonuses together, before the factors
  GRID_FULL: 7,                                                        // rivals of a full grid: the factor is rivals / 7
  LAPS_FULL: 3, LAPS_MIN: 1 / 3, LAPS_MAX: 2,                          // the factor is laps / 3 inside these bounds
  SKILL_BASE: 0.6, SKILL_GAIN: 0.8,                                    // the factor is 0.6 + 0.8 x rival skill
  CREDITS_MAX: 9999999,
});

/**
 * The credits of one finished race.
 * @param {{rank: number, finished: boolean, laps: number, aiCount: number, aiSkill: number, mode: string,
 *   autopilot?: boolean, flowPeak?: number, clean?: boolean, rings?: number, weaponHits?: number, deflects?: number,
 *   untouched?: boolean, medalBefore?: number, medalNow?: number, official?: boolean, multiplier?: number}} s
 *   medalBefore and medalNow are indices into MEDAL_IDS or -1; official: one of the 150 medal tracks in its own class
 *   (only those pay for medals); multiplier: 3 for the day's first Daily Challenge, 1 otherwise (it multiplies the
 *   place and the bonuses, never the medals).
 * @returns {{place: number, bonus: number, medals: number, total: number, factor: number, lines: {id: string, credits: number}[]}}
 */
export function raceAward(s) {
  const out = { place: 0, bonus: 0, medals: 0, total: 0, factor: 0, lines: [] };
  if (!s || s.autopilot) return out;
  const add = (id, credits) => { if (credits > 0) out.lines.push({ id, credits }); return credits; };
  if (s.official && Number.isInteger(s.medalNow)) {
    for (let k = Math.max(0, (s.medalBefore ?? -1) + 1); k <= s.medalNow && k < PAY.MEDAL.length; k++) out.medals += add('medal_' + MEDAL_IDS[k], PAY.MEDAL[k]);
  }
  if (s.finished && s.rank >= 1 && s.rank <= PAY.RANK.length && s.aiCount > 0) {
    const grid = Math.min(1, s.aiCount / PAY.GRID_FULL), laps = Math.min(PAY.LAPS_MAX, Math.max(PAY.LAPS_MIN, s.laps / PAY.LAPS_FULL));
    const skill = PAY.SKILL_BASE + PAY.SKILL_GAIN * Math.min(1, Math.max(0, s.aiSkill));
    const factor = grid * laps * skill * (s.multiplier > 1 ? s.multiplier : 1);
    out.factor = factor;
    out.place = add('place', Math.round(PAY.RANK[s.rank - 1] * factor));
    let bonus = 0;
    const part = (id, raw) => { const c = Math.max(0, Math.min(raw, PAY.BONUS_CAP - bonus)); bonus += c; add(id, Math.round(c * factor)); };
    part('flow', PAY.FLOW[Math.min(5, Math.max(0, s.flowPeak | 0))]);
    if (s.clean) part('clean', PAY.CLEAN);
    part('rings', PAY.RING * Math.min(PAY.RING_CAP, s.rings | 0));
    if (s.mode === 'combat') {
      part('hits', PAY.HIT * Math.min(PAY.HIT_CAP, s.weaponHits | 0));
      part('deflects', PAY.DEFLECT * Math.min(PAY.DEFLECT_CAP, s.deflects | 0));
      if (s.untouched) part('untouched', PAY.UNTOUCHED);
    }
    out.bonus = out.lines.filter((l) => l.id !== 'place' && !l.id.startsWith('medal_')).reduce((a, l) => a + l.credits, 0);
  }
  out.total = out.place + out.bonus + out.medals;
  return out;
}

// ------------------------------------------------------------------------------------------------ unlocks
/**
 * The shop is shelved: a game without accounts has nothing to gain from a balance. While `open` is false everything is
 * unlocked (cups and jet tiers too) and no screen shows credits or a price. The prices below stay, races still pay into
 * the stored state and nothing owned is lost, so `open: true` brings the whole of it back. main.js hands it on.
 */
export const SHOP = Object.freeze({ open: false });
export const UNLOCK_KINDS = Object.freeze(['part', 'livery', 'glow', 'jetTier']);
export const JET_TIER_IDS = Object.freeze(DIFFICULTY_TIERS.map((_, k) => 'jet-tier-' + k));
const PRICE = { part: 2500, livery: 1500, glow: 1000, jetTier: [0, 8000, 16000, 26000] };      // re-set with the medal ladder (hardening pass); 105,500 in all with the sixteen parts of today's catalog that are not the starter's
/**
 * Everything that has a price: { kind, id, price }. The starter build and the Novice jet tier are free and never listed.
 * A part that comes with its chassis (carParts.comesWith) is not listed either: the chassis is priced for it, one part
 * price each, and whoever owns the chassis has the part.
 */
export const UNLOCKS = Object.freeze([
  ...PART_IDS.filter((id) => !STARTER.part.includes(id) && !comesWith(id)).map((id) => ({ kind: 'part', id, price: PRICE.part * (1 + partsWith(id).length) })),
  ...LIVERY_IDS.filter((id) => !STARTER.livery.includes(id)).map((id) => ({ kind: 'livery', id, price: PRICE.livery })),
  ...GLOW_IDS.filter((id) => !STARTER.glow.includes(id)).map((id) => ({ kind: 'glow', id, price: PRICE.glow })),
  ...JET_TIER_IDS.slice(1).map((id, k) => ({ kind: 'jetTier', id, price: PRICE.jetTier[k + 1] })),
].map(Object.freeze));
const UNLOCK_AT = new Map(UNLOCKS.map((u) => [u.kind + ':' + u.id, u]));
export const priceOf = (kind, id) => { const u = UNLOCK_AT.get(kind + ':' + id); return u ? u.price : 0; };
/** The tier of a Jet-Extreme course id ('jet-<theme>-<tier name>-0N'), or -1. */
export function jetTierOf(id) {
  if (typeof id !== 'string' || !id.startsWith('jet-')) return -1;
  return DIFFICULTY_TIERS.findIndex((name) => id.includes('-' + name.toLowerCase() + '-'));
}

/**
 * ProgressionHooks.isUnlocked over a state. Free things, unknown kinds, themes and circuits are unlocked; a priced
 * thing is unlocked when owned, a part that comes with a chassis when the chassis is; a Jet-Extreme course when its tier is; a cup by `cupUnlocked` (cups.js hands it in);
 * with the Sandbox switch on everything is.
 */
export function isUnlocked(state, kind, id, cupUnlocked = null) {
  if (state.sandbox) return true;
  if (kind === 'track') { const t = jetTierOf(id); return t <= 0 || state.owned.jetTier.includes(JET_TIER_IDS[t]); }
  if (kind === 'cup') return cupUnlocked ? cupUnlocked(state, id) === true : true;
  if (kind === 'part') id = comesWith(id) || id;      // a part that comes with a chassis is unlocked with it
  if (!UNLOCK_AT.has(kind + ':' + id)) return true;
  return state.owned[kind].includes(id);
}
/** Buy one thing. Returns { ok, state, reason }: reason is 'unknown', 'owned' or 'credits' when ok is false. The state is never changed in place. */
export function buyUnlock(state, kind, id) {
  const u = UNLOCK_AT.get(kind + ':' + id);
  if (!u) return { ok: false, state, reason: 'unknown' };
  if (state.owned[kind].includes(id)) return { ok: false, state, reason: 'owned' };
  if (state.credits < u.price) return { ok: false, state, reason: 'credits' };
  return { ok: true, reason: '', state: { ...state, credits: state.credits - u.price, owned: { ...state.owned, [kind]: [...state.owned[kind], id] } } };
}

// ------------------------------------------------------------------------------------------------ the stored state
export const PROGRESSION_SCHEMA = 1;
export function createProgressionState() {
  return {
    v: 1, schema: PROGRESSION_SCHEMA,
    credits: 0, earned: 0, sandbox: false,
    owned: { part: [], livery: [], glow: [], jetTier: [] },
    medals: {},                                       // recordKey -> index into MEDAL_IDS (the best medal held)
    cups: {},                                         // cup id -> { best: 1..8, mode, vehicle }   (cups.js)
    cupRun: null,                                     // the cup in progress                          (cups.js)
    daily: { lastDay: -1, streak: 0, bestStreak: 0, dayKey: '', raced: false, bounties: [false, false, false], log: [] },   // dailyChallenge.js; log: personal bests, newest first
    stats: { races: 0, wins: 0 },
  };
}
/** Older schemas, oldest first: MIGRATIONS[n] turns a schema-n value into schema n + 1. Empty while the schema is 1. */
export const MIGRATIONS = Object.freeze({});
const int = (v, lo, hi, def) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : def);
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * A valid state from anything that came out of storage: migrates an older schema, drops what it does not know, clamps
 * every number, and returns a fresh default for a value it cannot read or that is newer than this build. Never throws.
 */
export function migrateProgression(raw) {
  const out = createProgressionState();
  try {
    if (!plain(raw)) return out;
    let s = raw, schema = Number.isInteger(raw.schema) ? raw.schema : 1;
    if (schema > PROGRESSION_SCHEMA || schema < 1) return out;
    while (schema < PROGRESSION_SCHEMA) { s = MIGRATIONS[schema](s); schema++; }
    out.credits = int(s.credits, 0, PAY.CREDITS_MAX, 0); out.earned = int(s.earned, 0, Number.MAX_SAFE_INTEGER, out.credits);
    out.sandbox = s.sandbox === true;
    if (plain(s.owned)) for (const kind of UNLOCK_KINDS) if (Array.isArray(s.owned[kind])) out.owned[kind] = [...new Set(s.owned[kind].filter((id) => UNLOCK_AT.has(kind + ':' + id)))];
    // a part bought when the catalog still had it is paid back: once, because the save written next no longer lists it
    if (plain(s.owned) && Array.isArray(s.owned.part)) out.credits = Math.min(PAY.CREDITS_MAX, out.credits + PRICE.part * new Set(s.owned.part.filter((id) => RETIRED_PART_IDS.includes(id))).size);
    if (plain(s.medals)) for (const [k, m] of Object.entries(s.medals).slice(0, 4000)) if (typeof k === 'string' && k.length <= 96 && Number.isInteger(m) && m >= 0 && m < MEDAL_IDS.length) out.medals[k] = m;
    if (plain(s.cups)) for (const [k, c] of Object.entries(s.cups).slice(0, 64)) if (plain(c) && Number.isInteger(c.best) && c.best >= 1 && c.best <= 8) out.cups[k] = { best: c.best, mode: c.mode === 'combat' ? 'combat' : 'speed', vehicle: c.vehicle === 'jet' ? 'jet' : 'car' };
    if (plain(s.cupRun)) out.cupRun = s.cupRun;      // checked by cups.js (sanitizeCupRun) before it is used
    if (plain(s.daily)) {
      const d = s.daily;
      out.daily.lastDay = int(d.lastDay, -1, 1e7, -1); out.daily.streak = int(d.streak, 0, 1e5, 0); out.daily.bestStreak = Math.max(out.daily.streak, int(d.bestStreak, 0, 1e5, 0));
      out.daily.dayKey = typeof d.dayKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.dayKey) ? d.dayKey : '';
      out.daily.raced = d.raced === true && out.daily.dayKey !== '';
      if (Array.isArray(d.bounties) && out.daily.dayKey !== '') out.daily.bounties = [0, 1, 2].map((k) => d.bounties[k] === true);
      if (Array.isArray(d.log)) {
        const seen = new Set();
        for (const e of d.log.slice(0, 64)) {
          if (!plain(e) || typeof e.dayKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.dayKey) || seen.has(e.dayKey) || out.daily.log.length >= 14) continue;
          const runs = int(e.runs, 0, 1e6, 0); if (runs < 1) continue;
          seen.add(e.dayKey);
          out.daily.log.push({ dayKey: e.dayKey, lapMs: int(e.lapMs, 0, 3600000, 0), totalMs: int(e.totalMs, 0, 36000000, 0), rank: int(e.rank, 0, 8, 0), runs });
        }
      }
    }
    if (plain(s.stats)) { out.stats.races = int(s.stats.races, 0, 1e9, 0); out.stats.wins = int(s.stats.wins, 0, out.stats.races, 0); }
    return out;
  } catch { return createProgressionState(); }
}

/** Add credits (never below 0, never above the cap). Returns a new state. */
export function addCredits(state, credits) {
  const c = Math.max(0, Math.round(credits));
  return { ...state, credits: Math.min(PAY.CREDITS_MAX, state.credits + c), earned: state.earned + c };
}

// ------------------------------------------------------------------------------------------------ the runtime
const WEAPONS = new Set(['PLASMA_BOLT', 'SEEKER_MISSILE', 'SHOCK_MINE']);
/** What the player did in the race so far, from the events (onRaceEvent). */
export function createRaceTally() { return { flowPeak: 1, limps: 0, wrecks: 0, rings: 0, weaponHits: 0, deflects: 0, timesHit: 0, bestLap: null }; }
export function tallyEvent(tally, e, playerId = 0) {
  if (e.type === 'hit' && WEAPONS.has(e.detail)) { if (e.otherId === playerId && e.racerId !== playerId) tally.weaponHits++; if (e.racerId === playerId) tally.timesHit++; return; }
  if (e.racerId !== playerId) return;
  switch (e.type) {
    case 'flow_up': if (e.value > tally.flowPeak) tally.flowPeak = e.value; break;
    case 'limp_enter': tally.limps++; break;
    case 'wreck': tally.wrecks++; break;
    case 'ring': tally.rings++; break;
    case 'deflect': tally.deflects++; break;
    case 'lap': if (e.value > 0 && (tally.bestLap === null || e.value < tally.bestLap)) tally.bestLap = e.value; break;
    default:
  }
}

/**
 * The live progression: owns the stored state and answers the hooks.
 * @param {{storage: object, officialKey?: (recipe: object, vehicle: string) => string|null,
 *   cupUnlocked?: (state: object, cupId: string) => boolean, shop?: boolean, onChange?: (state: object) => void}} deps
 *   officialKey returns the record key of one of the 150 medal tracks in its own class, or null (main.js builds it from
 *   the two catalogs and recordKey); only those pay for medals. With `shop` false nothing is locked (SHOP).
 * @returns {{hooks: import('../contracts.js').ProgressionHooks, getState, setState, buy, setSandbox, lastAward, tally, isNewerSave, reload, medalOf}}
 */
export function createProgression({ storage, officialKey = () => null, cupUnlocked = null, shop = true, onChange = () => {} }) {
  const stored = storage.get(STORAGE_KEYS.progression, null);
  // a save written by a newer build is never overwritten: this session plays from a default state kept in memory only
  const newerSave = !!stored && Number.isInteger(stored.schema) && stored.schema > PROGRESSION_SCHEMA;
  let state = migrateProgression(stored);
  let tally = createRaceTally(), last = null;
  const commit = (next) => { state = next; if (!newerSave) storage.set(STORAGE_KEYS.progression, state); onChange(state); return state; };
  /** The race context extras main.js puts on ctx.meta: { recipe, vehicle, standard, multiplier, autopilot, kind }. */
  const hooks = createProgressionHooks({
    onRaceStart: () => { tally = createRaceTally(); last = null; },
    onRaceEvent: (e) => tallyEvent(tally, e, 0),
    onRaceFinish: (results, ctx) => {
      const me = results.find((r) => r.isPlayer), meta = (ctx && ctx.meta) || {}, cfg = (ctx && ctx.config) || {};
      if (!me || meta.kind === 'testDrive') { last = raceAward(null); return; }
      const vehicle = meta.vehicle === 'jet' ? 'jet' : 'car';
      const key = meta.recipe ? officialKey(meta.recipe, vehicle) : null, official = key !== null && meta.standard === true && meta.autopilot !== true;
      const lap = me.bestLapTime ?? tally.bestLap, times = ctx && ctx.track ? medalTimes(ctx.track, vehicle) : null;
      const fair = meta.standard === true && meta.autopilot !== true && me.finished === true;      // a medal is for a lap the player drove in a standard race they finished
      const medalNow = fair && times && lap ? medalFor(lap, times) : -1;
      const medalBefore = official && Number.isInteger(state.medals[key]) ? state.medals[key] : -1;
      const award = raceAward({
        rank: me.rank, finished: me.finished, laps: cfg.laps, aiCount: cfg.aiCount, aiSkill: cfg.aiSkill, mode: cfg.mode,
        autopilot: meta.autopilot === true, flowPeak: tally.flowPeak, clean: tally.limps === 0 && tally.wrecks === 0, rings: tally.rings,
        weaponHits: tally.weaponHits, deflects: tally.deflects, untouched: tally.timesHit === 0,
        medalBefore, medalNow, official, multiplier: meta.multiplier,
      });
      let next = addCredits(state, award.total);
      if (official && medalNow > medalBefore) next = { ...next, medals: { ...next.medals, [key]: medalNow } };
      if (!meta.autopilot) next = { ...next, stats: { races: next.stats.races + 1, wins: next.stats.wins + (me.finished && me.rank === 1 ? 1 : 0) } };
      last = { ...award, medalNow, medalBefore, times, lap, official };
      commit(next);
    },
    isUnlocked: (kind, id) => !shop || isUnlocked(state, kind, id, cupUnlocked),
  });
  return {
    hooks,
    getState: () => state,
    setState: (next) => commit(migrateProgression(next)),
    buy(kind, id) { const r = buyUnlock(state, kind, id); if (r.ok) commit(r.state); return r; },
    setSandbox(on) { commit({ ...state, sandbox: on === true }); },
    lastAward: () => last,
    tally: () => tally,
    isNewerSave: () => newerSave,
    /** Read the store again (another tab wrote it). Nothing is written. */
    reload() { if (!newerSave) { state = migrateProgression(storage.get(STORAGE_KEYS.progression, null)); onChange(state); } return state; },
    medalOf: (key) => (Number.isInteger(state.medals[key]) ? state.medals[key] : -1),
  };
}
